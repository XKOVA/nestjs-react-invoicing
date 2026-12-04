import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import {
  createOidcAdapter,
  OidcPasskeyRequiredError,
} from '../../apps/api/src/auth/oidc.js';
import {
  readXKOVAMemberCallbackFlow,
  serializeXKOVAMemberFlowCookie,
  xkovaMemberFlowCookieName,
} from '@xkova/sdk/member-bff';

const issuer = 'https://provider.example/';
const settings = {
  issuer,
  clientId: 'fixture-client',
  clientSecret: 'fixture-secret',
  callback: 'https://localhost:3444/api/auth/callback',
};
const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = {
  ...key.publicKey.export({ format: 'jwk' }),
  kid: 'fixture-key',
  alg: 'RS256',
  use: 'sig',
};
const verifier = 'fixture-code-verifier-with-sufficient-entropy-123456789';
const b64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');
function token(changes: Record<string, unknown> = {}, tamper = false) {
  const header = b64({ alg: 'RS256', kid: 'fixture-key' });
  const now = Math.floor(Date.now() / 1000);
  const payload = b64({
    iss: issuer,
    aud: settings.clientId,
    sub: 'provider-specific-fixture-sub',
    iat: now,
    exp: now + 300,
    nonce: 'fixture-nonce',
    ...changes,
  });
  const signature = sign(
    'RSA-SHA256',
    Buffer.from(`${header}.${payload}`),
    key.privateKey,
  ).toString('base64url');
  return `${header}.${payload}.${tamper ? signature.slice(2) + 'xx' : signature}`;
}
async function fixtureAdapter(
  proof: string,
  override: Partial<Parameters<typeof createOidcAdapter>[0]> = {},
) {
  return createOidcAdapter(
    { ...settings, ...override },
    async (url, options) => {
      const path = new URL(url).pathname;
      if (path === '/.well-known/openid-configuration')
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}authorize`,
          token_endpoint: `${issuer}token`,
          jwks_uri: `${issuer}jwks`,
          response_types_supported: ['code'],
          id_token_signing_alg_values_supported: ['RS256'],
          subject_types_supported: ['public'],
          token_endpoint_auth_methods_supported: ['client_secret_post'],
          authorization_response_iss_parameter_supported: true,
        });
      if (path === '/jwks') return Response.json({ keys: [jwk] });
      if (path === '/token') {
        const body = new URLSearchParams(String(options.body));
        expect(body.get('code_verifier')).toBe(verifier);
        expect(body.get('redirect_uri')).toBe(settings.callback);
        expect(body.get('client_secret')).toBe(settings.clientSecret);
        return Response.json({
          access_token: 'fixture-access',
          token_type: 'Bearer',
          id_token: proof,
          expires_in: 300,
        });
      }
      throw new Error('Unexpected fixture request');
    },
  );
}
const authorizationResponse = {
  callbackUrl: `${settings.callback}?code=fixture-code&state=fixture-state&iss=${encodeURIComponent(issuer)}`,
  expectedState: 'fixture-state',
};
const exchange = {
  code: 'fixture-code',
  codeVerifier: verifier,
  nonce: 'fixture-nonce',
  redirectUri: settings.callback,
  proofKind: 'oidc' as const,
};

describe('T02 OIDC adapter with a controlled signed provider double (not live evidence)', () => {
  it('binds state, nonce, callback and S256; validates a genuinely signed fixture ID token', async () => {
    const proof = token();
    const adapter = await fixtureAdapter(proof);
    const url = await adapter.authorizationUrl({
      state: 'fixture-state',
      nonce: 'fixture-nonce',
      codeVerifier: verifier,
    });
    expect(url.searchParams.get('state')).toBe('fixture-state');
    expect(url.searchParams.get('nonce')).toBe('fixture-nonce');
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(verifier).digest('base64url'),
    );
    expect(
      (await adapter.exchange(exchange, authorizationResponse)).proofToken,
    ).toBe(proof);
  });
  it.each([
    ['nonce', { nonce: 'different' }],
    ['issuer', { iss: 'https://wrong.example/' }],
    ['audience', { aud: 'different-client' }],
    ['expiry', { exp: 1 }],
    ['subject', { sub: '' }],
  ])('rejects the wrong %s', async (_label, changes) => {
    const adapter = await fixtureAdapter(token(changes));
    await expect(
      adapter.exchange(exchange, authorizationResponse),
    ).rejects.toThrow();
  });
  it('rejects a corrupted signature and an unexpected callback', async () => {
    await expect(
      (await fixtureAdapter(token({}, true))).exchange(
        exchange,
        authorizationResponse,
      ),
    ).rejects.toThrow();
    await expect(
      (await fixtureAdapter(token())).exchange(
        {
          ...exchange,
          redirectUri: 'https://evil.example/',
        },
        authorizationResponse,
      ),
    ).rejects.toThrow('Unexpected callback');
  });
  it('requires a genuine browser-bound flow cookie rather than trusting query state alone', () => {
    const state = 's'.repeat(43);
    const callbackUrl = `${settings.callback}?state=${state}&code=fixture`;
    const cookieName = xkovaMemberFlowCookieName(
      '__Host-invoicing-flow',
      state,
    );
    const cookie = serializeXKOVAMemberFlowCookie({
      cookieName,
      reference: state,
    });
    expect(cookie).toContain('SameSite=Lax');
    expect(
      readXKOVAMemberCallbackFlow({
        cookieHeader: null,
        cookiePrefix: '__Host-invoicing-flow',
        callbackUrl,
      }),
    ).toBeNull();
    expect(
      readXKOVAMemberCallbackFlow({
        cookieHeader: cookie.split(';')[0]!,
        cookiePrefix: '__Host-invoicing-flow',
        callbackUrl,
      })?.state,
    ).toBe(state);
    expect(
      readXKOVAMemberCallbackFlow({
        cookieHeader: cookie.split(';')[0]!,
        cookiePrefix: '__Host-invoicing-flow',
        callbackUrl: `${settings.callback}?state=${'b'.repeat(43)}`,
      }),
    ).toBeNull();
  });
});

describe('staged proof revalidation before external enrollment', () => {
  it('revalidates the genuine signature and exact nonce before recovering enrollment', async () => {
    const adapter = await fixtureAdapter(token());
    expect(await adapter.verifyProof(token(), 'fixture-nonce')).toEqual({
      subject: 'provider-specific-fixture-sub',
      assurance: { authTime: null, acr: null, amr: null, nonceBound: true },
    });
    await expect(
      adapter.verifyProof(token(), 'different-nonce'),
    ).rejects.toThrow();
    await expect(
      adapter.verifyProof(token({}, true), 'fixture-nonce'),
    ).rejects.toThrow();
  });
  it.each([
    ['wrong issuer', { iss: 'https://wrong.example/' }],
    ['wrong audience', { aud: 'different-client' }],
    ['expired', { exp: 1 }],
    ['empty subject', { sub: '' }],
    ['wrong authorized party', { azp: 'different-client' }],
    [
      'multi-audience without authorized party',
      { aud: [settings.clientId, 'another-client'] },
    ],
    ['access token substitution', { token_use: 'access' }],
    ['stale issue time', { iat: Math.floor(Date.now() / 1000) - 600 }],
    ['missing issue time', { iat: undefined }],
    ['missing nonce', { nonce: undefined }],
  ])('rejects %s without an enrollment call', async (_label, changes) => {
    const adapter = await fixtureAdapter(token(changes));
    await expect(
      adapter.verifyProof(token(changes), 'fixture-nonce'),
    ).rejects.toThrow();
  });
});

it('uses the public SDK S256 launch challenge without reading or deriving its transaction key', async () => {
  const adapter = await fixtureAdapter(token());
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = await adapter.authorizationUrl({
    state: 'fixture-state',
    nonce: 'fixture-nonce',
    codeChallenge: challenge,
  });
  expect(url.searchParams.get('code_challenge')).toBe(challenge);
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  await expect(
    adapter.authorizationUrl({
      state: 'fixture-state',
      nonce: 'fixture-nonce',
      codeChallenge: 'invalid',
    }),
  ).rejects.toThrow('Invalid S256');
});

it('checks configured login age from a signed auth_time without treating login as action authorization', async () => {
  const adapter = await fixtureAdapter(token(), { maxAuthAgeSeconds: 300 });
  const url = await adapter.authorizationUrl({
    state: 'fixture-state',
    nonce: 'fixture-nonce',
    codeVerifier: verifier,
  });
  expect(url.searchParams.get('max_age')).toBe('300');
  await expect(
    adapter.exchange(exchange, authorizationResponse),
  ).rejects.toThrow();
  await expect(adapter.verifyProof(token(), 'fixture-nonce')).rejects.toThrow(
    'login age',
  );
  await expect(
    adapter.verifyProof(
      token({ auth_time: Math.floor(Date.now() / 1000) - 600 }),
      'fixture-nonce',
    ),
  ).rejects.toThrow('login age');
  const authTime = Math.floor(Date.now() / 1000);
  expect(
    await adapter.verifyProof(token({ auth_time: authTime }), 'fixture-nonce'),
  ).toEqual({
    subject: 'provider-specific-fixture-sub',
    assurance: { authTime, acr: null, amr: null, nonceBound: true },
  });
});

it('retains only verified standard assurance metadata and rejects malformed claims (synthetic, no vendor qualification)', async () => {
  const adapter = await fixtureAdapter(token());
  expect(
    (
      await adapter.verifyProof(
        token({ acr: 'urn:example:fixture', amr: ['pwd'] }),
        'fixture-nonce',
      )
    ).assurance,
  ).toEqual({
    authTime: null,
    acr: 'urn:example:fixture',
    amr: ['pwd'],
    nonceBound: true,
  });
  await expect(
    adapter.verifyProof(token({ acr: ['wrong-type'] }), 'fixture-nonce'),
  ).rejects.toThrow('assurance claim shape');
  await expect(
    adapter.verifyProof(token({ amr: 'pwd' }), 'fixture-nonce'),
  ).rejects.toThrow('assurance claim shape');
});
it('rejects a discovered JWKS that differs from the reviewed pinned URI', async () => {
  await expect(
    fixtureAdapter(token(), { jwksUri: 'https://wrong.example/jwks' }),
  ).rejects.toThrow('JWKS');
});

it.each(['missing-issuer', 'wrong-issuer', 'duplicate-issuer', 'wrong-state'])(
  'preserves the genuine authorization response and rejects %s before token redemption',
  async (kind) => {
    const adapter = await fixtureAdapter(token());
    const url = new URL(authorizationResponse.callbackUrl);
    if (kind === 'missing-issuer') url.searchParams.delete('iss');
    if (kind === 'wrong-issuer')
      url.searchParams.set('iss', 'https://other-provider.example/');
    if (kind === 'duplicate-issuer') url.searchParams.append('iss', issuer);
    if (kind === 'wrong-state')
      url.searchParams.set('state', 'wrong-browser-state');
    await expect(
      adapter.exchange(exchange, {
        ...authorizationResponse,
        callbackUrl: url.href,
      }),
    ).rejects.toThrow();
  },
);

it('requires the actual fresh maximum age, ACR and every requested AMR without weakening missing claims', async () => {
  const now = Math.floor(Date.now() / 1000);
  const adapter = await fixtureAdapter(token(), {
    freshAction: true,
    maxAuthAgeSeconds: 120,
    requiredAcrValues: ['fixture:strong'],
    requiredAmrValues: ['mfa'],
  });
  const authorization = await adapter.authorizationUrl({
    state: 'fixture-state',
    nonce: 'fixture-nonce',
    codeVerifier: verifier,
  });
  expect(authorization.searchParams.get('max_age')).toBe('120');
  expect(authorization.searchParams.get('acr_values')).toBe('fixture:strong');
  expect(authorization.searchParams.get('prompt')).toBe('login');
  const claims = { auth_time: now, acr: 'fixture:strong', amr: ['pwd', 'mfa'] };
  await expect(
    adapter.verifyProof(token(claims), 'fixture-nonce'),
  ).resolves.toMatchObject({ subject: 'provider-specific-fixture-sub' });
  await expect(
    adapter.verifyProof(token({ ...claims, acr: 'weaker' }), 'fixture-nonce'),
  ).rejects.toThrow('assurance class');
  await expect(
    adapter.verifyProof(token({ ...claims, amr: ['pwd'] }), 'fixture-nonce'),
  ).rejects.toThrow('authentication method');
  await expect(
    adapter.verifyProof(
      token({ ...claims, auth_time: now - 200 }),
      'fixture-nonce',
    ),
  ).rejects.toThrow('login age');
});

it('routes fresh Auth0 actions to the pinned connection and requires signed passkey assurance', async () => {
  const adapter = await fixtureAdapter(token(), {
    freshAction: true,
    actionConnection: 'controlled-database',
    requiredAmrValues: ['phr'],
  });
  const authorization = await adapter.authorizationUrl({
    state: 'fixture-state',
    nonce: 'fixture-nonce',
    codeVerifier: verifier,
  });
  expect(authorization.searchParams.get('connection')).toBe(
    'controlled-database',
  );
  expect(authorization.searchParams.get('prompt')).toBe('login');
  await expect(
    adapter.verifyProof(token({ amr: ['pwd'] }), 'fixture-nonce'),
  ).rejects.toBeInstanceOf(OidcPasskeyRequiredError);
  await expect(
    adapter.verifyProof(token({ amr: ['phr'] }), 'fixture-nonce'),
  ).resolves.toMatchObject({ assurance: { amr: ['phr'] } });
});
