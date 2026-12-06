import { describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { ArgumentsHost } from '@nestjs/common';
import { XKOVAApiError } from '@xkova/sdk';
import {
  XKOVAMemberBffClient,
  XKOVAMemberSessionEndedError,
  type StoredXKOVAMemberSession,
} from '@xkova/sdk/member-bff';
import { RecordCipher } from '../../apps/api/src/persistence/cipher.js';
import { HelperStore } from '../../apps/api/src/persistence/helper-store.js';
import { withValidatedExpiry } from '../../apps/api/src/sandbox/member-auth.js';
import {
  MemberSessionEndedError,
  SESSION_ENDED_MESSAGE,
  SandboxErrors,
  isUpstreamSessionFailure,
  rethrowDefiniteRefusal,
} from '../../apps/api/src/sandbox/errors.js';

/**
 * In-memory stand-in for the `helper_records` table: just enough SQL for HelperStore's
 * put/get/replace/delete and its advisory-lock bracket. Envelopes round-trip through JSON like jsonb.
 */
function memoryPool() {
  const rows = new Map<string, { envelope: unknown; expiresAt: Date }>();
  const key = (params: unknown[]) => `${params[0]}\0${params[1]}`;
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith('INSERT')) {
      if (rows.has(key(params))) throw new Error('duplicate key');
      rows.set(key(params), {
        envelope: JSON.parse(JSON.stringify(params[2])),
        expiresAt: params[3] as Date,
      });
      return { rowCount: 1, rows: [] };
    }
    if (sql.startsWith('SELECT envelope')) {
      const row = rows.get(key(params));
      const live =
        row &&
        (!sql.includes('expires_at > now()') || row.expiresAt > new Date());
      return live
        ? { rowCount: 1, rows: [{ envelope: row.envelope }] }
        : { rowCount: 0, rows: [] };
    }
    if (sql.startsWith('UPDATE')) {
      if (!rows.has(key(params))) return { rowCount: 0, rows: [] };
      rows.set(key(params), {
        envelope: JSON.parse(JSON.stringify(params[2])),
        expiresAt: params[3] as Date,
      });
      return { rowCount: 1, rows: [] };
    }
    if (sql.startsWith('DELETE')) {
      rows.delete(key(params));
      return { rowCount: 1, rows: [] };
    }
    return { rowCount: 0, rows: [] };
  };
  const pool = {
    query,
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as Pool;
  return { pool, rows };
}

type Session = StoredXKOVAMemberSession<{ provider: string }>;
const cipher = new RecordCipher(
  'current',
  new Map([['current', randomBytes(32)]]),
);

describe('SDK refresh ceiling persistence in the encrypted session store (synthetic; not live evidence)', () => {
  it('persists refreshCeilingExpiresAt written by the SDK and stops further refreshes across store instances', async () => {
    const { pool, rows } = memoryPool();
    const namespace = 'invoicing:sandbox:sessions';
    const store = new HelperStore<Session>(pool, namespace, cipher);
    const sessionId = randomUUID();
    const reference = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + 30_000;
    let refreshes = 0;
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/member-auth/refresh')) {
        refreshes++;
        // The provider ID token bounds this session: refresh rotates but cannot move the expiry.
        return Response.json({
          session_id: sessionId,
          refresh_token: `fixture-refresh-${sessionId}-${refreshes}`,
          expires_in: Math.floor((expiresAt - Date.now()) / 1000),
          member: {
            account_holder_id: 'ah_A1b2C3d4E5f6G7h8J9k0L1',
            provider_subject: 'synthetic-subject',
          },
        });
      }
      return Response.json({ code: 'not_found' }, { status: 404 });
    };
    const client = new XKOVAMemberBffClient({
      baseUrl: 'https://sandbox-api.xkova.com',
      apiKey: 'xkv_test_synthetic-only',
      publishableKey: `xkova_pk_sandbox_${'1'.repeat(24)}`,
      fetchImpl,
    });
    await store.put(reference, {
      sessionId,
      refreshToken: `fixture-refresh-${sessionId}`,
      accountHolderId: 'ah_A1b2C3d4E5f6G7h8J9k0L1',
      providerSubject: 'synthetic-subject',
      expiresAt,
      applicationExpiresAt: Date.now() + 3_600_000,
      applicationData: { provider: 'auth0' },
    });

    const first = await client.resolveSession({
      reference,
      sessionStore: store,
      validateWithXkova: false,
    });
    expect(refreshes).toBe(1);
    expect(first?.refreshCeilingExpiresAt).toBeDefined();

    // A fresh store instance (another replica) reads the persisted ceiling from the encrypted record.
    const replica = new HelperStore<Session>(pool, namespace, cipher);
    const stored = await replica.get(reference);
    expect(stored?.refreshCeilingExpiresAt).toBe(
      first!.refreshCeilingExpiresAt,
    );
    expect(stored?.pendingRefreshAttemptId).toBeUndefined();
    // Encrypted at rest: no plaintext field name or refresh credential in the stored envelope.
    const raw = JSON.stringify([...rows.values()]);
    expect(raw).not.toContain('refreshCeilingExpiresAt');
    expect(raw).not.toContain('fixture-refresh-');

    await client.resolveSession({
      reference,
      sessionStore: replica,
      validateWithXkova: false,
    });
    expect(refreshes).toBe(1);
  });

  it('keeps the ceiling aligned with an authoritative expiry that does not extend the session', () => {
    const base = { expiresAt: 100_000, refreshCeilingExpiresAt: 100_000 };
    expect(withValidatedExpiry(base, 100_400)).toEqual({
      expiresAt: 100_400,
      refreshCeilingExpiresAt: 100_400,
    });
    // A real extension leaves the old ceiling behind, so the SDK may refresh again later.
    expect(withValidatedExpiry(base, 160_000)).toEqual({
      expiresAt: 160_000,
      refreshCeilingExpiresAt: 100_000,
    });
    // No ceiling: the starter never creates one.
    expect(withValidatedExpiry({ expiresAt: 1 }, 2)).toEqual({ expiresAt: 2 });
  });
});

function runFilter(error: unknown, endSession: () => Promise<string>) {
  const result: {
    status?: number;
    body?: Record<string, unknown>;
    headers: Record<string, string>;
  } = { headers: {} };
  const response = {
    getHeader: (name: string) => result.headers[name],
    setHeader: (name: string, value: string) => {
      result.headers[name] = value;
    },
    status(code: number) {
      result.status = code;
      return this;
    },
    json(body: Record<string, unknown>) {
      result.body = body;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({
        method: 'GET',
        baseUrl: '',
        path: '/api/live/profile',
        route: { path: '/api/live/profile' },
        headers: { cookie: 'opaque' },
      }),
    }),
  } as unknown as ArgumentsHost;
  return new SandboxErrors(() => undefined, endSession)
    .catch(error, host)
    .then(() => result);
}
const apiError = (status: number, code: string) =>
  new XKOVAApiError({ code, message: 'private', status, correlationId: 'c' });

describe('terminal member-session classification (synthetic; not live evidence)', () => {
  it('uses the published SDK classifier: ended sessions and terminal codes only', () => {
    expect(
      isUpstreamSessionFailure(new XKOVAMemberSessionEndedError('ended')),
    ).toBe(true);
    expect(isUpstreamSessionFailure(new MemberSessionEndedError())).toBe(true);
    for (const code of [
      'member_auth_session_revoked',
      'member_auth_refresh_replay_detected',
      'member_auth_account_holder_inactive',
      'member_auth_token_invalid',
      'member_auth_token_expired',
    ])
      expect(isUpstreamSessionFailure(apiError(401, code))).toBe(true);
    // Not session ends: a step-up requirement, an upstream fault and a transport error.
    expect(
      isUpstreamSessionFailure(apiError(401, 'member_auth_mfa_required')),
    ).toBe(false);
    expect(
      isUpstreamSessionFailure(apiError(502, 'member_auth_upstream_error')),
    ).toBe(false);
    expect(isUpstreamSessionFailure(new Error('network'))).toBe(false);
  });
  it('answers an SDK-ended session with 401 SESSION_ENDED and the cleared cookie', async () => {
    let ended = 0;
    const result = await runFilter(
      new XKOVAMemberSessionEndedError('ended'),
      async () => {
        ended++;
        return 'cleared=1';
      },
    );
    expect(result.status).toBe(401);
    expect(result.body).toMatchObject({
      code: 'SESSION_ENDED',
      message: SESSION_ENDED_MESSAGE,
    });
    expect(result.headers['Set-Cookie']).toBe('cleared=1');
    expect(ended).toBe(1);
  });
  it('lets a mutation rethrow only definite refusals, never ambiguous failures', () => {
    expect(() =>
      rethrowDefiniteRefusal(apiError(401, 'member_auth_session_revoked')),
    ).toThrow();
    expect(() =>
      rethrowDefiniteRefusal(
        new XKOVAApiError({
          status: 503,
          code: 'wallet_monitoring_not_ready',
          message: 'Fixture wallet',
          correlationId: 'corr-1',
          details: {
            subject: 'fixture-wallet',
            monitoring_status: 'catching_up',
            retry_after_seconds: 5,
          },
        }),
      ),
    ).toThrow();
    expect(() =>
      rethrowDefiniteRefusal(apiError(503, 'service_unavailable')),
    ).not.toThrow();
    expect(() => rethrowDefiniteRefusal(new Error('timeout'))).not.toThrow();
  });
});
