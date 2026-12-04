import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import pg from 'pg';
import { randomUUID, randomBytes, createHmac } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { RecordCipher } from '../../apps/api/src/persistence/cipher.js';
import { HelperStore } from '../../apps/api/src/persistence/helper-store.js';
import { WebhookInbox } from '../../apps/api/src/webhooks/inbox.js';
import { WebhookObservations } from '../../apps/api/src/webhooks/observations.js';
import { cleanupExpiredRecords } from '../../scripts/lib/cleanup-records.mjs';

if (!process.env.DATABASE_URL)
  throw new Error('Run npm run test:db for an isolated PostgreSQL instance');
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 8,
  connectionTimeoutMillis: 5000,
});
const cipher = new RecordCipher('test', new Map([['test', randomBytes(32)]]));
const secret = 'synthetic-webhook-regression-secret';
const sign = (body: string) => {
  const t = Math.floor(Date.now() / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
};
beforeAll(async () => {
  await promisify(execFile)(process.execPath, ['scripts/migrate.mjs']);
});
afterAll(async () => {
  await pool.end();
});

describe('Webhook retention and bounded reconciliation', () => {
  it('cleans old processed hints while retaining newer encrypted replay proof', async () => {
    const scope = randomUUID(),
      body = JSON.stringify({ id: 'evt-retained', type: 'fixture' }),
      signature = sign(body);
    const inbox = new WebhookInbox(pool, cipher, scope, secret);
    const headers = [
      ['Content-Type', 'application/json'],
      ['XKOVA-Webhook-Signature', signature],
    ] as const;
    await inbox.receive(Buffer.from(body), signature, 'evt-retained', headers);
    await pool.query(
      "UPDATE webhook_inbox SET processed_at=now()-interval '8 days' WHERE scope=$1",
      [scope],
    );
    await pool.query(
      "UPDATE webhook_receipts SET expires_at=now()-interval '1 day' WHERE scope=$1",
      [scope],
    );
    await inbox.receive(Buffer.from(body), signature, 'evt-retained', headers);
    await cleanupExpiredRecords(pool);
    expect(
      (
        await pool.query('SELECT event_id FROM webhook_inbox WHERE scope=$1', [
          scope,
        ])
      ).rows,
    ).toHaveLength(0);
    const rows = (
      await pool.query('SELECT * FROM webhook_receipts WHERE scope=$1', [scope])
    ).rows;
    expect(rows).toHaveLength(1);
    const original = cipher.decrypt<{
      rawBodyBase64: string;
      signature: string;
    }>(
      rows[0].envelope,
      JSON.stringify([scope, 'evt-retained', rows[0].request_id]),
    );
    expect(original.rawBodyBase64).toBe(Buffer.from(body).toString('base64'));
    expect(original.signature).toBe(signature);
  });
  it('reconciles expired-but-unpruned cache without changing single-use session put', async () => {
    const scope = randomUUID(),
      reference = randomUUID();
    await pool.query(
      "INSERT INTO webhook_observations(scope,resource_id,envelope,expires_at) VALUES($1,$2,$3,now()-interval '1 day')",
      [
        scope,
        reference,
        cipher.encrypt(
          { expiresAt: Date.now() - 86400000, status: 'old' },
          JSON.stringify(['webhook-observations', scope, reference]),
        ),
      ],
    );
    const cache = new WebhookObservations<{
      expiresAt: number;
      status: string;
    }>(pool, scope, cipher);
    await cache.reconcile(reference, async () => ({
      expiresAt: Date.now() + 60000,
      status: 'current',
    }));
    const rows = (
      await pool.query(
        'SELECT envelope FROM webhook_observations WHERE scope=$1 AND resource_id=$2',
        [scope, reference],
      )
    ).rows;
    expect(rows).toHaveLength(1);
    expect(
      cipher.decrypt<{ status: string }>(
        rows[0].envelope,
        JSON.stringify(['webhook-observations', scope, reference]),
      ).status,
    ).toBe('current');
    const sessions = new HelperStore<{ expiresAt: number }>(
      pool,
      'single-use-' + scope,
      cipher,
    );
    await sessions.put(reference, { expiresAt: Date.now() - 1000 });
    expect(await sessions.get(reference)).toBeNull();
    await expect(
      sessions.put(reference, { expiresAt: Date.now() + 60000 }),
    ).rejects.toMatchObject({ code: '23505' });
  });
  it('retains row ownership through failed handler accounting across replicas', async () => {
    const scope = randomUUID(),
      body = JSON.stringify({ id: 'evt-last-attempt', type: 'fixture' });
    const first = new WebhookInbox(pool, cipher, scope, secret);
    await first.receive(body, sign(body), 'evt-last-attempt');
    await pool.query('UPDATE webhook_inbox SET attempts=4 WHERE scope=$1', [
      scope,
    ]);
    let observedRollback!: () => void, releaseRollback!: () => void;
    const atRollback = new Promise<void>((resolve) => {
        observedRollback = resolve;
      }),
      resume = new Promise<void>((resolve) => {
        releaseRollback = resolve;
      });
    // Delay only after executing a real PostgreSQL rollback/savepoint statement.
    // No SQL result or lock is simulated: old code releases the row here; fixed code does not.
    const delayedPool = new Proxy(pool, {
      get(target, key) {
        if (key === 'connect')
          return async () => {
            const client = await pool.connect();
            let delayed = false;
            return new Proxy(client, {
              get(actual, member) {
                if (member === 'query')
                  return async (sql: string, values?: unknown[]) => {
                    const result = await actual.query(sql, values);
                    if (!delayed && sql.startsWith('ROLLBACK')) {
                      delayed = true;
                      observedRollback();
                      await resume;
                    }
                    return result;
                  };
                const value = Reflect.get(actual, member);
                return typeof value === 'function' ? value.bind(actual) : value;
              },
            });
          };
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const failing = new WebhookInbox(delayedPool, cipher, scope, secret);
    let firstCalls = 0,
      otherCalls = 0;
    const pending = failing.processOne(async () => {
      firstCalls++;
      throw new Error('controlled failure');
    });
    const handled = pending.then(
      () => null,
      (error) => error,
    );
    try {
      await atRollback;
      const competing = new WebhookInbox(pool, cipher, scope, secret);
      expect(
        await competing.processOne(async () => {
          otherCalls++;
        }),
      ).toBe(false);
      expect(otherCalls).toBe(0);
    } finally {
      releaseRollback();
    }
    expect(await handled).toBeInstanceOf(Error);
    expect(firstCalls).toBe(1);
    const row = (
      await pool.query(
        'SELECT attempts,processed_at FROM webhook_inbox WHERE scope=$1',
        [scope],
      )
    ).rows[0];
    expect(row.attempts).toBe(5);
    expect(row.processed_at).toBeNull();
    expect(
      await first.processOne(async () => {
        otherCalls++;
      }),
    ).toBe(false);
    expect(otherCalls).toBe(0);
  });
});
