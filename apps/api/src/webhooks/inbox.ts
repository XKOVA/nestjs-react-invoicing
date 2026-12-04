import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Pool } from 'pg';
import { verifyWebhookSignature } from '@xkova/sdk/webhook';
import { RecordCipher } from '../persistence/cipher.js';

/** Durable original-event deduplication plus encrypted per-attempt request audit. */
export class WebhookInbox {
  constructor(
    private readonly pool: Pool,
    private readonly cipher: RecordCipher,
    private readonly scope: string,
    private readonly secret: string,
  ) {}

  /**
   * Verifies current-time HMAC before any write. Both inbox and receipt commit
   * before 202; every genuine replay retains its own original bytes/header.
   * Callers bind event ID/workspace from the published schema first. A string
   * remains supported for local tests but cannot prove wire-byte capture.
   */
  async receive(
    raw: string | Buffer,
    signature: string,
    eventId: string,
    headers: readonly (readonly [string, string])[] = [],
  ): Promise<void> {
    const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
    const rawBody = bytes.toString('utf8');
    if (
      bytes.length > 64 * 1024 ||
      !Buffer.from(rawBody, 'utf8').equals(bytes) ||
      !eventId ||
      eventId.length > 200 ||
      signature.length > 4096
    )
      throw new Error('Invalid webhook size, bytes or identity');
    const verifiedAt = Date.now();
    if (
      !verifyWebhookSignature({
        rawBody,
        header: signature,
        secret: this.secret,
        now: () => verifiedAt,
      }).valid
    )
      throw new Error('Webhook signature rejected');
    if (
      headers.length &&
      (headers.length !== 2 ||
        headers.filter(
          ([n, v]) =>
            n.toLowerCase() === 'xkova-webhook-signature' && v === signature,
        ).length !== 1 ||
        headers.filter(([n]) => n.toLowerCase() === 'content-type').length !==
          1)
    )
      throw new Error('Original webhook header binding rejected');
    const requestId = randomUUID();
    const original = {
      verifiedAt,
      rawBody,
      rawBodyBase64: bytes.toString('base64'),
      signature,
      headers,
      bodySource: Buffer.isBuffer(raw) ? 'raw-buffer' : 'utf8-string',
    };
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '10s'");
      await client.query(
        'INSERT INTO webhook_inbox(scope,event_id,envelope) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [
          this.scope,
          eventId,
          this.cipher.encrypt(original, JSON.stringify([this.scope, eventId])),
        ],
      );
      const existing = await client.query(
        'SELECT envelope FROM webhook_inbox WHERE scope=$1 AND event_id=$2 FOR UPDATE',
        [this.scope, eventId],
      );
      const first = this.cipher.decrypt<{ rawBody: string }>(
        existing.rows[0].envelope,
        JSON.stringify([this.scope, eventId]),
      );
      if (!isDeepStrictEqual(JSON.parse(first.rawBody), JSON.parse(rawBody)))
        throw new Error('Webhook event identity reused with changed payload');
      await client.query(
        'INSERT INTO webhook_receipts(scope,event_id,request_id,envelope) VALUES($1,$2,$3,$4)',
        [
          this.scope,
          eventId,
          requestId,
          this.cipher.encrypt(
            original,
            JSON.stringify([this.scope, eventId, requestId]),
          ),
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

  /** Claims one hint; known failure accounting commits while its row lock remains held. */
  async processOne(
    reconcile: (rawBody: string) => Promise<void>,
  ): Promise<boolean> {
    const client = await this.pool.connect();
    let active = false;
    try {
      await client.query('BEGIN');
      active = true;
      await client.query("SET LOCAL statement_timeout = '10s'");
      const result = await client.query(
        'SELECT event_id,envelope FROM webhook_inbox WHERE scope=$1 AND processed_at IS NULL AND attempts < 5 ORDER BY received_at,event_id FOR UPDATE SKIP LOCKED LIMIT 1',
        [this.scope],
      );
      if (!result.rowCount) {
        await client.query('COMMIT');
        active = false;
        return false;
      }
      const row = result.rows[0];
      await client.query(
        'UPDATE webhook_inbox SET attempts=attempts+1 WHERE scope=$1 AND event_id=$2',
        [this.scope, row.event_id],
      );
      await client.query('SAVEPOINT reconcile_hint');
      try {
        const { rawBody } = this.cipher.decrypt<{ rawBody: string }>(
          row.envelope,
          JSON.stringify([this.scope, row.event_id]),
        );
        await reconcile(rawBody);
        await client.query(
          'UPDATE webhook_inbox SET processed_at=now() WHERE scope=$1 AND event_id=$2',
          [this.scope, row.event_id],
        );
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT reconcile_hint');
        await client.query('RELEASE SAVEPOINT reconcile_hint');
        await client.query('COMMIT');
        active = false;
        throw error;
      }
      await client.query('RELEASE SAVEPOINT reconcile_hint');
      await client.query('COMMIT');
      active = false;
      return true;
    } catch (error) {
      if (active) await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
