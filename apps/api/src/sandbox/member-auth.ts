import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { XKOVAClient, XKOVAApiError } from '@xkova/sdk';
import {
  XKOVAMemberBffClient,
  XKOVAMemberAuthorizationTerminalError,
  createXKOVAMemberCsrfToken,
  readXKOVAMemberCookie,
  serializeClearedXKOVAMemberCookie,
  serializeXKOVAMemberFlowCookie,
  serializeXKOVAMemberSessionCookie,
  verifyXKOVAMemberCsrfToken,
  type XKOVAMemberAuthorizationTransaction,
  type XKOVAMemberSessionStore,
  xkovaMemberFlowCookieName,
  readXKOVAMemberCallbackFlow,
  isXKOVAMemberSessionTerminalError,
} from '@xkova/sdk/member-bff';
import type { Request } from 'express';
import type { Pool } from 'pg';
import { createOidcAdapter } from '../auth/oidc.js';
import { HelperStore } from '../persistence/helper-store.js';
import { RecordCipher } from '../persistence/cipher.js';
import { createHelperStores } from '../persistence/helper-store.js';
import type { SandboxProvider, SandboxSettings } from './config.js';
import type { MemberProviderId } from '@starter/contracts';
import { MemberSessionEndedError } from './errors.js';

type ApplicationData = {
  provider: MemberProviderId;
  subjectHash?: string;
};
type CallbackRecord = {
  callbackUrl?: string;
  nonce: string;
  transactionKey: string;
  expiresAt: number;
  providerExchangeStarted?: boolean;
  /** Encrypted short-lived proof-to-enrollment checkpoint; no proof or raw subject is projected to the browser. */
  enrollment?: {
    accountHolderId: string;
    applicationId: string;
    applicationConfigVersion: number;
    providerNamespace: string;
    subjectHash: string;
    assurance: {
      authTime: number | null;
      acr: string | null;
      amr: string[] | null;
      nonceBound: true;
    };
  };
  /** Bounded nonsecret failure metadata only; never retain raw error messages, provider responses or stacks. */
  lastFailure?: {
    stage: string;
    code: string;
    status?: number;
    correlationId?: string;
    claim?: string;
  };
};
type ActionRecord = {
  provider: MemberProviderId;
  sessionReference: string;
  paymentId: string;
  transactionKey: string;
  callbackUrl?: string;
  exchangeStarted?: boolean;
  requirements?: {
    subjectHash: string;
    maxAuthAgeSeconds: number;
    requiredAcrValues: readonly string[];
    requiredAmrValues: readonly string[];
  };
  expiresAt: number;
};
type OperationRecord = { key: string; expiresAt: number };
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
/**
 * How long one successful XKOVA session validation is reused for the same stored session. A page load makes
 * about eight authenticated reads in one burst; they share one validation instead of queueing on a lock.
 * Logout, refresh and terminal rejection invalidate it at once, and the encrypted store record is still read
 * on every request, so a locally ended session is refused immediately. Revocation made elsewhere is observed
 * within this window, and every member resource call is independently authorized by XKOVA.
 */
export const SESSION_VALIDATION_TTL_MS = 3000;
/**
 * Upstream XKOVA deadline for every SDK client in this BFF. Accepted mutations have taken over
 * 11 seconds; this stays above that and below the browser's 60 second mutation budget, so the BFF
 * answers (or reports an unresolved outcome) before the browser gives up.
 */
export const UPSTREAM_TIMEOUT_MS = 55_000;
const SESSION_VALIDATION_CACHE_LIMIT = 10_000;
/**
 * Session lifetime model. A member session created from a customer OIDC sign-in can never outlive the
 * provider ID token that proved it (its lifetime is set by the provider; maintainer test tenants issued
 * about 15 minutes with Cognito and about 60 minutes with Auth0). Refresh rotates the refresh credential
 * and returns 200, but it cannot move that bound. The SDK then persists `refreshCeilingExpiresAt` on the
 * stored record and stops refreshing; without that the SDK's "refresh when within 60 seconds of expiry"
 * would otherwise refresh on every request in the final minute. The member signs in again after that.
 *
 * - The browser is told, and the cookie is capped at, the earlier of the XKOVA expiry and this
 *   application's own session expiry (`APPLICATION_SESSION_SECONDS`).
 * - At most one refresh attempt per session per `REFRESH_ATTEMPT_WINDOW_MS` (this process); none at all
 *   once a refresh has shown that the expiry does not move.
 * - A session whose known XKOVA expiry is within `SESSION_END_MARGIN_MS` is ended locally, without an
 *   upstream call, and the member gets 401 SESSION_ENDED.
 */
export const APPLICATION_SESSION_SECONDS = 3600;
export const REFRESH_ATTEMPT_WINDOW_MS = 30_000;
export const SESSION_END_MARGIN_MS = 1000;
/** The SDK's default refresh skew: a request refreshes when the session ends within this many seconds. */
const DEFAULT_REFRESH_SKEW_SECONDS = 60;
/**
 * The explicit Refresh Session action rotates now. The SDK has no force option, so a skew longer than any
 * session forces rotation. It is still bound by the per-session attempt window above, and it is skipped
 * once a refresh showed the expiry cannot move.
 */
const FORCED_ROTATION_SKEW_SECONDS = 86400;
/** A rotation that moves the expiry by less than this did not extend the session (seconds rounding). */
const NOT_EXTENDED_TOLERANCE_MS = 2000;
/**
 * The SDK records `refreshCeilingExpiresAt` when a refresh did not move the expiry later. A refresh that
 * moves it by less than this is not an extension (the API reports whole seconds, floored).
 */
const REFRESH_EXPIRY_RESOLUTION_MS = 1000;
/**
 * Applies an authoritative XKOVA expiry from exact-session validation to a stored record, keeping the
 * SDK's persisted refresh ceiling consistent with it: a ceiling that marked the stored expiry as the cap
 * follows that expiry when validation moves it without extending it. Otherwise the ceiling is kept as is.
 * The ceiling is written only by the SDK after a refresh; this starter never creates one.
 */
export function withValidatedExpiry<
  T extends { expiresAt: number; refreshCeilingExpiresAt?: number },
>(record: T, validatedExpiresAt: number): T {
  const ceiling = record.refreshCeilingExpiresAt;
  const follows =
    ceiling !== undefined &&
    ceiling === record.expiresAt &&
    validatedExpiresAt < record.expiresAt + REFRESH_EXPIRY_RESOLUTION_MS;
  return {
    ...record,
    expiresAt: validatedExpiresAt,
    ...(follows ? { refreshCeilingExpiresAt: validatedExpiresAt } : {}),
  };
}
/** When this member must sign in again: the earlier of the XKOVA session and application session expiries. */
export function sessionEndsAt(session: {
  expiresAt: number;
  applicationExpiresAt: number;
}) {
  return Math.min(session.expiresAt, session.applicationExpiresAt);
}
type ValidatedSession = {
  sessionId: string;
  /** Stored expiry the validation started from, and the XKOVA expiry it confirmed. */
  observedFrom: number;
  expiresAt: number;
  validUntil: number;
};

/** Genuine sandbox member sessions only. A resolved member never becomes institution staff or a wallet signature. */
export class SandboxMemberAuth {
  private readonly stores;
  private readonly callbacks;
  private readonly operations;
  private readonly actions;
  private readonly providers = new Map<
    string,
    {
      settings: SandboxProvider;
      auth: XKOVAMemberBffClient;
      adapter: Awaited<ReturnType<typeof createOidcAdapter>>;
      transactions: HelperStore<
        XKOVAMemberAuthorizationTransaction<ApplicationData>
      >;
    }
  >();
  private readonly cookieName: string;
  private readonly validated = new Map<string, ValidatedSession>();
  private readonly validating = new Map<
    string,
    {
      sessionId: string;
      expiresAt: number;
      generation: number;
      result: Promise<number | null>;
    }
  >();
  private readonly generations = new Map<string, number>();
  private generation = 0;
  /** Last refresh attempt per session reference, and whether a refresh showed the expiry cannot move. */
  private readonly refreshAttempts = new Map<
    string,
    { at: number; notExtendable: boolean }
  >();
  constructor(
    private readonly config: SandboxSettings,
    private readonly pool: Pool,
    private readonly fetchImpl?: typeof fetch,
  ) {
    const cipher = new RecordCipher(
      'current',
      new Map([['current', config.encryptionKey]]),
    );
    this.stores = createHelperStores<ApplicationData>(
      pool,
      cipher,
      `${config.starter}:sandbox`,
    );
    this.callbacks = new HelperStore<CallbackRecord>(
      pool,
      `${config.starter}:callback-recovery`,
      cipher,
    );
    this.operations = new HelperStore<OperationRecord>(
      pool,
      `${config.starter}:member-operations`,
      cipher,
    );
    this.actions = new HelperStore<ActionRecord>(
      pool,
      `${config.starter}:action-recovery`,
      cipher,
    );
    this.cookieName = `__Host-${config.starter}-sandbox`;
  }

  /** Verifies exact public application registration before accepting browser logins. This performs no trust mutation. */
  async initialize() {
    for (const settings of this.config.providers) {
      const client = XKOVAClient.forTenant({
        baseUrl: this.config.apiUrl,
        apiKey: settings.apiKey,
        timeoutMs: 15000,
        fetchImpl: this.fetchImpl,
      });
      const [tenant, workspace] = await Promise.all([
        client.tenant.retrieve(),
        client.workspaces.retrieve(this.config.workspaceId),
      ]);
      if (
        tenant.id !== this.config.tenantId ||
        workspace.id !== this.config.workspaceId ||
        workspace.tenant_id !== this.config.tenantId ||
        workspace.type !== 'sandbox' ||
        workspace.status !== 'active'
      )
        throw new Error('Sandbox tenant/workspace binding rejected');
      const result = await client.tenant.listMemberAuthApplications({
        limit: 100,
      });
      const registration = result.data.find(
        (app) => app.id === settings.applicationId,
      );
      if (
        !registration ||
        registration.status !== 'active' ||
        registration.api_key_id !== settings.apiKeyId ||
        (!!registration.api_key_prefix &&
          !settings.apiKey.startsWith(registration.api_key_prefix)) ||
        registration.workspace_id !== this.config.workspaceId ||
        registration.provider_kind !== 'oidc' ||
        registration.publishable_key !== settings.publishableKey ||
        registration.issuer !== settings.issuer ||
        registration.provider_namespace !== settings.providerNamespace ||
        registration.audience !== settings.clientId ||
        registration.jwks_uri !== settings.jwksUri ||
        registration.config_version !== settings.applicationConfigVersion ||
        registration.proof_binding_mode !== 'authorization_nonce' ||
        registration.allowed_jwt_algorithms.length !== 1 ||
        registration.allowed_jwt_algorithms[0] !== 'RS256'
      )
        throw new Error(
          'Sandbox provider registration differs from the reviewed configuration',
        );
      const [origins, redirects] = await Promise.all([
        client.tenant.listAllowedOrigins({
          application_id: settings.applicationId,
        }),
        client.tenant.listRedirectUrls({
          application_id: settings.applicationId,
        }),
      ]);
      const callback = this.callbackUri(settings.id);
      const actionCallback = this.actionCallbackUri(settings.id);
      if (
        !origins.data.some((entry) => entry.origin === this.config.origin) ||
        !redirects.data.some(
          (entry) =>
            entry.url === callback && entry.purpose === 'authorization_result',
        ) ||
        !redirects.data.some(
          (entry) =>
            entry.url === actionCallback &&
            entry.purpose === 'authorization_result',
        )
      )
        throw new Error(
          'Register the exact sandbox origin and callback before startup',
        );
      const adapter = await createOidcAdapter(
        {
          issuer: settings.issuer,
          clientId: settings.clientId,
          clientSecret: settings.clientSecret,
          jwksUri: settings.jwksUri,
          callback,
          maxAuthAgeSeconds: 300,
        },
        this.fetchImpl
          ? (url, options) =>
              this.fetchImpl!(url, {
                ...options,
                body:
                  options.body instanceof Uint8Array
                    ? new Uint8Array(options.body).buffer
                    : options.body,
              })
          : undefined,
      );
      const auth = new XKOVAMemberBffClient({
        baseUrl: this.config.apiUrl,
        apiKey: settings.apiKey,
        publishableKey: settings.publishableKey,
        timeoutMs: UPSTREAM_TIMEOUT_MS,
        fetchImpl: this.fetchImpl,
      });
      const cipher = new RecordCipher(
        'current',
        new Map([['current', this.config.encryptionKey]]),
      );
      this.providers.set(settings.id, {
        settings,
        adapter,
        auth,
        transactions: new HelperStore(
          this.pool,
          `${this.config.starter}:${settings.id}:authorization`,
          cipher,
        ),
      });
    }
  }

  /** Creates durable state/nonce/PKCE through the released helper, then redirects to the pinned provider. */
  async begin(provider: string, cookie?: string) {
    let current;
    try {
      current = await this.resolve(cookie);
    } catch (error) {
      // An ended session is exactly why the member is signing in again.
      if (!(error instanceof MemberSessionEndedError)) throw error;
    }
    if (current)
      throw new BadRequestException(
        'Sign out before starting another identity flow',
      );
    const binding = this.provider(provider);
    let transactionKey: string | undefined;
    const transactions = binding.transactions;
    const start = await binding.auth.beginAuthorization<ApplicationData>({
      proofKind: 'oidc',
      browserOrigin: this.config.origin,
      redirectUri: this.callbackUri(provider),
      transactionStore: {
        // Observe the actual opaque key supplied through the public store interface; never reproduce an SDK-private hash.
        put: async (key, value) => {
          await transactions.put(key, value);
          transactionKey = key;
        },
        get: transactions.get.bind(transactions),
        replace: transactions.replace.bind(transactions),
        delete: transactions.delete.bind(transactions),
        runExclusive: transactions.runExclusive.bind(transactions),
      },
    });
    if (!transactionKey)
      throw new ServiceUnavailableException(
        'The login transaction was not durably saved',
      );
    await this.callbacks.put(`${provider}:${hash(start.state)}`, {
      nonce: start.nonce,
      transactionKey,
      expiresAt: Date.parse(start.expiresAt),
    });
    const url = await binding.adapter.authorizationUrl({
      state: start.state,
      nonce: start.nonce,
      codeChallenge: start.codeChallenge,
    });
    return {
      url: url.href,
      cookie: serializeXKOVAMemberFlowCookie({
        cookieName: this.flowCookie(provider),
        reference: start.state,
        maxAgeSeconds: 600,
      }),
    };
  }

  /** Completes or recovers the exact callback. Enrollment occurs only after durable provider-proof staging. */
  async complete(provider: string, callbackUrl: string, cookie?: string) {
    const binding = this.provider(provider);
    const state = readXKOVAMemberCookie(
      cookie ?? null,
      this.flowCookie(provider),
    );
    const url = new URL(callbackUrl);
    const providerRejected =
      url.searchParams.getAll('error').length === 1 &&
      !!url.searchParams.get('error') &&
      !url.searchParams.has('code');
    if (
      !state ||
      callbackUrl.length > 4096 ||
      url.origin + url.pathname !== this.callbackUri(provider) ||
      url.searchParams.getAll('state').length !== 1 ||
      url.searchParams.get('state') !== state ||
      (!providerRejected &&
        (url.searchParams.has('error') ||
          url.searchParams.getAll('code').length !== 1 ||
          !url.searchParams.get('code')))
    )
      throw new BadRequestException('Authorization callback binding rejected');
    const key = `${provider}:${hash(state)}`;
    const flow = await this.callbacks.runExclusive(key, async () => {
      const existing = await this.callbacks.get(key);
      if (!existing)
        throw new BadRequestException(
          'The login flow is unavailable or expired',
        );
      if (existing.callbackUrl && existing.callbackUrl !== callbackUrl)
        throw new BadRequestException('Authorization callback changed');
      if (!existing.callbackUrl)
        await this.callbacks.replace(key, { ...existing, callbackUrl });
      return existing;
    });
    let stage = 'callback_completion';
    try {
      const established = await binding.auth.completeAuthorizationCallback({
        callbackUrl,
        expectedState: state,
        transactionStore: binding.transactions,
        sessionStore: this.stores.sessionStore,
        applicationData: { provider: binding.settings.id },
        applicationSessionSeconds: APPLICATION_SESSION_SECONDS,
        exchangeProviderCode: async (input) => {
          stage = 'provider_code_exchange';
          // A token endpoint may consume a code even when its response is lost. Never redeem it again without a staged proof.
          await this.callbacks.runExclusive(key, async () => {
            const latest = await this.callbacks.get(key);
            if (!latest || latest.providerExchangeStarted)
              throw new ServiceUnavailableException(
                'Start a fresh sign-in; the previous provider exchange outcome is unknown',
              );
            await this.callbacks.replace(key, {
              ...latest,
              providerExchangeStarted: true,
            });
          });
          return binding.adapter.exchange(input, {
            callbackUrl,
            expectedState: state,
          });
        },
        ensureMemberEnrollment: async ({ proofToken, idempotencyKey }) => {
          stage = 'staged_proof_validation';
          const pending = await binding.transactions.get(flow.transactionKey);
          if (
            !pending ||
            pending.status !== 'pending' ||
            pending.completionMode !== 'provider_proof' ||
            !pending.stagedProviderExchange ||
            pending.nonce !== flow.nonce
          )
            throw new UnauthorizedException(
              'The verified proof checkpoint is unavailable',
            );
          const verified = await binding.adapter.verifyProof(
            proofToken,
            flow.nonce,
          );
          stage = 'external_member_enrollment';
          const enrollment = await binding.auth.enrollExternalMember({
            externalSub: verified.subject,
            applicationConfigVersion: binding.settings.applicationConfigVersion,
            idempotencyKey,
          });
          if (
            enrollment.applicationId !== binding.settings.applicationId ||
            enrollment.applicationConfigVersion !==
              binding.settings.applicationConfigVersion ||
            enrollment.publishableKey !== binding.settings.publishableKey ||
            enrollment.providerNamespace !==
              binding.settings.providerNamespace ||
            !enrollment.accountHolderId
          )
            throw new UnauthorizedException(
              'Member enrollment binding rejected',
            );
          await this.callbacks.runExclusive(key, async () => {
            const latest = await this.callbacks.get(key);
            if (!latest)
              throw new UnauthorizedException('Enrollment flow expired');
            const checkpoint = {
              accountHolderId: enrollment.accountHolderId,
              applicationId: enrollment.applicationId,
              applicationConfigVersion: enrollment.applicationConfigVersion,
              providerNamespace: enrollment.providerNamespace,
              subjectHash: hash(verified.subject),
              assurance: verified.assurance,
            };
            if (
              latest.enrollment &&
              JSON.stringify(latest.enrollment) !== JSON.stringify(checkpoint)
            )
              throw new UnauthorizedException(
                'Member enrollment binding changed',
              );
            await this.callbacks.replace(key, {
              ...latest,
              enrollment: checkpoint,
            });
          });
          stage = 'member_session_exchange';
          return enrollment;
        },
      });
      const completedBinding = (await this.callbacks.get(key))?.enrollment;
      if (
        !completedBinding ||
        completedBinding.accountHolderId !==
          established.session.accountHolderId ||
        completedBinding.applicationId !== binding.settings.applicationId ||
        completedBinding.applicationConfigVersion !==
          binding.settings.applicationConfigVersion ||
        completedBinding.providerNamespace !==
          binding.settings.providerNamespace
      )
        throw new UnauthorizedException(
          'Established member differs from verified enrollment',
        );
      await this.stores.sessionStore.runExclusive(
        established.reference,
        async () => {
          const current = await this.stores.sessionStore.get(
            established.reference,
          );
          if (!current)
            throw new UnauthorizedException('Member session expired');
          await this.stores.sessionStore.replace(established.reference, {
            ...current,
            applicationData: {
              ...current.applicationData,
              subjectHash: completedBinding.subjectHash,
            },
          });
        },
      );
      return {
        complete: true as const,
        clearedFlow: this.clearFlow(provider),
        cookie: serializeXKOVAMemberSessionCookie({
          cookieName: this.cookieName,
          reference: established.reference,
          // Capped at the real XKOVA expiry: for a customer-OIDC session that is the provider ID token's
          // expiry, which refresh cannot move. The member signs in again after it.
          maxAgeSeconds: Math.max(
            1,
            Math.floor(
              (sessionEndsAt(established.session) - Date.now()) / 1000,
            ),
          ),
        }),
      };
    } catch (error) {
      const candidate = error as {
        code?: unknown;
        cause?: { claim?: unknown };
      };
      const failure: NonNullable<CallbackRecord['lastFailure']> = {
        stage,
        code:
          typeof candidate?.code === 'string' &&
          /^[A-Za-z][A-Za-z0-9_]{1,79}$/.test(candidate.code)
            ? candidate.code
            : 'callback_completion_failed',
        ...(error instanceof XKOVAApiError
          ? {
              status: error.status,
              ...(/^[0-9a-f-]{36}$/i.test(error.correlationId)
                ? { correlationId: error.correlationId }
                : {}),
            }
          : {}),
        ...(typeof candidate?.cause?.claim === 'string' &&
        [
          'auth_time',
          'nonce',
          'iss',
          'aud',
          'sub',
          'exp',
          'iat',
          'azp',
        ].includes(candidate.cause.claim)
          ? { claim: candidate.cause.claim }
          : {}),
      };
      try {
        await this.callbacks.runExclusive(key, async () => {
          const latest = await this.callbacks.get(key);
          if (latest)
            await this.callbacks.replace(key, {
              ...latest,
              lastFailure: failure,
            });
        });
      } catch {
        /* A failed diagnostic checkpoint must not replace the original callback outcome. */
      }
      process.stderr.write(
        `${JSON.stringify({ event: 'member_callback_failed', provider: binding.settings.id, ...failure })}\n`,
      );
      // A provider code is one-use. Recovery is allowed only with a durably staged proof or completed checkpoint.
      let checkpoint;
      let checkpointUnavailable = false;
      try {
        checkpoint = await binding.transactions.get(flow.transactionKey);
      } catch {
        checkpointUnavailable = true;
      }
      const terminal = error instanceof XKOVAMemberAuthorizationTerminalError;
      const recoverable =
        !terminal &&
        (checkpointUnavailable ||
          (!!checkpoint &&
            (checkpoint.status === 'completed' ||
              (checkpoint.status === 'pending' &&
                checkpoint.completionMode === 'provider_proof' &&
                !!checkpoint.stagedProviderExchange))));
      return {
        complete: false as const,
        recoverable,
        // Infrastructure or validation exceptions do not prove the transaction terminal. Preserve browser binding.
        cookie: terminal
          ? serializeClearedXKOVAMemberCookie(this.flowCookie(provider))
          : undefined,
      };
    }
  }

  /** Retry never redeems an unstaged provider code. Browser state and exact saved callback remain required. */
  async retry(provider: string, cookie?: string) {
    const state = readXKOVAMemberCookie(
      cookie ?? null,
      this.flowCookie(provider),
    );
    const binding = this.provider(provider);
    const saved = state
      ? await this.callbacks.get(`${provider}:${hash(state)}`)
      : null;
    const transaction = saved
      ? await binding.transactions.get(saved.transactionKey)
      : null;
    if (
      !state ||
      !transaction ||
      (transaction.status !== 'completed' &&
        !(
          transaction.status === 'pending' &&
          transaction.completionMode === 'provider_proof' &&
          transaction.stagedProviderExchange
        ))
    )
      throw new BadRequestException(
        'Start a fresh sign-in; the provider proof was not durably staged',
      );
    if (!saved?.callbackUrl)
      throw new BadRequestException('The callback recovery window has expired');
    return this.complete(provider, saved.callbackUrl, cookie);
  }

  /** Safe public application state; provider proofs, refresh material and raw identity claims remain server-side. */
  async projection(cookie?: string) {
    const resolved = await this.resolve(cookie);
    if (!resolved) return { signedIn: false as const };
    return {
      signedIn: true as const,
      provider: resolved.session.applicationData.provider,
      accountHolderId: resolved.session.accountHolderId,
      // The real end of this session, not the longer application lifetime alone.
      expiresAt: new Date(sessionEndsAt(resolved.session)).toISOString(),
      csrf: createXKOVAMemberCsrfToken({
        sessionReference: resolved.reference,
        secret: this.config.csrfSecret,
      }),
      authority: 'member' as const,
    };
  }
  /**
   * Resolves the stored session through the public SDK without upstream validation inside its store lock, then
   * validates with XKOVA outside any lock or held connection. Refresh rotation stays inside the SDK's serialized
   * section. Concurrent resolves for one session share a single in-flight validation.
   *
   * Returns null when there is no stored session (never signed in, signed out or already ended). Throws
   * MemberSessionEndedError when the stored session has just ended: its XKOVA expiry passed, XKOVA refused
   * it, or a refresh reported no time left. The record is deleted first; the error filter answers 401
   * SESSION_ENDED with a cleared cookie so the member goes back to provider sign-in.
   */
  async resolve(cookie?: string) {
    const reference = readXKOVAMemberCookie(cookie ?? null, this.cookieName);
    const record = reference
      ? await this.stores.sessionStore.get(reference)
      : null;
    if (!reference || !record) {
      if (reference) this.forget(reference);
      return null;
    }
    const binding = this.provider(record.applicationData.provider);
    // A pending refresh may already have rotated upstream; let the SDK finish it with its retained attempt.
    if (
      record.pendingRefreshAttemptId === undefined &&
      record.expiresAt <= Date.now() + SESSION_END_MARGIN_MS
    )
      return this.ended(reference);
    const observed: { expiresAt?: number } = {};
    let resolved;
    try {
      // The one permitted refresh for this window runs through the SDK's serialized resolveSession.
      const skew = this.refreshSkew(reference, record.expiresAt);
      if (skew !== undefined) {
        const rotated = await binding.auth.resolveSession({
          reference,
          sessionStore: this.stores.sessionStore,
          validateWithXkova: false,
          refreshSkewSeconds: skew,
        });
        // The SDK returns null after XKOVA refused the refresh (it already deleted the record).
        if (!rotated) return this.ended(reference);
        this.noteRotation(reference, record, rotated);
      }
      resolved = await binding.auth.resolveResources({
        reference,
        sessionStore: this.refreshDecided(observed),
        validateWithXkova: false,
      });
    } catch (error) {
      // A refresh with no time left raises the SDK's XKOVAMemberSessionEndedError; XKOVA refuses an ended
      // session with a terminal member-auth code. The published classifier covers both; never match text.
      if (isXKOVAMemberSessionTerminalError(error))
        return this.ended(reference);
      throw error;
    }
    if (!resolved) return this.ended(reference);
    const current = {
      ...resolved.session,
      expiresAt: observed.expiresAt ?? resolved.session.expiresAt,
    };
    const expiresAt = await this.validate(binding, reference, current);
    if (expiresAt === null) return this.ended(reference);
    return {
      ...resolved,
      session: { ...current, expiresAt },
      reference,
      binding,
    };
  }
  /**
   * The session store as seen by resolveResources, after this request already decided whether to refresh.
   * resolveResources always applies the SDK's default 60 second refresh window, and a customer-OIDC session
   * cannot be extended, so without this view every request in the final minute would refresh again. The view
   * reports a not-yet-due expiry to that one call only; `observed` receives the real stored value, which is
   * what the starter validates and shows. A record with a pending refresh attempt is passed through
   * unchanged so the SDK completes that attempt. Writes and locks go to the real store.
   */
  private refreshDecided(observed: {
    expiresAt?: number;
  }): XKOVAMemberSessionStore<ApplicationData> {
    const store = this.stores.sessionStore;
    return {
      get: async (reference) => {
        const record = await store.get(reference);
        if (!record || record.pendingRefreshAttemptId !== undefined)
          return record;
        observed.expiresAt = record.expiresAt;
        return {
          ...record,
          expiresAt: Math.max(
            record.expiresAt,
            Date.now() + FORCED_ROTATION_SKEW_SECONDS * 1000,
          ),
        };
      },
      put: store.put.bind(store),
      replace: store.replace.bind(store),
      delete: store.delete.bind(store),
      runExclusive: store.runExclusive.bind(store),
    };
  }
  /** Returns the validated XKOVA expiry, or null after a terminal rejection deleted the local session. */
  private async validate(
    binding: { auth: XKOVAMemberBffClient },
    reference: string,
    session: {
      sessionId: string;
      accountHolderId: string;
      providerSubject: string;
      expiresAt: number;
    },
  ): Promise<number | null> {
    const cached = this.validated.get(reference);
    if (
      cached &&
      cached.sessionId === session.sessionId &&
      (cached.expiresAt === session.expiresAt ||
        cached.observedFrom === session.expiresAt) &&
      cached.validUntil > Date.now()
    )
      return cached.expiresAt;
    const pending = this.validating.get(reference);
    const generation = this.generations.get(reference) ?? 0;
    if (
      pending &&
      pending.sessionId === session.sessionId &&
      pending.expiresAt === session.expiresAt &&
      pending.generation === generation
    )
      return pending.result;
    const result = this.validateUpstream(binding, reference, session).then(
      (expiresAt) => {
        if (
          expiresAt !== null &&
          (this.generations.get(reference) ?? 0) === generation
        ) {
          if (this.validated.size >= SESSION_VALIDATION_CACHE_LIMIT)
            this.validated.delete(this.validated.keys().next().value!);
          this.validated.set(reference, {
            sessionId: session.sessionId,
            observedFrom: session.expiresAt,
            expiresAt,
            validUntil: Date.now() + SESSION_VALIDATION_TTL_MS,
          });
        }
        return expiresAt;
      },
    );
    const entry = {
      sessionId: session.sessionId,
      expiresAt: session.expiresAt,
      generation,
      result,
    };
    this.validating.set(reference, entry);
    try {
      return await result;
    } finally {
      if (this.validating.get(reference) === entry)
        this.validating.delete(reference);
    }
  }
  private async validateUpstream(
    binding: { auth: XKOVAMemberBffClient },
    reference: string,
    session: {
      sessionId: string;
      accountHolderId: string;
      providerSubject: string;
      expiresAt: number;
    },
  ): Promise<number | null> {
    let context;
    try {
      context = await binding.auth.getSession(session.sessionId);
    } catch (error) {
      // The published classifier: terminal member-session codes or an ended session; never error text.
      if (!isXKOVAMemberSessionTerminalError(error)) throw error;
      this.invalidate(reference);
      await this.stores.sessionStore.runExclusive(reference, async () => {
        const latest = await this.stores.sessionStore.get(reference);
        if (latest?.sessionId === session.sessionId)
          await this.stores.sessionStore.delete(reference);
      });
      return null;
    }
    if (
      context.accountHolderId !== session.accountHolderId ||
      context.providerSubject !== session.providerSubject
    )
      throw new Error('XKOVA member context changed for an active session');
    if (context.expiresAt !== session.expiresAt)
      // Compare-and-set: a concurrent refresh or logout wins over this older observation.
      await this.stores.sessionStore.runExclusive(reference, async () => {
        const latest = await this.stores.sessionStore.get(reference);
        if (
          latest?.sessionId === session.sessionId &&
          latest.expiresAt === session.expiresAt
        )
          await this.stores.sessionStore.replace(
            reference,
            withValidatedExpiry(latest, context.expiresAt),
          );
      });
    return context.expiresAt;
  }
  /**
   * XKOVA rejected this member session on a resource call (revoked, expired or inactive). Deletes the
   * local record and its validation reuse so the member signs in again, and returns the cleared cookie.
   */
  async endSession(cookie?: string) {
    const reference = readXKOVAMemberCookie(cookie ?? null, this.cookieName);
    if (!reference) return undefined;
    await this.deleteLocally(reference);
    return serializeClearedXKOVAMemberCookie(this.cookieName);
  }
  /** Deletes the local record, its validation reuse and its refresh history. */
  private async deleteLocally(reference: string) {
    this.forget(reference);
    try {
      await this.stores.sessionStore.runExclusive(reference, () =>
        this.stores.sessionStore.delete(reference),
      );
    } finally {
      this.forget(reference);
    }
  }
  /** Ends a session that cannot continue and raises the 401 SESSION_ENDED condition. */
  private async ended(reference: string): Promise<never> {
    await this.deleteLocally(reference);
    throw new MemberSessionEndedError();
  }
  private forget(reference: string) {
    this.invalidate(reference);
    this.refreshAttempts.delete(reference);
  }
  /**
   * The refresh skew to pass to resolveSession when this request should refresh, or undefined when it
   * should not. A session refreshes at most once per `REFRESH_ATTEMPT_WINDOW_MS`, and never again once a
   * refresh did not move its expiry (a customer-OIDC session is bounded by its provider ID token). The
   * attempt is recorded before the call, so concurrent requests in the same burst do not refresh too.
   */
  private refreshSkew(reference: string, expiresAt: number, force = false) {
    const now = Date.now();
    const last = this.refreshAttempts.get(reference);
    if (
      last &&
      (last.notExtendable || now - last.at < REFRESH_ATTEMPT_WINDOW_MS)
    )
      return undefined;
    const skew = force
      ? FORCED_ROTATION_SKEW_SECONDS
      : DEFAULT_REFRESH_SKEW_SECONDS;
    if (expiresAt > now + skew * 1000) return undefined;
    if (this.refreshAttempts.size >= SESSION_VALIDATION_CACHE_LIMIT)
      this.refreshAttempts.delete(this.refreshAttempts.keys().next().value!);
    this.refreshAttempts.set(reference, { at: now, notExtendable: false });
    return skew;
  }
  /** After a rotation (by this request or a concurrent one), remembers whether it extended the session. */
  private noteRotation(
    reference: string,
    before: { refreshToken: string; expiresAt: number },
    after: {
      refreshToken: string;
      expiresAt: number;
      refreshCeilingExpiresAt?: number;
    },
  ) {
    if (after.refreshToken === before.refreshToken) return;
    // The SDK persists `refreshCeilingExpiresAt` when a refresh did not extend the session, so every
    // replica sharing the store stops refreshing; this process-local note only avoids an extra read.
    if (
      after.refreshCeilingExpiresAt !== undefined ||
      after.expiresAt - before.expiresAt < NOT_EXTENDED_TOLERANCE_MS
    )
      this.refreshAttempts.set(reference, {
        at: Date.now(),
        notExtendable: true,
      });
  }
  /** Drops any reusable validation and orphans in-flight ones for this reference. */
  private invalidate(reference: string) {
    this.validated.delete(reference);
    this.validating.delete(reference);
    this.generations.delete(reference);
    if (this.generations.size >= SESSION_VALIDATION_CACHE_LIMIT)
      this.generations.delete(this.generations.keys().next().value!);
    this.generations.set(reference, ++this.generation);
  }
  /** Every protected mutation checks the existing opaque session and its exact CSRF binding. */
  async require(request: Request, mutation = false) {
    const resolved = await this.resolve(request.headers.cookie);
    if (!resolved) throw new UnauthorizedException('Sign in to continue');
    if (
      mutation &&
      !verifyXKOVAMemberCsrfToken({
        token: request.get('X-CSRF-Token') ?? '',
        sessionReference: resolved.reference,
        secret: this.config.csrfSecret,
      })
    )
      throw new ForbiddenException('Refresh this session before retrying');
    return resolved;
  }
  /**
   * Rotates the XKOVA session using the published serialized helper; no provider token is refreshed in the
   * browser. Rotation cannot extend a customer-OIDC session past its provider ID token, so it is skipped when
   * this session was refreshed within the attempt window or a refresh already showed the expiry is fixed.
   * A refused or exhausted session ends with 401 SESSION_ENDED.
   */
  async refresh(request: Request) {
    const resolved = await this.require(request, true);
    const reference = resolved.reference;
    this.invalidate(reference);
    try {
      const skew = this.refreshSkew(
        reference,
        resolved.session.expiresAt,
        true,
      );
      if (skew !== undefined) {
        const rotated = await resolved.binding.auth.resolveSession({
          reference,
          sessionStore: this.stores.sessionStore,
          refreshSkewSeconds: skew,
        });
        if (!rotated) return this.ended(reference);
        this.noteRotation(reference, resolved.session, rotated);
      }
    } catch (error) {
      // A refresh with no time left raises the SDK's XKOVAMemberSessionEndedError; XKOVA refuses an ended
      // session with a terminal member-auth code. The published classifier covers both; never match text.
      if (isXKOVAMemberSessionTerminalError(error))
        return this.ended(reference);
      throw error;
    } finally {
      this.invalidate(reference);
    }
    return this.projection(request.headers.cookie);
  }
  /** Exact-session upstream logout. The cookie is cleared only after the revocation helper succeeds. */
  async logout(request: Request) {
    const resolved = await this.require(request, true);
    this.invalidate(resolved.reference);
    try {
      await resolved.binding.auth.logoutSession({
        reference: resolved.reference,
        sessionStore: this.stores.sessionStore,
      });
    } finally {
      this.invalidate(resolved.reference);
    }
    return serializeClearedXKOVAMemberCookie(this.cookieName);
  }
  /** Retains one operation identity per current session/action before a canonical provisioning request. */
  async ensureWallet(request: Request) {
    const resolved = await this.require(request, true);
    const reference = `${resolved.reference}:wallet-provisioning`;
    return this.operations.runExclusive(reference, async () => {
      let operation = await this.operations.get(reference);
      if (!operation) {
        operation = {
          key: randomUUID(),
          expiresAt: resolved.session.applicationExpiresAt,
        };
        await this.operations.put(reference, operation);
      }
      return resolved.resources.self.ensureWalletProvisioning({
        idempotencyKey: operation.key,
      });
    });
  }
  /** Starts fresh authorization for an existing payer-owned payment; this never submits a wallet signature. */
  async beginPaymentAction(request: Request, paymentId: string) {
    const resolved = await this.require(request, true);
    const subjectHash = resolved.session.applicationData.subjectHash;
    if (!subjectHash)
      throw new BadRequestException(
        'Sign out and sign in again before authorizing this payment',
      );
    const binding = resolved.binding;
    const payment = await resolved.resources.payments.retrieve(paymentId);
    if (payment.from_account_holder_id !== resolved.session.accountHolderId)
      throw new ForbiddenException(
        'Only the current payer can sign this payment',
      );
    const provider = binding.settings.id;
    const transactionStore = binding.transactions;
    let transactionKey: string | undefined;
    const start = await binding.auth.beginMemberAction({
      resourceType: 'payment',
      resourceId: paymentId,
      action: 'sign',
      browserOrigin: this.config.origin,
      returnUri: this.actionCallbackUri(provider),
      applicationReturnUri: `${this.config.origin}/?payment=${encodeURIComponent(paymentId)}`,
      applicationReviewUri: this.config.origin + '/',
      sessionReference: resolved.reference,
      sessionStore: this.stores.sessionStore,
      transactionStore: {
        put: async (key, value) => {
          await transactionStore.put(key, value);
          transactionKey = key;
        },
        get: transactionStore.get.bind(transactionStore),
        replace: transactionStore.replace.bind(transactionStore),
        delete: transactionStore.delete.bind(transactionStore),
        runExclusive: transactionStore.runExclusive.bind(transactionStore),
      },
    });
    if (!transactionKey)
      throw new ServiceUnavailableException(
        'Action transaction was not durably saved',
      );
    let url: string;
    const record: ActionRecord = {
      provider,
      sessionReference: resolved.reference,
      paymentId,
      transactionKey,
      expiresAt: Date.parse(start.expiresAt),
    };
    if (start.authorizationMethod === 'external_oidc') {
      if (
        start.issuer !== binding.settings.issuer ||
        start.audience !== binding.settings.clientId
      )
        throw new ForbiddenException('Fresh provider binding changed');
      record.requirements = {
        subjectHash,
        maxAuthAgeSeconds: start.maxAuthAgeSeconds,
        requiredAcrValues: start.requiredAcrValues,
        requiredAmrValues: start.requiredAmrValues,
      };
      const adapter = await this.actionAdapter(
        binding.settings,
        record.requirements,
      );
      url = (
        await adapter.authorizationUrl({
          state: start.state,
          nonce: start.nonce,
          codeChallenge: start.codeChallenge,
        })
      ).href;
    } else {
      const authorization = new URL(start.authorizationUrl);
      if (
        authorization.origin !== this.config.signingOrigin ||
        authorization.protocol !== 'https:'
      )
        throw new ForbiddenException('Unreviewed authorization origin');
      url = authorization.href;
    }
    await this.actions.put(hash(start.state), record);
    return {
      url,
      cookie: serializeXKOVAMemberFlowCookie({
        cookieName: xkovaMemberFlowCookieName(
          this.actionCookiePrefix(),
          start.state,
        ),
        reference: start.state,
        maxAgeSeconds: 600,
      }),
    };
  }
  /** Completes the same flow after provider return. One-use codes are never redeemed twice after an unstaged response loss. */
  async completePaymentAction(
    provider: string,
    callbackUrl: string,
    cookie?: string,
  ) {
    const binding = this.provider(provider);
    if (callbackUrl.length > 4096)
      throw new BadRequestException(
        'Action callback exceeds the bounded response size',
      );
    const flow = readXKOVAMemberCallbackFlow({
      callbackUrl,
      cookieHeader: cookie ?? null,
      cookiePrefix: this.actionCookiePrefix(),
    });
    if (!flow)
      throw new BadRequestException('The action browser binding is missing');
    const { state } = flow;
    const key = hash(state);
    const record = await this.actions.runExclusive(key, async () => {
      const saved = await this.actions.get(key);
      if (
        !saved ||
        saved.provider !== provider ||
        new URL(callbackUrl).origin + new URL(callbackUrl).pathname !==
          this.actionCallbackUri(provider) ||
        (saved.callbackUrl && saved.callbackUrl !== callbackUrl)
      )
        throw new BadRequestException('Exact action callback binding rejected');
      await this.actions.replace(key, { ...saved, callbackUrl });
      return saved;
    });
    const session = await binding.auth.resolveResources({
      reference: record.sessionReference,
      sessionStore: this.stores.sessionStore,
    });
    if (!session)
      throw new UnauthorizedException('The originating payer session expired');
    const payment = await session.resources.payments.retrieve(record.paymentId);
    if (payment.from_account_holder_id !== session.session.accountHolderId)
      throw new ForbiddenException('Payment payer binding rejected');
    const requirements = record.requirements;
    if (
      requirements &&
      (!requirements.subjectHash ||
        requirements.subjectHash !==
          session.session.applicationData.subjectHash)
    )
      throw new UnauthorizedException(
        'Original provider member binding rejected',
      );
    const adapter = requirements
      ? await this.actionAdapter(binding.settings, requirements)
      : undefined;
    const result = await binding.auth.completeMemberAction({
      callbackUrl,
      expectedState: state,
      sessionStore: this.stores.sessionStore,
      transactionStore: binding.transactions,
      ...(adapter && requirements
        ? {
            exchangeProviderCode: async (
              input: Parameters<typeof adapter.exchange>[0],
            ) => {
              await this.actions.runExclusive(key, async () => {
                const latest = await this.actions.get(key);
                if (!latest || latest.exchangeStarted)
                  throw new ServiceUnavailableException(
                    'The previous fresh provider exchange is unresolved; do not redeem its code again',
                  );
                await this.actions.replace(key, {
                  ...latest,
                  exchangeStarted: true,
                });
              });
              const exchanged = await adapter.exchange(input, {
                callbackUrl,
                expectedState: state,
              });
              const verified = await adapter.verifyProof(
                exchanged.proofToken,
                input.nonce,
              );
              if (hash(verified.subject) !== requirements.subjectHash)
                throw new UnauthorizedException(
                  'Fresh authorization belongs to a different provider member',
                );
              return exchanged;
            },
          }
        : {}),
    });
    const signing = new URL(result.signingUrl);
    if (
      signing.protocol !== 'https:' ||
      signing.origin !== this.config.signingOrigin ||
      (result.applicationReturnUri &&
        new URL(result.applicationReturnUri).origin !== this.config.origin)
    )
      throw new ForbiddenException('Unreviewed signing destination');
    const exchange = new URL('/api/member-action/exchange', signing);
    exchange.searchParams.set('code', result.signingExchangeCode);
    if (result.applicationReturnUri)
      exchange.searchParams.set('return_to', result.applicationReturnUri);
    return {
      url: exchange.href,
      cookie: serializeClearedXKOVAMemberCookie(
        xkovaMemberFlowCookieName(this.actionCookiePrefix(), state),
      ),
    };
  }
  /** A fresh provider code can be recovered only after the SDK durably staged its exchange. */
  async canRecoverPaymentAction(provider: string, state: string) {
    const record = await this.actions.get(hash(state));
    if (!record?.callbackUrl || record.provider !== provider) return false;
    const transaction = await this.provider(provider).transactions.get(
      record.transactionKey,
    );
    return (
      transaction?.status === 'completed' ||
      (transaction?.status === 'pending' &&
        transaction.completionMode === 'account_center_result_code' &&
        transaction.actionAuthorization?.method === 'external_oidc' &&
        !!transaction.actionAuthorization.stagedProviderExchange)
    );
  }

  /** Recovery requires the original browser flow cookie and the current exact originating payer session. */
  async retryPaymentAction(request: Request, provider: string, state: string) {
    const resolved = await this.require(request, true);
    const record = await this.actions.get(hash(state));
    if (
      !record?.callbackUrl ||
      record.provider !== provider ||
      record.sessionReference !== resolved.reference ||
      !(await this.canRecoverPaymentAction(provider, state))
    )
      throw new BadRequestException(
        'The original action recovery window is unavailable',
      );
    return this.completePaymentAction(
      provider,
      record.callbackUrl,
      request.headers.cookie,
    );
  }
  private async actionAdapter(
    settings: SandboxProvider,
    {
      subjectHash: _subjectHash,
      ...requirements
    }: NonNullable<ActionRecord['requirements']>,
  ) {
    return createOidcAdapter(
      {
        issuer: settings.issuer,
        clientId: settings.clientId,
        clientSecret: settings.clientSecret,
        jwksUri: settings.jwksUri,
        callback: this.actionCallbackUri(settings.id),
        ...requirements,
        freshAction: true,
        ...(settings.id === 'auth0' && settings.actionConnection
          ? { actionConnection: settings.actionConnection }
          : {}),
      },
      this.fetchImpl
        ? (url, options) =>
            this.fetchImpl!(url, {
              ...options,
              body:
                options.body instanceof Uint8Array
                  ? new Uint8Array(options.body).buffer
                  : options.body,
            })
        : undefined,
    );
  }
  private actionCookiePrefix() {
    return `__Host-${this.config.starter}-action`;
  }
  private actionCallbackUri(provider: string) {
    return `${this.config.origin}/api/member-actions/${provider}/callback`;
  }
  clearFlow(provider: string) {
    return serializeClearedXKOVAMemberCookie(this.flowCookie(provider));
  }
  private flowCookie(provider: string) {
    this.provider(provider);
    return `__Host-${this.config.starter}-flow-${provider}`;
  }
  private callbackUri(provider: string) {
    return `${this.config.origin}/api/auth/${provider}/callback`;
  }
  private provider(id: string) {
    const provider = this.providers.get(id);
    if (!provider)
      throw new BadRequestException(
        'Provider is not configured for this application',
      );
    return provider;
  }
}
