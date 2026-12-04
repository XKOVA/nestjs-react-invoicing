import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import {
  randomBytes,
  randomUUID,
  createHash,
  generateKeyPairSync,
  sign,
} from 'node:crypto';
import { XKOVAMemberBffClient } from '@xkova/sdk/member-bff';
import { createHelperStores } from '../../apps/api/src/persistence/helper-store.js';
import { RecordCipher } from '../../apps/api/src/persistence/cipher.js';

if (!process.env.DATABASE_URL) throw new Error('Use npm run test:db');
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 8,
});
const cipher = new RecordCipher(
  'test-sdk',
  new Map([['test-sdk', randomBytes(32)]]),
);
afterAll(() => pool.end());

describe('T02/T03/T04 published SDK + durable stores with controlled upstreams only', () => {
  it('stages the provider proof across response loss, recovers one session, rejects changed callbacks and serializes refresh/logout', async () => {
    await pool.query(await readFile('migrations/001-foundation.sql', 'utf8'));
    const storesA = createHelperStores(pool, cipher),
      storesB = createHelperStores(pool, cipher);
    const sessionId = randomUUID(),
      holderId = randomUUID();
    let rejectExchange = true,
      exchanges = 0,
      refreshes = 0,
      providerCalls = 0,
      logouts = 0;
    const attempts: string[] = [];
    const material = () => ({
      session_id: sessionId,
      refresh_token: 'synthetic-refresh-token-at-least-twenty-characters',
      expires_in: 3600,
      member: {
        account_holder_id: holderId,
        provider_subject: 'oidc:https://provider.example/:synthetic-sub',
      },
    });
    const bff = new XKOVAMemberBffClient({
      baseUrl: 'https://xkova.example/v1',
      apiKey: 'xkv_test_fixture_only',
      publishableKey: `xkova_pk_sandbox_${'fixture'.repeat(4)}`,
      fetchImpl: async (url, options) => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith('/proof/challenges'))
          return Response.json({
            nonce: 'fixture-nonce-for-durable-test',
            expires_at: new Date(Date.now() + 300_000).toISOString(),
          });
        if (path.endsWith('/proof/exchange')) {
          exchanges++;
          attempts.push(JSON.parse(String(options?.body)).attempt_id);
          if (rejectExchange) throw new TypeError('Controlled lost response');
          return Response.json(material());
        }
        if (path.endsWith('/refresh')) {
          refreshes++;
          return Response.json(material());
        }
        if (path.endsWith('/sign-out')) {
          logouts++;
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected controlled request ${path}`);
      },
    });
    const callback = 'https://localhost:3444/api/auth/callback';
    const start = await bff.beginAuthorization({
      proofKind: 'oidc',
      browserOrigin: 'https://localhost:3444',
      redirectUri: callback,
      transactionStore: storesA.transactionStore,
    });
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const jwtInput = `${encode({ alg: 'RS256' })}.${encode({ nonce: start.nonce, sub: 'synthetic-sub' })}`;
    const proofToken = `${jwtInput}.${sign('RSA-SHA256', Buffer.from(jwtInput), keys.privateKey).toString('base64url')}`;
    // The OIDC adapter's JOSE validation is independently covered by signed-token tests.
    const complete = (state: string, callbackUrl: string, stores = storesA) =>
      bff.completeAuthorizationCallback({
        callbackUrl,
        expectedState: state,
        transactionStore: stores.transactionStore,
        sessionStore: stores.sessionStore,
        applicationData: { fixture: true },
        exchangeProviderCode: async (input) => {
          providerCalls++;
          expect(
            createHash('sha256').update(input.codeVerifier).digest('base64url'),
          ).toBe(start.codeChallenge);
          return { proofToken };
        },
      });
    const callbackUrl = `${callback}?state=${start.state}&code=synthetic-code`;
    await expect(complete('wrong'.repeat(10), callbackUrl)).rejects.toThrow(
      'state',
    );
    await expect(
      complete(
        start.state,
        callbackUrl.replace('localhost:3444', 'wrong.example'),
      ),
    ).rejects.toThrow('redirect URI');
    await expect(complete(start.state, callbackUrl)).rejects.toThrow(
      'Controlled lost response',
    );
    expect(providerCalls).toBe(1);
    rejectExchange = false;
    const recovered = await complete(start.state, callbackUrl, storesB);
    expect(recovered.session.accountHolderId).toBe(holderId);
    expect(providerCalls).toBe(1);
    expect(exchanges).toBeGreaterThan(1);
    expect(new Set(attempts).size).toBe(1);
    expect((await complete(start.state, callbackUrl)).reference).toBe(
      recovered.reference,
    );
    await expect(
      complete(
        start.state,
        callbackUrl.replace('synthetic-code', 'changed-code'),
      ),
    ).rejects.toThrow('code changed');
    await storesA.sessionStore.runExclusive(recovered.reference, async () => {
      await storesA.sessionStore.replace(recovered.reference, {
        ...recovered.session,
        expiresAt: Date.now() - 1000,
      });
    });
    await Promise.all([
      bff.resolveSession({
        reference: recovered.reference,
        sessionStore: storesA.sessionStore,
        validateWithXkova: false,
      }),
      bff.resolveSession({
        reference: recovered.reference,
        sessionStore: storesB.sessionStore,
        validateWithXkova: false,
      }),
    ]);
    expect(refreshes).toBe(1);
    await Promise.all([
      bff.logoutSession({
        reference: recovered.reference,
        sessionStore: storesA.sessionStore,
      }),
      bff.resolveSession({
        reference: recovered.reference,
        sessionStore: storesB.sessionStore,
        validateWithXkova: false,
      }),
    ]);
    expect(logouts).toBe(1);
    expect(await storesB.sessionStore.get(recovered.reference)).toBeNull();
  });
});
