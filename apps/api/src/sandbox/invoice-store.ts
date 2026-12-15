import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient } from 'pg';
import type {
  FinancialEnvironment,
  FinancialContext,
} from './financial-context.js';
import type { LiveInvoice } from '@starter/contracts';
import { RecordCipher } from '../persistence/cipher.js';
import { KeyedMutex } from '../persistence/local-lock.js';

/** Confidential application state. Attempts are written before upstream mutation and are retained across restarts. */
export interface InvoiceRecord extends Omit<LiveInvoice, 'connection'> {
  environment: FinancialEnvironment;
  requesterBinding: FinancialContext;
  payerBinding?: FinancialContext;
  issueReplayUntil?: number;
  actionReplayUntil: Partial<Record<'cancel' | 'decline' | 'approve', number>>;
  inputDigest: string;
  issueKey: string;
  memo: string;
  actionKeys: Partial<Record<'cancel' | 'decline' | 'approve', string>>;
  pendingAction?: 'cancel' | 'decline' | 'approve';
  paymentCancellation?: { key: string; replayUntil: number; pending: boolean };
  senderWalletId?: string;
  senderAddress?: string;
  /** Last authoritative payment recovery read; projected for terminal invoices that a list does not re-read. */
  lastRecovery?: NonNullable<NonNullable<LiveInvoice['payment']>['recovery']>;
  expiresAt: number;
}
/** PostgreSQL-owned invoices, AES-GCM encrypted and serialized across replicas without rollback of checkpoints. */
export class SandboxInvoiceStore {
  private readonly context = new AsyncLocalStorage<PoolClient>();
  /** Same-invoice waiters queue in process without holding a pooled connection. */
  private readonly local = new KeyedMutex();
  constructor(
    private readonly pool: Pool,
    private readonly cipher: RecordCipher,
  ) {}
  /**
   * Uses one connection for both the cross-replica lock and checkpoints. Waiters queue in process first, so
   * only the winner borrows a connection. Reads do not use this lock; mutations keep it as their fence.
   */
  async exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
    if (this.context.getStore())
      throw new Error('Nested invoice locks are unsupported');
    return this.local.run(id, () => this.lockAcrossReplicas(id, work));
  }
  private async lockAcrossReplicas<T>(id: string, work: () => Promise<T>) {
    const client = await this.pool.connect();
    let locked = false,
      discard = false;
    try {
      await client.query("SET lock_timeout='5s'");
      await client.query("SET statement_timeout='10s'");
      await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [
        `invoice:${id}`,
      ]);
      locked = true;
      return await this.context.run(client, work);
    } finally {
      try {
        if (locked)
          await client.query(
            'SELECT pg_advisory_unlock(hashtextextended($1,0))',
            [`invoice:${id}`],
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
    return this.context.getStore() ?? this.pool;
  }
  async get(id: string): Promise<InvoiceRecord | null> {
    const result = await this.db().query(
      'SELECT envelope FROM sandbox_invoices WHERE id=$1',
      [id],
    );
    return result.rowCount
      ? this.cipher.decrypt<InvoiceRecord>(
          result.rows[0].envelope,
          `invoice:${id}`,
        )
      : null;
  }
  async list(member: string): Promise<InvoiceRecord[]> {
    const result = await this.db().query(
      'SELECT id,envelope FROM sandbox_invoices WHERE (requester_id=$1 OR payer_id=$1) ORDER BY id LIMIT 100',
      [member],
    );
    return result.rows.map((row) =>
      this.cipher.decrypt<InvoiceRecord>(row.envelope, `invoice:${row.id}`),
    );
  }
  async put(record: InvoiceRecord) {
    await this.db().query(
      'INSERT INTO sandbox_invoices(id,requester_id,payer_id,envelope,expires_at) VALUES($1,$2,$3,$4,$5)',
      [
        record.id,
        record.requesterId,
        record.payerId,
        this.cipher.encrypt(record, `invoice:${record.id}`),
        new Date(record.expiresAt),
      ],
    );
  }
  async replace(record: InvoiceRecord) {
    const result = await this.db().query(
      'UPDATE sandbox_invoices SET payer_id=$2,envelope=$3,expires_at=$4 WHERE id=$1 AND requester_id=$5',
      [
        record.id,
        record.payerId,
        this.cipher.encrypt(record, `invoice:${record.id}`),
        new Date(record.expiresAt),
        record.requesterId,
      ],
    );
    if (!result.rowCount) throw new Error('Invoice checkpoint is missing');
  }
}
