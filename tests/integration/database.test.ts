import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHmac, randomBytes } from 'node:crypto';
import {
  HelperStore,
  createHelperStores,
} from '../../apps/api/src/persistence/helper-store.js';
import { RecordCipher } from '../../apps/api/src/persistence/cipher.js';
import { WebhookInbox } from '../../apps/api/src/webhooks/inbox.js';

if (!process.env.DATABASE_URL)
  throw new Error(
    'Run npm run test:db to create an isolated PostgreSQL instance',
  );
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 8,
  connectionTimeoutMillis: 5000,
});
const cipher = new RecordCipher('test', new Map([['test', randomBytes(32)]]));
type TestRecord = { expiresAt: number; counter: number; secret: string };
const a = new HelperStore<TestRecord>(pool, 'integration', cipher);
const b = new HelperStore<TestRecord>(pool, 'integration', cipher);
beforeAll(async () => {
  await promisify(execFile)(process.execPath, ['scripts/migrate.mjs']);
  await promisify(execFile)(process.execPath, ['scripts/migrate.mjs']);
  expect(
    (await pool.query('SELECT version FROM schema_migrations ORDER BY version'))
      .rows,
  ).toEqual([{ version: '001' }, { version: '002' }, { version: '003' }]);
  await pool.query('SELECT id,envelope FROM sandbox_invoices LIMIT 0');
  await pool.query('SELECT scope,count FROM sandbox_request_limits LIMIT 0');
});
afterAll(async () => {
  await pool.end();
});

describe('T15/T01 real PostgreSQL helper persistence', () => {
  it('migrates idempotently, encrypts data and survives adapter restart', async () => {
    await pool.query(await readFile('migrations/001-foundation.sql', 'utf8'));
    await a.put('session-a', {
      expiresAt: Date.now() + 60_000,
      counter: 0,
      secret: 'SPS_SECRET_SENTINEL',
    });
    expect((await b.get('session-a'))?.secret).toBe('SPS_SECRET_SENTINEL');
    expect(
      JSON.stringify((await pool.query('SELECT * FROM helper_records')).rows),
    ).not.toContain('SPS_SECRET_SENTINEL');
  });
  it('serializes independent instances and retains committed recovery checkpoints after callback failure', async () => {
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        (i % 2 ? a : b).runExclusive('session-a', async () => {
          const current = (await (i % 2 ? a : b).get('session-a'))!;
          await (i % 2 ? a : b).replace('session-a', {
            ...current,
            counter: current.counter + 1,
          });
        }),
      ),
    );
    expect((await a.get('session-a'))?.counter).toBe(12);
    await expect(
      a.runExclusive('session-a', async () => {
        const current = (await a.get('session-a'))!;
        await a.replace('session-a', { ...current, counter: 13 });
        throw new Error('interrupted');
      }),
    ).rejects.toThrow('interrupted');
    expect((await a.get('session-a'))?.counter).toBe(13);
    await a.runExclusive('session-a', () => a.delete('session-a'));
    await expect(
      b.runExclusive('session-a', () =>
        b.replace('session-a', {
          expiresAt: Date.now() + 1000,
          counter: 1,
          secret: '',
        }),
      ),
    ).rejects.toThrow('missing');
    expect(await a.get('session-a')).toBeNull();
  });
  it('uses the SDK application TTL, expires records, and rotates encrypted rows', async () => {
    const { sessionStore } = createHelperStores(pool, cipher);
    await sessionStore.put('app-session', {
      sessionId: 'synthetic-session',
      accountHolderId: 'synthetic-holder',
      providerSubject: 'synthetic-sub',
      refreshToken: 'synthetic-refresh',
      expiresAt: Date.now() - 1000,
      applicationExpiresAt: Date.now() + 60_000,
      applicationData: {},
    });
    expect(await sessionStore.get('app-session')).not.toBeNull();
    await a.put('expired', {
      expiresAt: Date.now() - 1000,
      counter: 0,
      secret: '',
    });
    expect(await a.get('expired')).toBeNull();
    expect(
      (
        await pool.query(
          'DELETE FROM helper_records WHERE namespace=$1 AND expires_at < now()',
          ['integration'],
        )
      ).rowCount,
    ).toBe(1);
    const rotatedCipher = new RecordCipher(
      'next',
      new Map([['next', randomBytes(32)]]),
    );
    // Rotate by decrypting with the retained old key and writing under the new active key inside a lock.
    const rotated = new HelperStore<TestRecord>(
      pool,
      'rotation',
      rotatedCipher,
    );
    const old = new HelperStore<TestRecord>(pool, 'rotation', cipher);
    await old.put('record', {
      expiresAt: Date.now() + 60_000,
      counter: 1,
      secret: 'rotate-me',
    });
    const value = (await old.get('record'))!;
    await rotated.runExclusive('record', () =>
      rotated.replace('record', value),
    );
    expect((await rotated.get('record'))?.secret).toBe('rotate-me');
    await expect(old.get('record')).rejects.toThrow('unavailable');
  });
});

describe('Durable inbox foundation verified durable event inbox foundation', () => {
  const secret = 'synthetic-event-secret';
  const inbox = new WebhookInbox(pool, cipher, 'fixture-workspace', secret);
  const sign = (body: string) => {
    const t = Math.floor(Date.now() / 1000);
    return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
  };
  it('rejects tampering, persists before acknowledgement and deduplicates retries', async () => {
    const body = '{"id":"evt-fixture-1","type":"fixture"}';
    await expect(
      inbox.receive(body + ' ', sign(body), 'evt-fixture-1'),
    ).rejects.toThrow('signature');
    await expect(
      inbox.receive('x'.repeat(65537), '', 'oversized'),
    ).rejects.toThrow('size');
    await Promise.all([
      inbox.receive(body, sign(body), 'evt-fixture-1'),
      inbox.receive(body, sign(body), 'evt-fixture-1'),
    ]);
    expect(
      (await pool.query('SELECT count(*) FROM webhook_inbox')).rows[0].count,
    ).toBe('1');
    await expect(
      inbox.processOne(async () => {
        throw new Error('upstream unavailable');
      }),
    ).rejects.toThrow('unavailable');
    let calls = 0;
    const restarted = new WebhookInbox(
      pool,
      cipher,
      'fixture-workspace',
      secret,
    );
    await Promise.all([
      inbox.processOne(async () => {
        calls++;
      }),
      restarted.processOne(async () => {
        calls++;
      }),
    ]);
    expect(calls).toBe(1);
    expect(
      await restarted.processOne(async () => {
        calls++;
      }),
    ).toBe(false);
  });
});

describe('T15 executable retention tool', () => {
  it('deletes expired records and old processed events while retaining pending jobs', async () => {
    await a.put('cleanup-expired', {
      expiresAt: Date.now() - 1000,
      counter: 0,
      secret: '',
    });
    await pool.query(
      "INSERT INTO webhook_inbox(scope,event_id,envelope,processed_at) VALUES('cleanup','old','{}',now()-interval '8 days'),('cleanup','pending','{}',null)",
    );
    await promisify(execFile)(process.execPath, ['scripts/cleanup.mjs']);
    expect(
      (
        await pool.query(
          "SELECT event_id FROM webhook_inbox WHERE scope='cleanup'",
        )
      ).rows,
    ).toEqual([{ event_id: 'pending' }]);
    expect(
      (
        await pool.query(
          "SELECT 1 FROM helper_records WHERE reference='cleanup-expired'",
        )
      ).rowCount,
    ).toBe(0);
  });
});
