import * as oidc from 'openid-client';
import { createRemoteJWKSet, jwtVerify, customFetch } from 'jose';
import type { XKOVAMemberProviderCodeExchangeInput } from '@xkova/sdk/member-bff';

/** Server-pinned confidential provider configuration. Never populated from browser selectors. */
export interface OidcSettings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  callback: string;
  jwksUri?: string;
  maxAuthAgeSeconds?: number;
  requiredAcrValues?: readonly string[];
  requiredAmrValues?: readonly string[];
  freshAction?: boolean;
  actionConnection?: string;
}

/** Auth0 authenticated the actor without the required phishing-resistant method. */
export class OidcPasskeyRequiredError extends Error {}

/** Builds a pinned confidential-code adapter; preview never instantiates it. */
export async function createOidcAdapter(
  settings: OidcSettings,
  fetchImpl?: oidc.CustomFetch,
) {
  const issuer = new URL(settings.issuer);
  if (
    issuer.protocol !== 'https:' ||
    new URL(settings.callback).protocol !== 'https:'
  )
    throw new Error('OIDC requires HTTPS');
  const config = await oidc.discovery(
    issuer,
    settings.clientId,
    {
      client_secret: settings.clientSecret,
      id_token_signed_response_alg: 'RS256',
    },
    oidc.ClientSecretPost(settings.clientSecret),
    {
      timeout: 10,
      execute: [oidc.enableNonRepudiationChecks],
      [oidc.customFetch]: fetchImpl,
    },
  );
  if (config.serverMetadata().issuer !== settings.issuer)
    throw new Error('Discovered issuer differs from pinned issuer');
  const metadata = config.serverMetadata();
  if (
    !metadata.jwks_uri ||
    new URL(metadata.jwks_uri).protocol !== 'https:' ||
    new URL(metadata.jwks_uri).origin !== issuer.origin ||
    (settings.jwksUri && metadata.jwks_uri !== settings.jwksUri)
  )
    throw new Error('Discovered JWKS differs from pinned provider');
  const jwks = createRemoteJWKSet(new URL(metadata.jwks_uri), {
    timeoutDuration: 10_000,
    ...(fetchImpl
      ? {
          [customFetch]: (
            url: string,
            options: {
              headers: Headers;
              method: 'GET';
              redirect: 'manual';
              signal: AbortSignal;
            },
          ) =>
            fetchImpl(url, {
              ...options,
              headers: Object.fromEntries(options.headers.entries()),
              body: undefined,
            }),
        }
      : {}),
  });
  return {
    /** SDK authorization state, proof nonce and PKCE verifier remain bound to its durable transaction. */
    async authorizationUrl(
      input: { state: string; nonce: string } & (
        | { codeVerifier: string; codeChallenge?: never }
        | { codeChallenge: string; codeVerifier?: never }
      ),
    ) {
      // beginAuthorization already exposes S256. Its store key/verifier are private helper state, not an algorithm to recreate.
      const codeChallenge =
        input.codeChallenge ??
        (await oidc.calculatePKCECodeChallenge(input.codeVerifier!));
      if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge))
        throw new Error('Invalid S256 challenge');
      return oidc.buildAuthorizationUrl(config, {
        response_type: 'code',
        ...(settings.requiredAcrValues?.length
          ? { acr_values: settings.requiredAcrValues.join(' ') }
          : {}),
        ...(settings.freshAction ? { prompt: 'login' } : {}),
        ...(settings.freshAction && settings.actionConnection
          ? { connection: settings.actionConnection }
          : {}),
        scope: 'openid email profile',
        redirect_uri: settings.callback,
        state: input.state,
        nonce: input.nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        ...(settings.maxAuthAgeSeconds !== undefined
          ? { max_age: String(settings.maxAuthAgeSeconds) }
          : {}),
      });
    },
    /** Validates signature/issuer/audience/nonce/PKCE using openid-client before returning an ID-token proof. */
    async exchange(
      input: XKOVAMemberProviderCodeExchangeInput,
      response: { callbackUrl: string; expectedState: string },
    ) {
      if (input.redirectUri !== settings.callback || input.proofKind !== 'oidc')
        throw new Error('Unexpected callback or proof kind');
      // Preserve the genuine authorization response, including RFC 9207 `iss`. Rebuilding a code-only URL loses provider-required validation.
      const callback = new URL(response.callbackUrl);
      if (
        callback.origin + callback.pathname !== settings.callback ||
        callback.searchParams.getAll('code').length !== 1 ||
        callback.searchParams.get('code') !== input.code ||
        callback.searchParams.getAll('state').length !== 1 ||
        callback.searchParams.get('state') !== response.expectedState
      )
        throw new Error('Provider authorization response binding rejected');
      const tokens = await oidc.authorizationCodeGrant(config, callback, {
        expectedState: response.expectedState,
        pkceCodeVerifier: input.codeVerifier,
        expectedNonce: input.nonce,
        idTokenExpected: true,
        ...(settings.maxAuthAgeSeconds !== undefined
          ? { maxAge: settings.maxAuthAgeSeconds }
          : {}),
      });
      const claims = tokens.claims();
      if (!tokens.id_token || !claims?.sub)
        throw new Error('Provider did not return a subject-bound ID token');
      return { proofToken: tokens.id_token };
    },
    /** Revalidates a durably staged proof on callback recovery before any member enrollment RPC. */
    async verifyProof(proofToken: string, nonce: string) {
      const { payload } = await jwtVerify(proofToken, jwks, {
        algorithms: ['RS256'],
        issuer: settings.issuer,
        audience: settings.clientId,
        requiredClaims: ['sub', 'iss', 'aud', 'exp', 'iat', 'nonce'],
        clockTolerance: 5,
        maxTokenAge: settings.maxAuthAgeSeconds ?? 300,
      });
      if (
        typeof payload.sub !== 'string' ||
        !payload.sub ||
        payload.sub.length > 255 ||
        payload.nonce !== nonce ||
        (payload.azp !== undefined && payload.azp !== settings.clientId) ||
        (Array.isArray(payload.aud) &&
          payload.aud.length > 1 &&
          payload.azp !== settings.clientId) ||
        (payload.token_use !== undefined && payload.token_use !== 'id')
      )
        throw new Error('Provider proof binding rejected');
      if (
        settings.maxAuthAgeSeconds !== undefined &&
        (typeof payload.auth_time !== 'number' ||
          !Number.isInteger(payload.auth_time) ||
          payload.auth_time > Date.now() / 1000 + 5 ||
          Date.now() / 1000 - payload.auth_time >
            settings.maxAuthAgeSeconds + 5)
      )
        throw new Error('Provider login age could not be verified');
      if (
        (payload.acr !== undefined &&
          (typeof payload.acr !== 'string' ||
            !payload.acr ||
            payload.acr.length > 512)) ||
        (payload.amr !== undefined &&
          (!Array.isArray(payload.amr) ||
            payload.amr.length > 20 ||
            payload.amr.some(
              (method) =>
                typeof method !== 'string' || !method || method.length > 128,
            )))
      )
        throw new Error('Provider standard assurance claim shape rejected');
      if (
        settings.requiredAcrValues?.length &&
        (typeof payload.acr !== 'string' ||
          !settings.requiredAcrValues.includes(payload.acr))
      )
        throw new Error('Required fresh assurance class was not verified');
      if (
        settings.freshAction &&
        settings.requiredAmrValues?.includes('phr') &&
        (!Array.isArray(payload.amr) || !payload.amr.includes('phr'))
      )
        throw new OidcPasskeyRequiredError(
          'Required fresh passkey proof was not verified',
        );
      if (
        settings.requiredAmrValues?.some(
          (method) =>
            !Array.isArray(payload.amr) || !payload.amr.includes(method),
        )
      )
        throw new Error(
          'Required fresh authentication method was not verified',
        );
      return {
        subject: payload.sub,
        assurance: {
          authTime:
            typeof payload.auth_time === 'number' &&
            Number.isInteger(payload.auth_time)
              ? payload.auth_time
              : null,
          acr: typeof payload.acr === 'string' ? payload.acr : null,
          amr: Array.isArray(payload.amr) ? (payload.amr as string[]) : null,
          nonceBound: true as const,
        },
      };
    },
  };
}
