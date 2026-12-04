import type { Pool } from 'pg';
import { RecordCipher } from '../persistence/cipher.js';

/** Authoritative-read cache only. This store cannot hold sessions, grants or single-use proofs. */
export class WebhookObservations<T extends { expiresAt: number }> {
  constructor(
    private readonly pool: Pool,
    private readonly scope: string,
    private readonly cipher: RecordCipher,
  ) {}

  /**
   * Locks the exact cache resource across its upstream read and atomic cache write.
   * Expired-but-unpruned rows can be replaced. Rollback preserves the last stored
   * observation; no generic authorization-store put/replace semantics are changed.
   */
  async reconcile(reference: string, read: () => Promise<T>): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL statement_timeout = '10s'");
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [JSON.stringify(['webhook-observations', this.scope, reference])],
      );
      const value = await read();
      if (
        !Number.isSafeInteger(value.expiresAt) ||
        value.expiresAt <= Date.now()
      )
        throw new Error('Observation cache requires a future integer expiry');
      await client.query(
        'INSERT INTO webhook_observations(scope,resource_id,envelope,expires_at) VALUES($1,$2,$3,$4) ON CONFLICT(scope,resource_id) DO UPDATE SET envelope=EXCLUDED.envelope,expires_at=EXCLUDED.expires_at',
        [
          this.scope,
          reference,
          this.cipher.encrypt(
            value,
            JSON.stringify(['webhook-observations', this.scope, reference]),
          ),
          new Date(value.expiresAt),
        ],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
