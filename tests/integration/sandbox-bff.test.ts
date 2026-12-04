import { createHash } from 'node:crypto';
import { XKOVAMemberBffClient } from '@xkova/sdk/member-bff';
import {
  readCommittedMemberCallback,
  dropCompletedCallbackResponse,
} from '../fixtures/member-callback.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import request from 'supertest';
import { readFile } from 'node:fs/promises';
import { createSandboxApp } from '../../apps/api/src/sandbox/app.js';
import { oidcUpstream } from '../fixtures/oidc-upstream.js';

if (!process.env.DATABASE_URL)
  throw new Error('Use the isolated npm run test:db container');
const databaseUrl = process.env.DATABASE_URL;
const pool = new pg.Pool({ connectionString: databaseUrl });
let app: Awaited<ReturnType<typeof createSandboxApp>> | undefined;
beforeAll(async () => {
  await pool.query(await readFile('migrations/001-foundation.sql', 'utf8'));
  await pool.query(
    await readFile('migrations/002-sandbox-invoices.sql', 'utf8'),
  );
});
afterEach(async () => {
  await app?.close();
  app = undefined;
});
afterAll(() => pool.end());
async function start(upstream: ReturnType<typeof oidcUpstream>) {
  app = await createSandboxApp(upstream.settings, undefined, {
    fetchImpl: upstream.fetchImpl,
  });
  await app.listen(0, '127.0.0.1');
  return app.getHttpServer();
}
function cookieHeaders(response: request.Response): string[] {
  const value = response.headers['set-cookie'] as unknown;
  return Array.isArray(value)
    ? (value as string[])
    : typeof value === 'string'
      ? [value]
      : [];
}
function cookie(response: request.Response, suffix: string) {
  const values = cookieHeaders(response);
  const found = values?.find((value) => value.split('=')[0]!.endsWith(suffix));
  expect(found).toBeTruthy();
  return found!.split(';')[0]!;
}
async function begin(
  server: ReturnType<NonNullable<typeof app>['getHttpServer']>,
  upstream: ReturnType<typeof oidcUpstream>,
  provider = 'auth0',
) {
  const response = await request(server)
    .post(`/api/auth/${provider}/start`)
    .set('Origin', upstream.settings.origin)
    .send({})
    .expect(201);
  const flow = cookie(response, `flow-${provider}`);
  expect(cookieHeaders(response)[0]!).toMatch(/Secure/);
  expect(cookieHeaders(response)[0]!).toMatch(/HttpOnly/);
  expect(cookieHeaders(response)[0]!).toMatch(/SameSite=Lax/);
  return { flow, callback: upstream.callback(response.body.authorizationUrl) };
}

describe('T02/T03/T04 actual sandbox BFF HTTP + PostgreSQL + signed synthetic OIDC (not hosted-provider evidence)', () => {
  it.each(['auth0', 'cognito', 'oidc'] as const)(
    'keeps the original existing-member binding on normal %s callbacks and completed retries',
    async (provider) => {
      // The generic `oidc` slot runs beside both tested slots, with its own registration and member.
      const u = oidcUpstream(
        databaseUrl,
        provider === 'oidc' ? ['auth0', 'cognito', 'oidc'] : undefined,
      );
      u.controls.enrollmentCreated = false;
      const server = await start(u),
        flow = await begin(server, u, provider);
      if (provider === 'oidc')
        expect(
          (await request(server).get('/api/runtime').expect(200)).body
            .providers,
        ).toEqual(['auth0', 'cognito', 'oidc']);
      const first = await request(server)
        .get(flow.callback)
        .set('Cookie', flow.flow)
        .expect(303);
      const original = await readCommittedMemberCallback(
        pool,
        u.settings,
        provider,
        flow.callback,
      );
      const registration = u.settings.providers.find((p) => p.id === provider)!;
      expect(original.callback.enrollment).toMatchObject({
        accountHolderId: u.holders.get(provider),
        applicationId: registration.applicationId,
        applicationConfigVersion: registration.applicationConfigVersion,
        providerNamespace: registration.providerNamespace,
        subjectHash: createHash('sha256').update('same-subject').digest('hex'),
        assurance: { nonceBound: true },
      });
      expect(original.session.applicationData.subjectHash).toBe(
        original.callback.enrollment!.subjectHash,
      );
      expect(original.session.accountHolderId).toBe(
        original.callback.enrollment!.accountHolderId,
      );
      expect(
        createHash('sha256')
          .update(original.session.providerSubject)
          .digest('hex'),
      ).not.toBe(original.callback.enrollment!.subjectHash);
      const recovered = await request(server)
        .get(flow.callback)
        .set('Cookie', flow.flow)
        .expect(303);
      expect(cookie(recovered, 'sandbox')).toBe(cookie(first, 'sandbox'));
      expect(u.observed.providerExchanges).toBe(1);
      expect(u.observed.enrollments).toHaveLength(1);
      expect(
        (
          await readCommittedMemberCallback(
            pool,
            u.settings,
            provider,
            flow.callback,
          )
        ).reference,
      ).toBe(original.reference);
      const auth = new XKOVAMemberBffClient({
        baseUrl: u.settings.apiUrl,
        apiKey: registration.apiKey,
        publishableKey: registration.publishableKey,
        fetchImpl: u.fetchImpl,
      });
      await auth.signOutExactSession(original.session.sessionId);
      await expect(
        auth.getSession(original.session.sessionId),
      ).rejects.toMatchObject({
        status: 401,
        code: 'member_auth_session_revoked',
      });
    },
  );

  it.each(['auth0', 'cognito'] as const)(
    'cleans the original existing-member %s session after callback response loss and restart without a delivered cookie',
    async (provider) => {
      const u = oidcUpstream(databaseUrl);
      u.controls.enrollmentCreated = false;
      let server = await start(u);
      const flow = await begin(server, u, provider);
      let droppedStatus: number | undefined;
      server.prependOnceListener(
        'request',
        dropCompletedCallbackResponse(flow.callback, (status) => {
          droppedStatus = status;
        }),
      );
      await expect(
        request(server).get(flow.callback).set('Cookie', flow.flow),
      ).rejects.toThrow(/socket hang up|ECONNRESET|aborted/i);
      expect(droppedStatus).toBe(303);
      const original = await readCommittedMemberCallback(
        pool,
        u.settings,
        provider,
        flow.callback,
      );
      expect(original.callback.enrollment!.accountHolderId).toBe(
        original.session.accountHolderId,
      );
      expect(original.session.applicationData.subjectHash).toBe(
        original.callback.enrollment!.subjectHash,
      );
      await app!.close();
      app = undefined;
      server = await start(u);
      const registration = u.settings.providers.find((p) => p.id === provider)!;
      const auth = new XKOVAMemberBffClient({
        baseUrl: u.settings.apiUrl,
        apiKey: registration.apiKey,
        publishableKey: registration.publishableKey,
        fetchImpl: u.fetchImpl,
      });
      expect(
        (await auth.getSession(original.session.sessionId)).accountHolderId,
      ).toBe(original.callback.enrollment!.accountHolderId);
      await auth.signOutExactSession(original.session.sessionId);
      await expect(
        auth.getSession(original.session.sessionId),
      ).rejects.toMatchObject({
        status: 401,
        code: 'member_auth_session_revoked',
      });
      expect(u.observed.logouts).toContain(original.session.sessionId);
      expect(u.observed.providerExchanges).toBe(1);
      expect(u.observed.enrollments).toHaveLength(1);
      expect(
        (await request(server).get('/api/live/session').expect(200)).body,
      ).toEqual({ signedIn: false });
    },
  );

  it('never issues an application cookie when the established member differs from the verified enrollment', async () => {
    const upstream = oidcUpstream(databaseUrl);
    const server = await start(upstream);
    const flow = await begin(server, upstream);
    upstream.controls.wrongSessionHolder = true;
    const response = await request(server)
      .get(flow.callback)
      .set('Cookie', flow.flow)
      .expect(303);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers.location).toContain('recoverable');
    expect(upstream.observed.providerExchanges).toBe(1);
    expect(upstream.observed.enrollments).toHaveLength(1);
    const projection = await request(server)
      .get('/api/live/session')
      .set('Cookie', flow.flow)
      .expect(200);
    expect(projection.body).toEqual({ signedIn: false });
  });

  it('rejects a changed registered namespace before accepting any login', async () => {
    const upstream = oidcUpstream(databaseUrl);
    // Present a changed upstream namespace while the local pin remains the original value.
    const provider = upstream.settings.providers[0]!;
    const issuer = provider.issuer;
    provider.providerNamespace = 'wrong:namespace';
    const transport = upstream.fetchImpl;
    const settings = {
      ...upstream.settings,
      providers: [
        { ...provider, providerNamespace: `oidc:${issuer}` },
        ...upstream.settings.providers.slice(1),
      ],
    };
    await expect(
      createSandboxApp(settings, undefined, { fetchImpl: transport }),
    ).rejects.toThrow('Sandbox registration or persistence preflight failed');
  });

  it('recovers staged enrollment after app restart, isolates provider namespaces and enforces CSRF/ownership/exact logout', async () => {
    const upstream = oidcUpstream(databaseUrl);
    let server = await start(upstream);
    const auth0 = await begin(server, upstream);
    await request(server).get(auth0.callback).expect(400);
    await request(server)
      .get(auth0.callback.replace('/auth0/', '/cognito/'))
      .set('Cookie', auth0.flow)
      .expect(400);
    upstream.controls.enrollmentUnavailable = true;
    const failed = await request(server)
      .get(auth0.callback)
      .set('Cookie', auth0.flow)
      .expect(303);
    expect(failed.headers.location).toContain('recoverable');
    expect(failed.headers['set-cookie']).toBeUndefined();
    expect(upstream.observed.providerExchanges).toBe(1);
    await request(server)
      .get(`${auth0.callback}-changed`)
      .set('Cookie', auth0.flow)
      .expect(400);
    await app!.close();
    app = undefined;
    upstream.controls.enrollmentUnavailable = false;
    server = await start(upstream);
    const recovered = await request(server)
      .post('/api/auth/auth0/retry')
      .set('Origin', upstream.settings.origin)
      .set('Cookie', auth0.flow)
      .send({})
      .expect(200);
    const auth0Cookie = cookie(recovered, 'sandbox');
    expect(
      cookieHeaders(recovered).find((value: string) =>
        value.startsWith(auth0Cookie),
      ),
    ).toMatch(/SameSite=Strict/);
    expect(upstream.observed.providerExchanges).toBe(1);
    expect(new Set(upstream.observed.enrollments).size).toBe(1);
    const projection = await request(server)
      .get('/api/live/session')
      .set('Cookie', auth0Cookie)
      .expect(200);
    expect(projection.body.accountHolderId).toBe(upstream.holders.get('auth0'));
    expect(JSON.stringify(projection.body)).not.toMatch(
      /same-subject|fixture-refresh|xkv_test_|proof_token|session_id/,
    );
    await request(server)
      .post('/api/live/wallets/provision')
      .set('Origin', upstream.settings.origin)
      .set('Cookie', auth0Cookie)
      .send({})
      .expect(403);
    const mutate = (route: string) =>
      request(server)
        .post(route)
        .set('Origin', upstream.settings.origin)
        .set('Cookie', auth0Cookie)
        .set('X-CSRF-Token', projection.body.csrf)
        .send({});
    await Promise.all([
      mutate('/api/live/wallets/provision').expect(201),
      mutate('/api/live/wallets/provision').expect(201),
    ]);
    expect(new Set(upstream.observed.provisioningKeys).size).toBe(1);
    await request(server)
      .get('/api/live/wallets?accountHolderId=browser-selected')
      .set('Cookie', auth0Cookie)
      .expect(400);
    await request(server)
      .post('/api/live/session/refresh')
      .set('Origin', 'https://wrong.example.test')
      .set('Cookie', auth0Cookie)
      .send({})
      .expect(403);
    await request(server)
      .get('/api/live/wallets/ea7aa582-c6ef-4f61-8f76-6ff20f915a42')
      .set('Cookie', auth0Cookie)
      .expect(404);
    const cognito = await begin(server, upstream, 'cognito');
    const cognitoResponse = await request(server)
      .get(cognito.callback)
      .set('Cookie', cognito.flow)
      .expect(303);
    const cognitoCookie = cookie(cognitoResponse, 'sandbox');
    const second = await request(server)
      .get('/api/live/session')
      .set('Cookie', cognitoCookie)
      .expect(200);
    expect(second.body.accountHolderId).toBe(upstream.holders.get('cognito'));
    expect(second.body.accountHolderId).not.toBe(
      projection.body.accountHolderId,
    );
    await request(server)
      .get(`/api/live/wallets/${upstream.walletIds.get('auth0')}`)
      .set('Cookie', cognitoCookie)
      .expect(404);
    await request(server)
      .get(`/api/live/wallets/${upstream.walletIds.get('cognito')}`)
      .set('Cookie', auth0Cookie)
      .expect(404);
    await mutate('/api/live/session/refresh').expect(201);
    expect(upstream.observed.refreshes).toBeGreaterThan(0);
    await mutate('/api/live/logout').expect(201);
    await request(server)
      .get('/api/live/profile')
      .set('Cookie', auth0Cookie)
      .expect(401);
    const replay = await request(server)
      .get(auth0.callback)
      .set('Cookie', auth0.flow)
      .expect(303);
    expect(replay.headers['set-cookie']).toBeUndefined();
    await request(server)
      .get('/api/live/profile')
      .set('Cookie', cognitoCookie)
      .expect(200);
    const encrypted = await pool.query(
      'SELECT envelope::text AS value FROM helper_records WHERE namespace LIKE $1',
      [`${upstream.settings.starter}:%`],
    );
    expect(encrypted.rows.map((row) => row.value).join('')).not.toContain(
      'same-subject',
    );
    expect(encrypted.rows.map((row) => row.value).join('')).not.toContain(
      'fixture-refresh',
    );
  });
  it('never redeems a consumed provider code again after response loss before proof staging', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream);
    const flow = await begin(server, upstream);
    upstream.controls.providerResponseLost = true;
    const failed = await request(server)
      .get(flow.callback)
      .set('Cookie', flow.flow)
      .expect(303);
    expect(failed.headers['set-cookie']).toBeUndefined();
    upstream.controls.providerResponseLost = false;
    await request(server)
      .get(flow.callback)
      .set('Cookie', flow.flow)
      .expect(303);
    await request(server)
      .post('/api/auth/auth0/retry')
      .set('Origin', upstream.settings.origin)
      .set('Cookie', flow.flow)
      .send({})
      .expect(400);
    expect(upstream.observed.providerExchanges).toBe(1);
    expect(upstream.observed.enrollments).toHaveLength(0);
  });
  it('does not enroll a signed but nonce-mismatched proof', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream);
    const flow = await begin(server, upstream);
    upstream.controls.proofNonceWrong = true;
    await request(server)
      .get(flow.callback)
      .set('Cookie', flow.flow)
      .expect(303);
    expect(upstream.observed.enrollments).toHaveLength(0);
    await request(server)
      .get('/api/live/profile')
      .set('Cookie', flow.flow)
      .expect(401);
  });
  it('handles genuine provider rejection as terminal without returning provider error details or redeeming a code', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream);
    const flow = await begin(server, upstream);
    const url = new URL(flow.callback, upstream.settings.origin);
    url.searchParams.delete('code');
    url.searchParams.set('error', 'access_denied');
    url.searchParams.set(
      'error_description',
      'fixture-private-provider-detail',
    );
    const result = await request(server)
      .get(url.pathname + url.search)
      .set('Cookie', flow.flow)
      .expect(303);
    expect(result.headers.location).toContain('auth=failed');
    expect(result.headers.location).not.toContain(
      'fixture-private-provider-detail',
    );
    expect(cookieHeaders(result)[0]!).toContain('Max-Age=0');
    expect(upstream.observed.providerExchanges).toBe(0);
    expect(upstream.observed.enrollments).toHaveLength(0);
  });
  it('rejects a workspace registration mismatch before accepting login', async () => {
    const upstream = oidcUpstream(databaseUrl);
    upstream.controls.wrongWorkspace = true;
    await expect(start(upstream)).rejects.toThrow('preflight failed');
    expect(upstream.observed.providerExchanges).toBe(0);
  });
  it('rejects foreign-wallet data through both list and readiness projections', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream);
    const flow = await begin(server, upstream);
    const result = await request(server)
      .get(flow.callback)
      .set('Cookie', flow.flow)
      .expect(303);
    const session = cookie(result, 'sandbox');
    upstream.controls.wrongWalletOwner = true;
    await request(server)
      .get('/api/live/wallets')
      .set('Cookie', session)
      .expect(403);
    await request(server)
      .get('/api/live/readiness')
      .set('Cookie', session)
      .expect(403);
  });
  it('returns bounded safe JSON errors for malformed and oversized request bodies', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream);
    const malformed = await request(server)
      .post('/api/auth/auth0/start')
      .set('Origin', upstream.settings.origin)
      .set('Content-Type', 'application/json')
      .send('{"fixtureSecret":really-private-fixture')
      .expect(400);
    expect(malformed.body.code).toBe('HTTP_400');
    expect(JSON.stringify(malformed.body)).not.toContain('SyntaxError');
    expect(JSON.stringify(malformed.body)).not.toContain(
      'really-private-fixture',
    );
    const oversized = await request(server)
      .post('/api/auth/auth0/start')
      .set('Origin', upstream.settings.origin)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ unexpected: 'x'.repeat(20000) }))
      .expect(413);
    expect(oversized.body.code).toBe('HTTP_413');
  });
});
