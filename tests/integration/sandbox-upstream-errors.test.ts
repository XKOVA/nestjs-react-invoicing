import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  readXKOVAMemberCookie,
  type StoredXKOVAMemberSession,
} from '@xkova/sdk/member-bff';
import { RecordCipher } from '../../apps/api/src/persistence/cipher.js';
import { HelperStore } from '../../apps/api/src/persistence/helper-store.js';
import { createSandboxApp } from '../../apps/api/src/sandbox/app.js';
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

describe('upstream failure mapping (PostgreSQL + synthetic upstream; not live evidence)', () => {
  it('maps an upstream member authentication failure to 401 and ends the local session', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      member = await login(server, upstream, 'cognito');
    await request(server)
      .get('/api/live/profile')
      .set('Cookie', member.cookie)
      .expect(200);
    const reference = readXKOVAMemberCookie(
      member.cookie,
      `__Host-${upstream.settings.starter}-sandbox`,
    )!;
    const store = new HelperStore<StoredXKOVAMemberSession<unknown>>(
      pool,
      `${upstream.settings.starter}:sandbox:sessions`,
      new RecordCipher(
        'current',
        new Map([['current', upstream.settings.encryptionKey]]),
      ),
    );
    expect(await store.get(reference)).not.toBeNull();
    upstream.controls.balanceFailure = {
      status: 401,
      code: 'member_auth_session_revoked',
    };
    const ended = await request(server)
      .get('/api/live/balances')
      .set('Cookie', member.cookie)
      .expect(401);
    expect(ended.body.code).toBe('SESSION_ENDED');
    expect(JSON.stringify(ended.body)).not.toMatch(
      /Synthetic upstream|fixture-private|member_auth/,
    );
    expect(
      (ended.headers['set-cookie'] as unknown as string[]).join(';'),
    ).toMatch(/Max-Age=0/);
    expect(await store.get(reference)).toBeNull();
    // The short validation reuse is cleared too: the very next read is refused.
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
  });

  it('passes a platform service_unavailable through as 503 with validated Retry-After', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      member = await login(server, upstream, 'auth0');
    upstream.controls.activityFailure = {
      status: 503,
      code: 'service_unavailable',
      retryAfter: '7',
    };
    const busy = await request(server)
      .get('/api/live/activity')
      .set('Cookie', member.cookie)
      .expect(503);
    expect(busy.body.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(busy.headers['retry-after']).toBe('7');
    expect(JSON.stringify(busy.body)).not.toMatch(
      /Synthetic upstream|fixture-activity/,
    );
    upstream.controls.activityFailure = {
      status: 503,
      code: 'service_unavailable',
      retryAfter: 'not-a-delay',
    };
    const invalid = await request(server)
      .get('/api/live/activity')
      .set('Cookie', member.cookie)
      .expect(503);
    expect(invalid.headers['retry-after']).toBeUndefined();
    upstream.controls.activityFailure = undefined;
    await request(server)
      .get('/api/live/activity')
      .set('Cookie', member.cookie)
      .expect(200);
    // The session is untouched by an availability failure.
    await request(server)
      .get('/api/live/profile')
      .set('Cookie', member.cookie)
      .expect(200);
  });

  it('ends a customer-OIDC session at its provider bound: real expiry shown, one refresh, then 401 SESSION_ENDED', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream);
    // The platform bounds a customer-OIDC session by the provider ID token; refresh cannot move it.
    upstream.controls.sessionLifetimeMs = 8000;
    const begin = await request(server)
      .post('/api/auth/cognito/start')
      .set('Origin', upstream.settings.origin)
      .send({})
      .expect(201);
    const signedInAt = Date.now();
    const callback = await request(server)
      .get(upstream.callback(begin.body.authorizationUrl, 'same-subject'))
      .set('Cookie', cookies(begin))
      .expect(303);
    const sessionCookie = (
      callback.headers['set-cookie'] as unknown as string[]
    ).find((value) => value.includes('-sandbox='))!;
    // The cookie lives as long as the XKOVA session, not the 60 minute application session.
    const maxAge = Number(/Max-Age=(\d+)/.exec(sessionCookie)![1]);
    expect(maxAge).toBeGreaterThanOrEqual(1);
    expect(maxAge).toBeLessThanOrEqual(8);
    const cookie = cookies(callback);
    const projection = await request(server)
      .get('/api/live/session')
      .set('Cookie', cookie)
      .expect(200);
    expect(Date.parse(projection.body.expiresAt)).toBeLessThanOrEqual(
      signedInAt + 8000 + 1000,
    );
    // The first read inside the final minute refreshed once; the rotation did not move the expiry.
    expect(upstream.observed.refreshes).toBe(1);
    const burst = await Promise.all(
      [
        'profile',
        'balances',
        'activity',
        'profile',
        'balances',
        'activity',
      ].map((path) =>
        request(server).get(`/api/live/${path}`).set('Cookie', cookie),
      ),
    );
    expect(burst.map((result) => result.status)).toEqual([
      200, 200, 200, 200, 200, 200,
    ]);
    // Explicit Refresh Session does not rotate a session whose expiry is known to be fixed.
    await request(server)
      .post('/api/live/session/refresh')
      .set('Origin', upstream.settings.origin)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', projection.body.csrf)
      .send({})
      .expect(201);
    expect(upstream.observed.refreshes).toBe(1);
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, signedInAt + 8000 - Date.now()) + 200),
    );
    const checks = upstream.observed.sessionChecks;
    const ended = await request(server)
      .get('/api/live/profile')
      .set('Cookie', cookie)
      .expect(401);
    expect(ended.body.code).toBe('SESSION_ENDED');
    expect(
      (ended.headers['set-cookie'] as unknown as string[]).join(';'),
    ).toMatch(/Max-Age=0/);
    // Ended locally from the known expiry: no refresh and no upstream call.
    expect(upstream.observed.refreshes).toBe(1);
    expect(upstream.observed.sessionChecks).toBe(checks);
    expect(
      (
        await request(server)
          .get('/api/live/session')
          .set('Cookie', cookie)
          .expect(200)
      ).body,
    ).toEqual({ signedIn: false });
    // Signing in again starts a new session; the ended cookie does not block it.
    await request(server)
      .post('/api/auth/cognito/start')
      .set('Origin', upstream.settings.origin)
      .set('Cookie', cookie)
      .send({})
      .expect(201);
  }, 60_000);

  it.each([
    ['refresh reports no time left (expires_in 0)', { refreshExpiresIn: 0 }],
    [
      'refresh is refused as revoked',
      {
        refreshFailure: { status: 401, code: 'member_auth_session_revoked' },
      },
    ],
  ] as const)(
    'ends the session with 401 SESSION_ENDED, never 502, when %s',
    async (_label, controls) => {
      const upstream = oidcUpstream(databaseUrl),
        server = await start(upstream),
        member = await login(server, upstream, 'auth0');
      Object.assign(upstream.controls, controls);
      const lines: string[] = [];
      const write = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((line: string) => {
        lines.push(String(line));
        return true;
      }) as typeof process.stderr.write;
      let ended;
      try {
        ended = await request(server)
          .post('/api/live/session/refresh')
          .set('Origin', upstream.settings.origin)
          .set('Cookie', member.cookie)
          .set('X-CSRF-Token', member.csrf)
          .send({});
      } finally {
        process.stderr.write = write;
      }
      expect(ended.status).toBe(401);
      expect(ended.body.code).toBe('SESSION_ENDED');
      expect(
        (ended.headers['set-cookie'] as unknown as string[]).join(';'),
      ).toMatch(/Max-Age=0/);
      expect(lines.join('')).not.toMatch(/"status":502/);
      expect(lines.join('')).toMatch(/"failure":"session"/);
      await request(server)
        .get('/api/live/profile')
        .set('Cookie', member.cookie)
        .expect(401);
    },
  );

  it('does not report an abandoned request as an upstream 502', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      member = await login(server, upstream, 'cognito');
    upstream.controls.balanceDelayMs = 1500;
    upstream.controls.balanceFailure = { status: 500, code: 'internal_error' };
    const lines: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((line: string) => {
      lines.push(String(line));
      return true;
    }) as typeof process.stderr.write;
    try {
      // The browser leaves the page while the upstream call is still running.
      await expect(
        request(server)
          .get('/api/live/balances')
          .set('Cookie', member.cookie)
          .timeout(300),
      ).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 2500));
    } finally {
      process.stderr.write = write;
    }
    const events = lines
      .join('')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events).toContainEqual(
      expect.objectContaining({
        event: 'request_abandoned',
        route: '/api/live/balances',
        failure: 'client_aborted',
      }),
    );
    expect(events.some((event) => event.status === 502)).toBe(false);
    // The session is untouched.
    upstream.controls.balanceFailure = undefined;
    upstream.controls.balanceDelayMs = 0;
    await request(server)
      .get('/api/live/profile')
      .set('Cookie', member.cookie)
      .expect(200);
  }, 30_000);

  it('waits for a slow accepted approval instead of reporting an unresolved decision', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream);
    const owner = await login(server, upstream, 'auth0'),
      payer = await login(server, upstream, 'cognito', 'payer-subject');
    const id = (
      await post(server, upstream, owner, '/live/invoices', {
        reference: 'INV-SLOW',
        description: 'Slow approval',
        payerId: payer.holder,
        tokenDeploymentId: upstream.asset.token_deployment_id,
        lines: [{ description: 'Seat', quantity: '1', lineTotal: '1.5' }],
      })
        .set('Idempotency-Key', randomUUID())
        .expect(201)
    ).body.id as string;
    await post(server, upstream, owner, `/live/invoices/${id}/issue`, {
      revision: 1,
    }).expect(201);
    upstream.controls.approveDelayMs = 16_000;
    const approved = await post(
      server,
      upstream,
      payer,
      `/live/invoices/${id}/approve`,
    ).expect(201);
    expect(approved.body.payment.status).toBe('pending_sign');
    expect(upstream.payments.size).toBe(1);
    expect(upstream.observed.approvalKeys).toHaveLength(1);
  }, 60_000);
});
