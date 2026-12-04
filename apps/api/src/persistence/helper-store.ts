import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient } from 'pg';
import type {
  StoredXKOVAMemberSession,
  XKOVAMemberSessionStore,
  XKOVAMemberAuthorizationTransaction,
  XKOVAMemberAuthorizationTransactionStore,
  XKOVAMemberProofExchangeTransaction,
  XKOVAMemberProofExchangeTransactionStore,
} from '@xkova/sdk/member-bff';
import { RecordCipher } from './cipher.js';
import { KeyedMutex } from './local-lock.js';

type Expiring = { expiresAt: number; applicationExpiresAt?: number };
/** Encrypted SDK-compatible store with PostgreSQL session locks shared across replicas. */
export class HelperStore<T extends Expiring> {
  private lockContext = new AsyncLocalStorage<{
    client: PoolClient;
    reference: string;
  }>();
  /** Same-reference waiters queue in process without holding a pooled connection. */
  private readonly local = new KeyedMutex();
  constructor(
    private readonly pool: Pool,
    private readonly namespace: string,
    private readonly cipher: RecordCipher,
    private readonly options: { retainIndefinitely?: boolean } = {},
  ) {}

  /** Inserts once. Duplicate references never overwrite another authorization transaction. */
  async put(reference: string, value: T): Promise<void> {
    await this.db().query(
      'INSERT INTO helper_records(namespace,reference,envelope,expires_at) VALUES($1,$2,$3,$4)',
      [
        this.namespace,
        reference,
        this.cipher.encrypt(value, this.binding(reference)),
        new Date(
          this.options.retainIndefinitely
            ? Date.parse('9999-12-31T23:59:59.000Z')
            : (value.applicationExpiresAt ?? value.expiresAt),
        ),
      ],
    );
  }
  /** Session records enforce TTL. Retained financial records are non-authority fences; callers revalidate every environment/identity/replay binding. */
  async get(reference: string): Promise<T | null> {
    const result = await this.db().query(
      `SELECT envelope FROM helper_records WHERE namespace=$1 AND reference=$2${this.options.retainIndefinitely ? '' : ' AND expires_at > now()'}`,
      [this.namespace, reference],
    );
    return result.rowCount
      ? this.cipher.decrypt<T>(result.rows[0].envelope, this.binding(reference))
      : null;
  }
  /** Exact replacement never upserts a deleted session, preventing refresh/logout resurrection. */
  async replace(reference: string, value: T): Promise<void> {
    const result = await this.db().query(
      'UPDATE helper_records SET envelope=$3,expires_at=$4 WHERE namespace=$1 AND reference=$2',
      [
        this.namespace,
        reference,
        this.cipher.encrypt(value, this.binding(reference)),
        new Date(
          this.options.retainIndefinitely
            ? Date.parse('9999-12-31T23:59:59.000Z')
            : (value.applicationExpiresAt ?? value.expiresAt),
        ),
      ],
    );
    if (!result.rowCount)
      throw new Error('Cannot replace a missing helper record');
  }
  /** Idempotently deletes the exact reference only. */
  async delete(reference: string): Promise<void> {
    await this.db().query(
      'DELETE FROM helper_records WHERE namespace=$1 AND reference=$2',
      [this.namespace, reference],
    );
  }

  /**
   * Serializes even absent records. Checkpoints commit independently so SDK recovery survives callback errors.
   * Callers queue on an in-process mutex first; only the winner borrows a pooled connection and takes the
   * cross-replica advisory lock, so N waiters for one reference occupy at most one connection per process.
   * Keep upstream calls out of `work` wherever the caller controls it.
   */
  async runExclusive<R>(reference: string, work: () => Promise<R>): Promise<R> {
    const existing = this.lockContext.getStore();
    if (existing) {
      if (existing.reference !== reference)
        throw new Error(
          'Nested locks for different references are unsupported',
        );
      return work();
    }
    return this.local.run(reference, () =>
      this.lockAcrossReplicas(reference, work),
    );
  }
  private async lockAcrossReplicas<R>(
    reference: string,
    work: () => Promise<R>,
  ): Promise<R> {
    const client = await this.pool.connect();
    let locked = false;
    let discard = false;
    try {
      await client.query("SET lock_timeout = '5s'");
      await client.query("SET statement_timeout = '10s'");
      await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [
        this.binding(reference),
      ]);
      locked = true;
      // No encompassing SQL transaction: a staged proof/refresh attempt must survive a later RPC failure.
      return await this.lockContext.run({ client, reference }, work);
    } finally {
      try {
        if (locked)
          await client.query(
            'SELECT pg_advisory_unlock(hashtextextended($1, 0))',
            [this.binding(reference)],
          );
        await client.query('RESET lock_timeout');
        await client.query('RESET statement_timeout');
      } catch {
        discard = true;
      }
      client.release(discard);
    }
  }
  private db() {
    return this.lockContext.getStore()?.client ?? this.pool;
  }
  private binding(reference: string) {
    return JSON.stringify([this.namespace, reference]);
  }
}

/** Uses the published helper interfaces directly; compiler checks detect SDK contract drift. */
export function createHelperStores<T>(
  pool: Pool,
  cipher: RecordCipher,
  namespace = '',
) {
  const sessionStore: XKOVAMemberSessionStore<T> = new HelperStore<
    StoredXKOVAMemberSession<T>
  >(pool, namespace ? `${namespace}:sessions` : 'sessions', cipher);
  const transactionStore: XKOVAMemberAuthorizationTransactionStore<T> =
    new HelperStore<XKOVAMemberAuthorizationTransaction<T>>(
      pool,
      namespace ? `${namespace}:authorization` : 'authorization',
      cipher,
    );
  const exchangeStore: XKOVAMemberProofExchangeTransactionStore<T> =
    new HelperStore<XKOVAMemberProofExchangeTransaction<T>>(
      pool,
      namespace ? `${namespace}:exchange` : 'exchange',
      cipher,
    );
  return { sessionStore, transactionStore, exchangeStore };
}
