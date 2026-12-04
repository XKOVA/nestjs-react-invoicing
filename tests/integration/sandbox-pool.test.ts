import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import pg from 'pg';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  XKOVAMemberBffClient,
  readXKOVAMemberCookie,
  type StoredXKOVAMemberSession,
} from '@xkova/sdk/member-bff';
import { RecordCipher } from '../../apps/api/src/persistence/cipher.js';
import { HelperStore } from '../../apps/api/src/persistence/helper-store.js';
import { createSandboxApp } from '../../apps/api/src/sandbox/app.js';
import { SESSION_VALIDATION_TTL_MS } from '../../apps/api/src/sandbox/member-auth.js';
import { oidcUpstream } from '../fixtures/oidc-upstream.js';

if (!process.env.DATABASE_URL)
  throw new Error('Use the isolated npm run test:db container');
const databaseUrl = process.env.DATABASE_URL;
const pool = new pg.Pool({ connectionString: databaseUrl });
let app: Awaited<ReturnType<typeof createSandboxApp>> | undefined;
beforeAll(async () => {
  await promisify(execFile)(process.execPath, ['scripts/migrate.mjs']);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
});
afterAll(() => pool.end());
type Upstream = ReturnType<typeof oidcUpstream>;
type Server = ReturnType<NonNullable<typeof app>['getHttpServer']>;
async function start(upstream: Upstream) {
  app = await createSandboxApp(upstream.settings, undefined, {
    fetchImpl: upstream.fetchImpl,
  });
  await app.listen(0, '127.0.0.1');
  return app.getHttpServer();
}
function cookies(result: request.Response) {
  return ((result.headers['set-cookie'] as unknown as string[]) ?? [])
    .map((value) => value.split(';')[0]!)
    .join('; ');
}
async function login(
  server: Server,
  upstream: Upstream,
  provider: string,
  subject = 'same-subject',
) {
  const begin = await request(server)
    .post(`/api/auth/${provider}/start`)
    .set('Origin', upstream.settings.origin)
    .send({})
    .expect(201);
  const callback = await request(server)
    .get(upstream.callback(begin.body.authorizationUrl, subject))
    .set('Cookie', cookies(begin))
    .expect(303);
  const cookie = cookies(callback);
  const session = await request(server)
    .get('/api/live/session')
    .set('Cookie', cookie)
    .expect(200);
  return {
    cookie,
    csrf: session.body.csrf as string,
    holder: session.body.accountHolderId as string,
  };
}
type Actor = Awaited<ReturnType<typeof login>>;
function post(
  server: Server,
  upstream: Upstream,
  actor: Actor,
  path: string,
  body: object = {},
) {
  return request(server)
    .post('/api' + path)
    .set('Origin', upstream.settings.origin)
    .set('Cookie', actor.cookie)
    .set('X-CSRF-Token', actor.csrf)
    .send(body);
}
function sessionStore(upstream: Upstream) {
  return new HelperStore<StoredXKOVAMemberSession<{ provider: string }>>(
    pool,
    `${upstream.settings.starter}:sandbox:sessions`,
    new RecordCipher(
      'current',
      new Map([['current', upstream.settings.encryptionKey]]),
    ),
  );
}
function reference(upstream: Upstream, actor: Actor) {
  return readXKOVAMemberCookie(
    actor.cookie,
    `__Host-${upstream.settings.starter}-sandbox`,
  )!;
}
const reads = [
  '/api/live/session',
  '/api/live/profile',
  '/api/live/wallets',
  '/api/live/readiness',
  '/api/live/consents',
  '/api/live/balances',
  '/api/live/activity',
  '/api/live/invoices',
  '/api/live/assets',
  '/api/live/funding',
];

describe('starter pool and session-lock regressions (PostgreSQL + synthetic upstream; not live evidence)', () => {
  it('serves a burst of authenticated reads for one member with a slow session endpoint without exhausting the pool', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      member = await login(server, upstream, 'auth0');
    // Expire the reuse window so the burst performs a genuine slow validation.
    await new Promise((resolve) =>
      setTimeout(resolve, SESSION_VALIDATION_TTL_MS + 100),
    );
    upstream.controls.sessionDelayMs = 1500;
    const checks = upstream.observed.sessionChecks;
    const started = Date.now();
    const results = await Promise.all(
      [...reads, ...reads].map((route) =>
        request(server).get(route).set('Cookie', member.cookie),
      ),
    );
    const elapsed = Date.now() - started;
    expect(results.map((result) => result.status)).toEqual(
      results.map(() => 200),
    );
    expect(results[0]!.body).toMatchObject({
      signedIn: true,
      accountHolderId: member.holder,
    });
    // One shared validation for the whole burst, not one queued per request. The two readiness
    // reads add one session-status read each for action readiness.
    expect(upstream.observed.sessionChecks - checks).toBe(3);
    expect(elapsed).toBeLessThan(8000);
  });

  it('refuses logout replay immediately and honors upstream revocation within the validation window', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream);
    const member = await login(server, upstream, 'auth0');
    await request(server)
      .get('/api/live/profile')
      .set('Cookie', member.cookie)
      .expect(200);
    await post(server, upstream, member, '/live/logout').expect(201);
    // Replay inside the reuse window is still refused: the local session record is gone.
    await request(server)
      .get('/api/live/profile')
      .set('Cookie', member.cookie)
      .expect(401);
    expect(
      (
        await request(server)
          .get('/api/live/session')
          .set('Cookie', member.cookie)
          .expect(200)
      ).body,
    ).toEqual({ signedIn: false });

    const other = await login(server, upstream, 'cognito');
    await request(server)
      .get('/api/live/profile')
      .set('Cookie', other.cookie)
      .expect(200);
    const store = sessionStore(upstream),
      ref = reference(upstream, other);
    const stored = (await store.get(ref))!;
    const registration = upstream.settings.providers.find(
      (p) => p.id === 'cognito',
    )!;
    await new XKOVAMemberBffClient({
      baseUrl: upstream.settings.apiUrl,
      apiKey: registration.apiKey,
      publishableKey: registration.publishableKey,
      fetchImpl: upstream.fetchImpl,
    }).signOutExactSession(stored.sessionId);
    await new Promise((resolve) =>
      setTimeout(resolve, SESSION_VALIDATION_TTL_MS + 200),
    );
    // An upstream-revoked session ends here: 401 SESSION_ENDED with a cleared cookie, record deleted.
    const ended = await request(server)
      .get('/api/live/session')
      .set('Cookie', other.cookie)
      .expect(401);
    expect(ended.body.code).toBe('SESSION_ENDED');
    expect(
      (ended.headers['set-cookie'] as unknown as string[]).join(';'),
    ).toMatch(/Max-Age=0/);
    expect(await store.get(ref)).toBeNull();
    expect(
      (
        await request(server)
          .get('/api/live/session')
          .set('Cookie', other.cookie)
          .expect(200)
      ).body,
    ).toEqual({ signedIn: false });
  });

  it('maps a local lock timeout to a retryable 503 and logs one bounded structured line', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      member = await login(server, upstream, 'auth0');
    const lines: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    vi.spyOn(process.stderr, 'write').mockImplementation(((
      chunk: string | Uint8Array,
      ...rest: unknown[]
    ) => {
      lines.push(String(chunk));
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write);
    const holder = await pool.connect();
    try {
      await holder.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [
        JSON.stringify([
          `${upstream.settings.starter}:sandbox:sessions`,
          reference(upstream, member),
        ]),
      ]);
      // Server SDK alpha.19 validates an unexpired session outside the store's exclusive
      // section, so an ordinary read no longer waits on the lock.
      await request(server)
        .get('/api/live/profile')
        .set('Cookie', member.cookie)
        .expect(200);
      // Logout still serializes on the session record and meets the held lock.
      const busy = await post(server, upstream, member, '/live/logout').expect(
        503,
      );
      expect(busy.body.code).toBe('LOCAL_STATE_BUSY');
      expect(busy.body.message).not.toMatch(/upstream/i);
      expect(busy.headers['retry-after']).toBe('2');
    } finally {
      await holder.query('SELECT pg_advisory_unlock_all()');
      holder.release();
    }
    const logged = lines
      .filter((line) => line.includes('"request_failed"'))
      .map((line) => JSON.parse(line));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      event: 'request_failed',
      method: 'POST',
      route: '/api/live/logout',
      status: 503,
      failure: 'local',
      errorClass: 'DatabaseError',
      code: '55P03',
    });
    const text = lines.join('');
    expect(text).not.toContain(reference(upstream, member));
    expect(text).not.toMatch(/xkv_test_|fixture-refresh|fixture-only|csrf/i);
    await request(server)
      .get('/api/live/profile')
      .set('Cookie', member.cookie)
      .expect(200);
  });

  it('lists terminal invoices from local state and reconciles the rest without holding a lock during upstream reads', async () => {
    const upstream = oidcUpstream(databaseUrl);
    let upstreamReads = 0;
    let locksDuringReads = 0;
    let observe = false;
    const fetchImpl: typeof fetch = async (input, options) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (
        observe &&
        (options?.method ?? 'GET') === 'GET' &&
        /\/(payment-requests|payments)\/[^/]+(\/recovery)?$/.test(url.pathname)
      ) {
        upstreamReads++;
        const held = await pool.query(
          "SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND granted",
        );
        locksDuringReads = Math.max(locksDuringReads, held.rows[0].n);
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return upstream.fetchImpl(input, options);
    };
    const server = await start({ ...upstream, fetchImpl });
    const owner = await login(server, upstream, 'auth0'),
      payer = await login(server, upstream, 'cognito', 'payer-subject');
    const create = async () =>
      (
        await post(server, upstream, owner, '/live/invoices', {
          reference: 'INV-POOL',
          description: 'Pool regression',
          payerId: payer.holder,
          tokenDeploymentId: upstream.asset.token_deployment_id,
          lines: [{ description: 'Seat', quantity: '1', lineTotal: '1.5' }],
        })
          .set('Idempotency-Key', randomUUID())
          .expect(201)
      ).body.id as string;
    const issue = (id: string) =>
      post(server, upstream, owner, `/live/invoices/${id}/issue`, {
        revision: 1,
      }).expect(201);
    const declined: string[] = [];
    for (let count = 0; count < 12; count++) {
      const id = await create();
      await issue(id);
      await post(
        server,
        upstream,
        payer,
        `/live/invoices/${id}/decline`,
      ).expect(201);
      declined.push(id);
    }
    const paid = await create();
    await issue(paid);
    const approved = await post(
      server,
      upstream,
      payer,
      `/live/invoices/${paid}/approve`,
    ).expect(201);
    const payment = upstream.payments.get(approved.body.payment.id)!;
    payment.status = 'confirmed';
    payment.tx_ref = 'synthetic-chain-transaction';
    payment.finalized_at = new Date().toISOString();
    await request(server)
      .get(`/api/live/invoices/${paid}`)
      .set('Cookie', payer.cookie)
      .expect(200);
    const pending = await create();
    await issue(pending);
    const draft = await create();

    observe = true;
    const started = Date.now();
    const list = await request(server)
      .get('/api/live/invoices')
      .set('Cookie', owner.cookie)
      .expect(200);
    const elapsed = Date.now() - started;
    const byId = new Map(
      list.body.invoices.map((invoice: { id: string }) => [
        invoice.id,
        invoice,
      ]),
    );
    expect(byId.size).toBe(15);
    for (const id of declined)
      expect(byId.get(id)).toMatchObject({ request: { state: 'declined' } });
    expect(byId.get(paid)).toMatchObject({
      payment: {
        status: 'confirmed',
        transaction: 'synthetic-chain-transaction',
        recovery: { state: 'completed', canContinue: false, canCancel: false },
      },
    });
    expect(byId.get(draft)).toMatchObject({ phase: 'draft', request: null });
    // Only the pending request is read upstream, and no lock is held while it is read.
    expect(upstreamReads).toBe(1);
    expect(locksDuringReads).toBe(0);
    expect(elapsed).toBeLessThan(3000);

    // A changed non-terminal outcome is written once, then listed from local state.
    const requestId = (byId.get(pending) as { request: { id: string } }).request
      .id;
    upstream.requests.get(requestId)!.state = 'declined';
    upstreamReads = 0;
    const changed = await request(server)
      .get('/api/live/invoices')
      .set('Cookie', owner.cookie)
      .expect(200);
    expect(
      changed.body.invoices.find(
        (invoice: { id: string }) => invoice.id === pending,
      ),
    ).toMatchObject({ request: { state: 'declined' } });
    expect(upstreamReads).toBe(1);
    expect(locksDuringReads).toBe(0);
    upstreamReads = 0;
    await request(server)
      .get('/api/live/invoices')
      .set('Cookie', owner.cookie)
      .expect(200);
    expect(upstreamReads).toBe(0);
  });
});
