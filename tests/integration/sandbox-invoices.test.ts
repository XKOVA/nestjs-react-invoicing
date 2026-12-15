import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { RecordCipher } from '../../apps/api/src/persistence/cipher.js';
import { HelperStore } from '../../apps/api/src/persistence/helper-store.js';
import { SandboxInvoiceStore } from '../../apps/api/src/sandbox/invoice-store.js';
import { LIST_RECONCILE_CONCURRENCY } from '../../apps/api/src/sandbox/invoices.js';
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
async function start(upstream: ReturnType<typeof oidcUpstream>) {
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
  server: ReturnType<NonNullable<typeof app>['getHttpServer']>,
  upstream: ReturnType<typeof oidcUpstream>,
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
  expect(session.body.signedIn).toBe(true);
  return {
    cookie,
    csrf: session.body.csrf as string,
    holder: session.body.accountHolderId as string,
  };
}
type Actor = Awaited<ReturnType<typeof login>>;
function post(
  server: ReturnType<NonNullable<typeof app>['getHttpServer']>,
  upstream: ReturnType<typeof oidcUpstream>,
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
function draft(upstream: ReturnType<typeof oidcUpstream>, payer: Actor) {
  return {
    reference: 'INV-SYNTHETIC',
    description: 'Synthetic workshop',
    payerId: payer.holder,
    tokenDeploymentId: upstream.asset.token_deployment_id,
    lines: [
      {
        description: 'Two seats, total includes quantity',
        quantity: '2',
        lineTotal: '25.000001',
      },
    ],
  };
}
async function create(
  server: ReturnType<NonNullable<typeof app>['getHttpServer']>,
  upstream: ReturnType<typeof oidcUpstream>,
  owner: Actor,
  payer: Actor,
) {
  const body = draft(upstream, payer);
  const result = await post(server, upstream, owner, '/live/invoices', body)
    .set('Idempotency-Key', randomUUID())
    .expect(201);
  expect(result.body.units).toBe('25000001');
  return result.body.id as string;
}

describe('IN-L01/IN-L02 confidential invoice HTTP + PostgreSQL + signed local provider doubles; no live signing evidence', () => {
  it.each([
    ['auth0', 'auth0'],
    ['auth0', 'cognito'],
    ['cognito', 'auth0'],
    ['cognito', 'cognito'],
  ])(
    'runs requester %s / payer %s through exact request, fresh proof, controlled signing handoff and synthetic authoritative outcome',
    async (requesterProvider, payerProvider) => {
      const upstream = oidcUpstream(databaseUrl),
        server = await start(upstream);
      const owner = await login(server, upstream, requesterProvider!),
        payer = await login(server, upstream, payerProvider!, 'payer-subject');
      const id = await create(server, upstream, owner, payer);
      await post(server, upstream, payer, `/live/invoices/${id}/issue`, {
        revision: 1,
      }).expect(404);
      await post(server, upstream, owner, `/live/invoices/${id}/issue`, {
        revision: 1,
      }).expect(201);
      await post(
        server,
        upstream,
        owner,
        `/live/invoices/${id}/approve`,
      ).expect(403);
      await post(server, upstream, payer, `/live/invoices/${id}/cancel`).expect(
        403,
      );
      await request(server)
        .get(`/api/live/invoices/${id}/receipt`)
        .set('Cookie', owner.cookie)
        .expect(409);
      const approved = await post(
        server,
        upstream,
        payer,
        `/live/invoices/${id}/approve`,
      ).expect(201);
      expect(approved.body.payment.status).toBe('pending_sign');
      expect(approved.body.request.paymentId).toBe(approved.body.payment.id);
      expect(JSON.stringify(approved.body)).not.toMatch(
        /issueKey|actionKeys|session_id|refresh_token|proof_token|fixture-only/,
      );
      await post(
        server,
        upstream,
        owner,
        `/live/invoices/${id}/signing/start`,
      ).expect(403);
      const action = await post(
        server,
        upstream,
        payer,
        `/live/invoices/${id}/signing/start`,
      ).expect(200);
      const launch = new URL(action.body.authorizationUrl);
      expect(launch.searchParams.get('max_age')).toBe('120');
      expect(launch.searchParams.get('acr_values')).toBe('fixture:strong');
      expect(launch.searchParams.get('prompt')).toBe('login');
      const callback = upstream.callback(
        action.body.authorizationUrl,
        'payer-subject',
      );
      await request(server).get(callback).expect(400);
      const signed = await request(server)
        .get(callback)
        .set('Cookie', cookies(action))
        .expect(303);
      const destination = new URL(signed.headers.location!);
      expect(destination.origin).toBe(upstream.settings.signingOrigin);
      expect(destination.pathname).toBe('/api/member-action/exchange');
      expect(destination.searchParams.get('return_to')).toBe(
        `${upstream.settings.origin}/?payment=${approved.body.payment.id}`,
      );
      expect(destination.searchParams.get('code')).toBe(
        `fixture-one-use-${approved.body.payment.id}`,
      );
      expect(upstream.observed.actionPayments).toEqual([
        approved.body.payment.id,
      ]);
      await request(server)
        .get(`/api/live/invoices/${id}/receipt`)
        .set('Cookie', payer.cookie)
        .expect(409);
      const payment = upstream.payments.get(approved.body.payment.id)!;
      payment.status = 'submission_unknown';
      const unknown = await request(server)
        .get(`/api/live/invoices/${id}`)
        .set('Cookie', owner.cookie)
        .expect(200);
      expect(unknown.body.payment.status).toBe('submission_unknown');
      payment.status = 'confirmed';
      payment.tx_ref = 'synthetic-chain-transaction';
      payment.finalized_at = new Date().toISOString();
      for (const actor of [owner, payer]) {
        const receipt = await request(server)
          .get(`/api/live/invoices/${id}/receipt`)
          .set('Cookie', actor.cookie)
          .expect(200);
        expect(receipt.body.payment.status).toBe('confirmed');
        expect(receipt.body.payment.transaction).toBe(
          'synthetic-chain-transaction',
        );
      }
      const ciphertext = await pool.query(
        'SELECT envelope::text AS value FROM sandbox_invoices WHERE id=$1',
        [id],
      );
      expect(ciphertext.rows[0].value).not.toMatch(
        /Synthetic workshop|INV-SYNTHETIC|issueKey|25000001/,
      );
      expect(new Set(upstream.observed.requestKeys).size).toBe(1);
      expect(new Set(upstream.observed.approvalKeys).size).toBe(1);
    },
  );
  it('serializes retries, reconciles accepted response loss across app restart, and refuses changed revision/payer/amount authority', async () => {
    const upstream = oidcUpstream(databaseUrl);
    let server = await start(upstream);
    const owner = await login(server, upstream, 'auth0'),
      payer = await login(server, upstream, 'cognito', 'payer-subject');
    const input = draft(upstream, payer),
      key = randomUUID();
    const created = await post(server, upstream, owner, '/live/invoices', input)
        .set('Idempotency-Key', key)
        .expect(201),
      id = created.body.id as string;
    await post(server, upstream, owner, '/live/invoices', {
      ...input,
      description: 'changed',
    })
      .set('Idempotency-Key', key)
      .expect(409);
    await post(server, upstream, owner, `/live/invoices/${id}/issue`, {
      revision: 99,
    }).expect(409);
    upstream.controls.requestResponseLost = true;
    await post(server, upstream, owner, `/live/invoices/${id}/issue`, {
      revision: 1,
    }).expect(503);
    expect(upstream.requests.size).toBe(1);
    upstream.controls.requestResponseLost = false;
    await app!.close();
    app = undefined;
    server = await start(upstream);
    const recovered = await request(server)
      .get(`/api/live/invoices/${id}`)
      .set('Cookie', owner.cookie)
      .expect(200);
    expect(recovered.body.phase).toBe('unknown');
    expect(recovered.body.request).toBeNull();
    await Promise.all([
      post(server, upstream, owner, `/live/invoices/${id}/issue`, {
        revision: 1,
      }).expect(201),
      post(server, upstream, owner, `/live/invoices/${id}/issue`, {
        revision: 1,
      }).expect(201),
    ]);
    expect(upstream.observed.requestKeys).toHaveLength(2);
    expect(new Set(upstream.observed.requestKeys).size).toBe(1);
    await post(server, upstream, owner, `/live/invoices/${id}/edit`, {
      ...input,
      revision: 1,
    }).expect(409);
    upstream.controls.approvalResponseLost = true;
    await post(server, upstream, payer, `/live/invoices/${id}/approve`).expect(
      503,
    );
    upstream.controls.approvalResponseLost = false;
    const paid = await post(
      server,
      upstream,
      payer,
      `/live/invoices/${id}/approve`,
    ).expect(201);
    expect(paid.body.payment.status).toBe('pending_sign');
    expect(upstream.payments.size).toBe(1);
    expect(upstream.observed.approvalKeys).toHaveLength(1);
    for (const control of [
      'wrongPaymentPayer',
      'wrongPaymentAmount',
      'wrongPaymentWallet',
    ] as const) {
      upstream.controls[control] = true;
      await request(server)
        .get(`/api/live/invoices/${id}`)
        .set('Cookie', payer.cookie)
        .expect(403);
      upstream.controls[control] = false;
    }
    const stranger = await login(server, upstream, 'cognito');
    await request(server)
      .get(`/api/live/invoices/${id}`)
      .set('Cookie', stranger.cookie)
      .expect(404);
    const list = await request(server)
      .get('/api/live/invoices')
      .set('Cookie', stranger.cookie)
      .expect(200);
    expect(list.body.invoices).toEqual([]);
    await request(server)
      .post(`/api/live/invoices/${id}/approve`)
      .set('Origin', upstream.settings.origin)
      .set('Cookie', payer.cookie)
      .send({})
      .expect(403);
    await post(server, upstream, payer, `/live/invoices/${id}/approve`, {
      accountHolderId: owner.holder,
    }).expect(400);
  });
  it('retains a staged fresh proof across restart and completion loss without reusing the provider code, rejects altered callback and unreviewed signing origin', async () => {
    const upstream = oidcUpstream(databaseUrl);
    let server = await start(upstream);
    const owner = await login(server, upstream, 'auth0'),
      payer = await login(server, upstream, 'cognito', 'payer-subject');
    const id = await create(server, upstream, owner, payer);
    await post(server, upstream, owner, `/live/invoices/${id}/issue`, {
      revision: 1,
    }).expect(201);
    await post(server, upstream, payer, `/live/invoices/${id}/approve`).expect(
      201,
    );
    const action = await post(
      server,
      upstream,
      payer,
      `/live/invoices/${id}/signing/start`,
    ).expect(200);
    const callback = upstream.callback(
        action.body.authorizationUrl,
        'payer-subject',
      ),
      flow = cookies(action);
    upstream.controls.completionUnavailable = true;
    const interrupted = await request(server)
      .get(callback)
      .set('Cookie', flow)
      .expect(303);
    expect(interrupted.headers.location).toContain('action=recoverable');
    const exchanges = upstream.observed.providerExchanges;
    await app!.close();
    app = undefined;
    server = await start(upstream);
    await request(server)
      .get(callback + 'changed')
      .set('Cookie', flow)
      .expect(400);
    upstream.controls.completionUnavailable = false;
    upstream.controls.wrongSigningOrigin = true;
    await request(server).get(callback).set('Cookie', flow).expect(403);
    expect(upstream.observed.providerExchanges).toBe(exchanges);
    // The completed upstream projection is retained, so a changed signing destination cannot be overwritten by a replacement result.
    upstream.controls.wrongSigningOrigin = false;
    await request(server).get(callback).set('Cookie', flow).expect(403);
    expect(upstream.observed.providerExchanges).toBe(exchanges);
  });
  it('rejects another verified subject and refuses recovery without a staged action proof', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      owner = await login(server, upstream, 'auth0'),
      payer = await login(server, upstream, 'cognito', 'payer-subject');
    const id = await create(server, upstream, owner, payer);
    await post(server, upstream, owner, `/live/invoices/${id}/issue`, {
      revision: 1,
    }).expect(201);
    await post(server, upstream, payer, `/live/invoices/${id}/approve`).expect(
      201,
    );
    const action = await post(
      server,
      upstream,
      payer,
      `/live/invoices/${id}/signing/start`,
    ).expect(200);
    const launch = new URL(action.body.authorizationUrl);
    await request(server)
      .get(upstream.callback(launch.href, 'different-member'))
      .set('Cookie', cookies(action))
      .expect(401);
    const exchanges = upstream.observed.providerExchanges;
    await post(server, upstream, payer, '/member-actions/cognito/retry', {
      state: launch.searchParams.get('state'),
    })
      .set('Cookie', [payer.cookie, cookies(action)].join('; '))
      .expect(400);
    expect(upstream.observed.providerExchanges).toBe(exchanges);
    expect(upstream.observed.actionPayments).toHaveLength(1);
    const invoice = await request(server)
      .get(`/api/live/invoices/${id}`)
      .set('Cookie', payer.cookie)
      .expect(200);
    expect(invoice.body.payment.status).toBe('pending_sign');
  });
  it('allows only payer decline/requester cancellation and refuses excess precision and self-payer requests', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      owner = await login(server, upstream, 'auth0'),
      payer = await login(server, upstream, 'cognito', 'payer-subject');
    const input = draft(upstream, payer);
    await post(server, upstream, owner, '/live/invoices', {
      ...input,
      lines: [
        {
          description: 'invalid precision',
          quantity: '1',
          lineTotal: '0.0000001',
        },
      ],
    })
      .set('Idempotency-Key', randomUUID())
      .expect(400);
    await post(server, upstream, owner, '/live/invoices', {
      ...input,
      payerId: owner.holder,
    })
      .set('Idempotency-Key', randomUUID())
      .expect(400);
    for (const decision of ['decline', 'cancel']) {
      const id = await create(server, upstream, owner, payer);
      await post(server, upstream, owner, `/live/invoices/${id}/issue`, {
        revision: 1,
      }).expect(201);
      const result = await post(
        server,
        upstream,
        decision === 'decline' ? payer : owner,
        `/live/invoices/${id}/${decision}`,
      ).expect(201);
      expect(result.body.request.state).toBe(
        decision === 'decline' ? 'declined' : 'cancelled',
      );
      expect(result.body.payment).toBeNull();
    }
    expect(upstream.payments.size).toBe(0);
  });
  it('preserves only the documented balance-pending SDK error as safe 503 with validated retry guidance', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      payer = await login(server, upstream, 'cognito', 'payer-subject');
    const read = () =>
      request(server).get('/api/live/balances').set('Cookie', payer.cookie);
    const httpDate = new Date('2030-01-01T00:00:00Z').toUTCString();
    for (const retryAfter of ['3', httpDate, '-1', 'not-a-delay', undefined]) {
      upstream.controls.balanceFailure = {
        status: 503,
        code: 'service_unavailable',
        ...(retryAfter ? { retryAfter } : {}),
      };
      const pending = await read().expect(503);
      expect(pending.body.code).toBe('service_unavailable');
      expect(pending.body.message).toBe(
        'Your wallet balance is not ready yet. Wait before refreshing.',
      );
      const delay = pending.headers['retry-after'];
      if (retryAfter === httpDate) {
        const seconds = Math.ceil((Date.parse(httpDate) - Date.now()) / 1000);
        expect(Number(delay)).toBeGreaterThanOrEqual(seconds);
        expect(Number(delay)).toBeLessThanOrEqual(seconds + 2);
      } else {
        expect(delay).toBe(retryAfter === '3' ? '3' : undefined);
      }
      expect(JSON.stringify(pending.body)).not.toMatch(
        /Synthetic upstream|fixture-private|correlation_id/,
      );
    }
    for (const failure of [
      { status: 503, code: 'unexpected_upstream' },
      { status: 502, code: 'service_unavailable' },
    ]) {
      upstream.controls.balanceFailure = failure;
      const failed = await read().expect(502);
      expect(failed.body.code).toBe('HTTP_502');
      expect(failed.headers['retry-after']).toBeUndefined();
    }
    upstream.controls.balanceFailure = undefined;
    expect((await read().expect(200)).body).toEqual({
      balances: [],
      data_freshness: [],
    });
    await request(server).get('/api/live/balances').expect(401);
    expect(upstream.observed.fundingKeys).toHaveLength(0);
  });
  it('reconciles invoice lists in bounded batches while preserving every named-payer record', async () => {
    const upstream = oidcUpstream(databaseUrl);
    let concurrent = 0;
    let peak = 0;
    let reads = 0;
    const fetchImpl: typeof fetch = async (input, options) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (
        options?.method !== 'GET' ||
        !/\/payment-requests\/[^/]+$/.test(url.pathname)
      )
        return upstream.fetchImpl(input, options);
      concurrent++;
      peak = Math.max(peak, concurrent);
      reads++;
      try {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return await upstream.fetchImpl(input, options);
      } finally {
        concurrent--;
      }
    };
    const server = await start({ ...upstream, fetchImpl });
    const owner = await login(server, upstream, 'auth0');
    const payer = await login(server, upstream, 'cognito', 'payer-subject');
    const ids: string[] = [];
    for (let count = 0; count < 6; count++) {
      const id = await create(server, upstream, owner, payer);
      await post(server, upstream, owner, `/live/invoices/${id}/issue`, {
        revision: 1,
      }).expect(201);
      ids.push(id);
    }
    reads = 0;
    peak = 0;
    const list = await request(server)
      .get('/api/live/invoices')
      .set('Cookie', payer.cookie)
      .expect(200);
    expect(list.body.invoices.map(({ id }: { id: string }) => id)).toEqual(
      ids.sort(),
    );
    expect(reads).toBe(6);
    expect(peak).toBe(LIST_RECONCILE_CONCURRENCY);
  });

  it('forwards the history cursor only through the current member resource', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      payer = await login(server, upstream, 'cognito', 'payer-subject');
    const route = '/api/live/activity';
    await request(server)
      .get(route + '?cursor=opaque-page')
      .expect(401);
    await request(server)
      .get(route + '?cursor=opaque-page&member=other')
      .set('Cookie', payer.cookie)
      .expect(400);
    await request(server)
      .get(route + '?cursor=opaque-page')
      .set('Cookie', payer.cookie)
      .expect(200);
    expect(upstream.observed.activityReads).toEqual([
      { holder: payer.holder, cursor: 'opaque-page' },
    ]);
  });

  it('funds the explicitly selected numeric EVM catalog chain and rejects invalid or mismatched references', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      payer = await login(server, upstream, 'cognito', 'payer-subject');
    const catalog = await request(server)
      .get('/api/live/assets')
      .set('Cookie', payer.cookie)
      .expect(200);
    const selected = catalog.body.assets.find(
      (asset: { id: string }) =>
        asset.id === upstream.asset.token_deployment_id,
    );
    expect(selected.chainRef).toBe('43113');
    const input = {
      reference: randomUUID(),
      tokenId: selected.id,
      amount: '25.00',
    };
    for (const invalid of [
      'eip155:43113',
      '043113',
      '43113.0',
      '1e5',
      '9007199254740992',
    ]) {
      upstream.asset.chain_ref = invalid;
      await post(server, upstream, payer, '/live/funding', input).expect(400);
    }
    upstream.asset.chain_ref = '43113';
    upstream.controls.walletChainRef = '84532';
    await post(server, upstream, payer, '/live/funding', input).expect(409);
    expect(upstream.observed.fundingKeys).toHaveLength(0);
    upstream.controls.walletChainRef = undefined;
    const funded = await post(
      server,
      upstream,
      payer,
      '/live/funding',
      input,
    ).expect(201);
    expect(funded.body.state).toBe('pending_issuance');
    expect(upstream.observed.fundingKeys).toHaveLength(1);
    expect(upstream.funding.get(funded.body.id)!.chain.ref).toBe('43113');
  });

  it('derives bounded sandbox funding from current-member bank/wallet resources and reconciles the retained operation after response loss', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      payer = await login(server, upstream, 'cognito', 'payer-subject');
    const input = {
      reference: randomUUID(),
      tokenId: upstream.asset.token_deployment_id,
      amount: '25.00',
    };
    await post(server, upstream, payer, '/live/funding', {
      ...input,
      accountHolderId: upstream.holders.get('auth0'),
    }).expect(400);
    await post(server, upstream, payer, '/live/funding', {
      ...input,
      amount: '100.01',
    }).expect(400);
    await post(server, upstream, payer, '/live/funding', {
      ...input,
      amount: '0.001',
    }).expect(400);
    upstream.controls.fundingResponseLost = true;
    await post(server, upstream, payer, '/live/funding', input).expect(503);
    expect(upstream.funding.size).toBe(1);
    const saved = await request(server)
      .get('/api/live/funding')
      .set('Cookie', payer.cookie)
      .expect(200);
    expect(saved.body.review.reference).toBe(input.reference);
    expect(saved.body.review.result).toBeNull();
    await post(server, upstream, payer, '/live/funding', {
      ...input,
      reference: randomUUID(),
    }).expect(409);
    upstream.controls.fundingResponseLost = false;
    const pending = await post(
      server,
      upstream,
      payer,
      '/live/funding',
      input,
    ).expect(201);
    expect(pending.body.state).toBe('pending_issuance');
    expect(pending.body.transactionHash).toBeNull();
    expect(upstream.observed.fundingKeys).toHaveLength(1);
    await post(server, upstream, payer, '/live/funding', {
      ...input,
      amount: '26.00',
    }).expect(409);
    const resource = upstream.funding.get(pending.body.id)!;
    resource.state = 'settled';
    resource.transaction_hash = `0x${'d'.repeat(64)}`;
    const confirmed = await post(
      server,
      upstream,
      payer,
      '/live/funding',
      input,
    ).expect(201);
    expect(confirmed.body.state).toBe('settled');
    expect(confirmed.body.transactionHash).toBe(resource.transaction_hash);
    upstream.controls.wrongFundingHolder = true;
    await post(server, upstream, payer, '/live/funding', input).expect(403);
  });
  it('keeps expired-metadata unknown financial fences through cleanup and never adopts equal memo/input or replays after the bounded window', async () => {
    const upstream = oidcUpstream(databaseUrl),
      server = await start(upstream),
      owner = await login(server, upstream, 'auth0');
    let payer = await login(server, upstream, 'cognito', 'payer-subject');
    const id = await create(server, upstream, owner, payer);
    upstream.controls.requestResponseLost = true;
    await post(server, upstream, owner, `/live/invoices/${id}/issue`, {
      revision: 1,
    }).expect(503);
    const original = [...upstream.requests.values()][0]!;
    upstream.requests.set(randomUUID(), { ...original, id: randomUUID() });
    const cipher = new RecordCipher(
      'current',
      new Map([['current', upstream.settings.encryptionKey]]),
    );
    const invoices = new SandboxInvoiceStore(pool, cipher),
      record = (await invoices.get(id))!;
    record.issueReplayUntil = Date.now() - 1;
    await invoices.replace(record);
    await pool.query(
      "UPDATE sandbox_invoices SET expires_at=now()-interval '1 day' WHERE id=$1",
      [id],
    );
    const fundingInput = {
      reference: randomUUID(),
      tokenId: upstream.asset.token_deployment_id,
      amount: '25.00',
    };
    upstream.controls.fundingResponseLost = true;
    await post(server, upstream, payer, '/live/funding', fundingInput).expect(
      503,
    );
    const fundingRows = await pool.query(
      "SELECT reference,envelope FROM helper_records WHERE namespace='invoicing:sandbox-funding'",
    );
    const own = fundingRows.rows.find((row) => {
      try {
        return (
          cipher.decrypt<{ reference: string }>(
            row.envelope,
            JSON.stringify(['invoicing:sandbox-funding', row.reference]),
          ).reference === fundingInput.reference
        );
      } catch {
        return false;
      }
    });
    expect(own).toBeDefined();
    const financial = new HelperStore<{
      expiresAt: number;
      replayUntil?: number;
    }>(pool, 'invoicing:sandbox-funding', cipher, { retainIndefinitely: true });
    const value = (await financial.get(own!.reference))!;
    await financial.replace(own!.reference, {
      ...value,
      replayUntil: Date.now() - 1,
    });
    await pool.query(
      "UPDATE helper_records SET expires_at=now()-interval '1 day' WHERE namespace='invoicing:sandbox-funding' AND reference=$1",
      [own!.reference],
    );
    await promisify(execFile)(process.execPath, ['scripts/cleanup.mjs']);
    const read = await request(server)
      .get(`/api/live/invoices/${id}`)
      .set('Cookie', owner.cookie)
      .expect(200);
    expect(read.body.phase).toBe('unknown');
    expect(read.body.request).toBeNull();
    expect(upstream.observed.requestLists).toBe(0);
    upstream.controls.requestResponseLost = false;
    upstream.controls.fundingResponseLost = false;
    upstream.controls.fundingListEmpty = true;
    await post(server, upstream, owner, `/live/invoices/${id}/issue`, {
      revision: 1,
    }).expect(409);
    await post(server, upstream, payer, '/live/funding', fundingInput).expect(
      409,
    );
    expect(upstream.observed.requestKeys).toHaveLength(1);
    expect(upstream.observed.fundingKeys).toHaveLength(1);
    await post(server, upstream, payer, '/live/logout').expect(201);
    payer = await login(server, upstream, 'cognito', 'payer-subject');
    const recovered = await request(server)
      .get('/api/live/funding')
      .set('Cookie', payer.cookie)
      .expect(200);
    expect(recovered.body.review.reference).toBe(fundingInput.reference);
    expect(await invoices.get(id)).not.toBeNull();
  });
  it('refuses retained invoice/funding work after API origin, app origin, registration, namespace or credential principal changes', async () => {
    const upstream = oidcUpstream(databaseUrl);
    let server = await start(upstream);
    const owner = await login(server, upstream, 'auth0'),
      payer = await login(server, upstream, 'cognito', 'payer-subject');
    const id = await create(server, upstream, owner, payer);
    const input = {
      reference: randomUUID(),
      tokenId: upstream.asset.token_deployment_id,
      amount: '25.00',
    };
    upstream.controls.fundingResponseLost = true;
    await post(server, upstream, payer, '/live/funding', input).expect(503);
    const changes = [
      () => {
        upstream.settings.apiUrl = 'https://api.example.test';
      },
      () => {
        upstream.settings.origin = 'https://localhost:5446';
      },
      () => {
        upstream.settings.providers.forEach((p) => {
          p.applicationConfigVersion++;
        });
      },
      () => {
        upstream.settings.providers.forEach((p) => {
          p.providerNamespace = 'changed:' + p.providerNamespace;
        });
      },
      () => {
        upstream.settings.providers.forEach((p) => {
          p.apiKeyId = randomUUID();
        });
      },
      () => {
        upstream.settings.providers.forEach((p) => {
          p.apiKey += '-rotated';
        });
      },
    ];
    for (const change of changes) {
      await app!.close();
      app = undefined;
      change();
      server = await start(upstream);
      await request(server)
        .get(`/api/live/invoices/${id}`)
        .set('Cookie', owner.cookie)
        .expect(409);
      // The changed API origin persists across later changes, so the saved review stays foreign:
      // withheld and counted in the view, and refused when the same reference is retried.
      const view = await request(server)
        .get('/api/live/funding')
        .set('Cookie', payer.cookie)
        .expect(200);
      expect(view.body).toEqual({ review: null, retired: [], withheld: 1 });
      await post(server, upstream, payer, '/live/funding', input).expect(409);
    }
    expect(upstream.observed.requestKeys).toHaveLength(0);
    expect(upstream.observed.fundingKeys).toHaveLength(1);
  });
  it('keeps the funding view after an expiring key and member connection are replaced, listing the earlier review retired with no XKOVA call', async () => {
    const upstream = oidcUpstream(databaseUrl);
    const base = upstream.fetchImpl,
      fundingCalls: string[] = [];
    upstream.fetchImpl = async (input, options) => {
      const path = new URL(String(input)).pathname;
      if (path.includes('/funding-requests') || path.includes('/ramps'))
        fundingCalls.push(path);
      return base(input, options);
    };
    let server = await start(upstream);
    let payer = await login(server, upstream, 'cognito', 'payer-subject');
    const earlier = {
      reference: randomUUID(),
      tokenId: upstream.asset.token_deployment_id,
      amount: '25.00',
    };
    const pending = await post(
      server,
      upstream,
      payer,
      '/live/funding',
      earlier,
    ).expect(201);
    expect(pending.body.state).toBe('pending_issuance');
    // Replacement: a new registration bound to a new key. The old one cannot be rebound.
    await app!.close();
    app = undefined;
    upstream.settings.providers.forEach((p) => {
      p.applicationId = randomUUID();
      p.apiKeyId = randomUUID();
      p.apiKey += '-replacement';
    });
    server = await start(upstream);
    payer = await login(server, upstream, 'cognito', 'payer-subject');
    fundingCalls.length = 0;
    const view = await request(server)
      .get('/api/live/funding')
      .set('Cookie', payer.cookie)
      .expect(200);
    expect(view.body).toEqual({
      review: null,
      retired: [
        {
          reference: earlier.reference,
          tokenId: earlier.tokenId,
          amount: earlier.amount,
          attempted: true,
          result: pending.body,
        },
      ],
      withheld: 0,
    });
    expect(fundingCalls).toEqual([]);
    const refused = await post(
      server,
      upstream,
      payer,
      '/live/funding',
      earlier,
    ).expect(409);
    expect(refused.body.message).toContain('earlier member connection');
    expect(fundingCalls).toEqual([]);
    expect(upstream.observed.fundingKeys).toHaveLength(1);
    // New work uses the current connection; the earlier review is kept, not re-pointed or deleted.
    const next = { ...earlier, reference: randomUUID(), amount: '10.00' };
    await post(server, upstream, payer, '/live/funding', next).expect(201);
    expect(upstream.observed.fundingKeys).toHaveLength(2);
    const after = await request(server)
      .get('/api/live/funding')
      .set('Cookie', payer.cookie)
      .expect(200);
    expect(after.body.review.reference).toBe(next.reference);
    expect(
      after.body.retired.map((r: { reference: string }) => r.reference),
    ).toEqual([earlier.reference]);
    expect(after.body.withheld).toBe(0);
  });
  it('keeps the invoice list after an expiring key and member connection are replaced, flagging old records retired with no XKOVA call', async () => {
    const upstream = oidcUpstream(databaseUrl);
    const base = upstream.fetchImpl,
      requestReads: string[] = [];
    upstream.fetchImpl = async (input, options) => {
      const path = new URL(String(input)).pathname;
      if (path.includes('/payment-requests/')) requestReads.push(path);
      return base(input, options);
    };
    let server = await start(upstream);
    let owner = await login(server, upstream, 'auth0');
    const payer = await login(server, upstream, 'cognito', 'payer-subject');
    const issued = await create(server, upstream, owner, payer),
      drafted = await create(server, upstream, owner, payer);
    await post(server, upstream, owner, `/live/invoices/${issued}/issue`, {
      revision: 1,
    }).expect(201);
    // Replacement: a new registration bound to a new key. The old one cannot be rebound.
    await app!.close();
    app = undefined;
    upstream.settings.providers.forEach((p) => {
      p.applicationId = randomUUID();
      p.apiKeyId = randomUUID();
      p.apiKey += '-replacement';
    });
    server = await start(upstream);
    owner = await login(server, upstream, 'auth0');
    requestReads.length = 0;
    const list = await request(server)
      .get('/api/live/invoices')
      .set('Cookie', owner.cookie)
      .expect(200);
    expect(list.body.withheld).toBe(0);
    expect(
      Object.fromEntries(
        list.body.invoices.map((i: { id: string; connection: string }) => [
          i.id,
          i.connection,
        ]),
      ),
    ).toEqual({ [issued]: 'retired', [drafted]: 'retired' });
    const detail = await request(server)
      .get(`/api/live/invoices/${issued}`)
      .set('Cookie', owner.cookie)
      .expect(200);
    expect(detail.body.connection).toBe('retired');
    expect(detail.body.request.state).toBe('pending');
    expect(requestReads).toEqual([]);
    const refused = await post(
      server,
      upstream,
      owner,
      `/live/invoices/${drafted}/issue`,
      { revision: 1 },
    ).expect(409);
    expect(refused.body.message).toContain('earlier member connection');
    await post(
      server,
      upstream,
      owner,
      `/live/invoices/${issued}/cancel`,
    ).expect(409);
    expect(upstream.observed.requestKeys).toHaveLength(1);
    expect(requestReads).toEqual([]);
    // Both records are retained, not deleted or re-pointed, and new work uses the current connection.
    expect(
      await pool.query('SELECT 1 FROM sandbox_invoices WHERE id=ANY($1)', [
        [issued, drafted],
      ]),
    ).toMatchObject({ rowCount: 2 });
    const fresh = await create(server, upstream, owner, payer);
    const after = await request(server)
      .get('/api/live/invoices')
      .set('Cookie', owner.cookie)
      .expect(200);
    expect(
      after.body.invoices.find((i: { id: string }) => i.id === fresh)
        .connection,
    ).toBe('current');
    expect(after.body.invoices).toHaveLength(3);
  });
});
