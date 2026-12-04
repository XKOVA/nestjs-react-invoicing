import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSandboxSettings } from '../../apps/api/src/sandbox/config.js';

describe('sandbox server configuration boundary (not live acceptance)', () => {
  const provider = {
    id: 'auth0',
    issuer: 'https://provider.example/',
    providerNamespace: 'oidc:https://provider.example/',
    clientId: 'fixture-client',
    clientSecret: 'fixture-only-client-secret',
    jwksUri: 'https://provider.example/jwks',
    applicationId: '7e6b13d8-a153-48d6-a7ea-a8ade7781305',
    publishableKey: 'xkova_pk_sandbox_fixture_only',
    apiKey: 'xkv_test_fixture_only',
    apiKeyId: 'key_fixture',
    applicationConfigVersion: 3,
  };
  async function withFile(
    value: unknown,
    work: (env: NodeJS.ProcessEnv) => Promise<void>,
  ) {
    const dir = await mkdtemp(join(tmpdir(), 'xkova-sandbox-config-'));
    try {
      const file = join(dir, 'providers.json');
      await writeFile(file, JSON.stringify(value), { mode: 0o600 });
      await work({
        OIDC_CONFIG_FILE: file,
        DATABASE_URL: 'postgresql://fixture-only',
        RECORD_ENCRYPTION_KEY: 'a'.repeat(64),
        CSRF_SECRET: 'b'.repeat(64),
        XKOVA_API_URL: 'https://sandbox-api.xkova.com',
        XKOVA_SIGNING_ORIGIN: 'https://signing.example.test',
        XKOVA_TENANT_ID: 'ad159073-392e-46e5-b972-3162e3fa4d34',
        XKOVA_WORKSPACE_ID: 'a7d873f8-f290-47ea-b193-955656651dc5',
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  it('loads one pinned provider without making upstream requests', () =>
    withFile([provider], async (env) => {
      const config = await loadSandboxSettings(
        env,
        'https://localhost:5444',
        'invoicing',
      );
      expect(config.providers[0]?.applicationConfigVersion).toBe(3);
      expect(config.encryptionKey.byteLength).toBe(32);
    }));
  it('accepts a generic oidc slot alongside auth0 and cognito, and still rejects unknown or duplicate IDs', async () => {
    const three = [
      provider,
      { ...provider, id: 'cognito' },
      { ...provider, id: 'oidc' },
    ];
    await withFile(three, async (env) => {
      const config = await loadSandboxSettings(
        env,
        'https://localhost:5444',
        'invoicing',
      );
      expect(config.providers.map((entry) => entry.id)).toEqual([
        'auth0',
        'cognito',
        'oidc',
      ]);
    });
    for (const bad of [
      [{ ...provider, id: 'okta' }],
      [
        { ...provider, id: 'oidc' },
        { ...provider, id: 'oidc' },
      ],
      [{ ...provider, id: 'oidc', actionConnection: 'fixture-connection' }],
      [...three, { ...provider, id: 'oidc' }],
    ])
      await withFile(bad, (env) =>
        expect(
          loadSandboxSettings(env, 'https://localhost:5444', 'invoicing'),
        ).rejects.toThrow('Invalid private provider configuration file'),
      );
  });
  it('accepts an explicitly allowed installation origin without broadening production or URL-prefix access', () =>
    withFile([provider], async (env) => {
      const apiUrl = 'https://api.example.test';
      const allowed = { ...env, XKOVA_ALLOWED_API_ORIGINS: apiUrl };
      expect(
        (
          await loadSandboxSettings(
            { ...allowed, XKOVA_API_URL: apiUrl },
            'https://localhost:5444',
            'invoicing',
          )
        ).apiUrl,
      ).toBe(apiUrl);
      await expect(
        loadSandboxSettings(
          { ...env, XKOVA_API_URL: apiUrl },
          'https://localhost:5444',
          'invoicing',
        ),
      ).rejects.toThrow('XKOVA_API_URL must equal');
      for (const value of [
        apiUrl + '/v1',
        apiUrl + '/',
        apiUrl + '.evil.example',
        'http://api.example.test',
      ]) {
        await expect(
          loadSandboxSettings(
            { ...allowed, XKOVA_API_URL: value },
            'https://localhost:5444',
            'invoicing',
          ),
        ).rejects.toThrow('XKOVA_API_URL must equal');
      }
    }));
  it('defaults the signing origin and rejects an invalid allowlist or signing origin at startup', () =>
    withFile([provider], async (env) => {
      const { XKOVA_SIGNING_ORIGIN: _unused, ...withoutSigning } = env;
      expect(
        (
          await loadSandboxSettings(
            withoutSigning,
            'https://localhost:5444',
            'invoicing',
          )
        ).signingOrigin,
      ).toBe('https://sign.xkova.com');
      await expect(
        loadSandboxSettings(
          { ...env, XKOVA_ALLOWED_API_ORIGINS: 'http://api.example.test' },
          'https://localhost:5444',
          'invoicing',
        ),
      ).rejects.toThrow(/^Invalid XKOVA_ALLOWED_API_ORIGINS/);
      await expect(
        loadSandboxSettings(
          { ...env, XKOVA_SIGNING_ORIGIN: 'https://sign.example.test/path' },
          'https://localhost:5444',
          'invoicing',
        ),
      ).rejects.toThrow(/^Invalid XKOVA_SIGNING_ORIGIN/);
    }));
  it('rejects production and duplicate provider selectors with safe errors', () =>
    withFile([provider, provider], async (env) => {
      await expect(
        loadSandboxSettings(env, 'https://localhost:5444', 'invoicing'),
      ).rejects.toThrow('Invalid private provider configuration');
      await expect(
        loadSandboxSettings(
          { ...env, XKOVA_API_URL: 'https://api.xkova.com' },
          'https://localhost:5444',
          'invoicing',
        ),
      ).rejects.toThrow('XKOVA_API_URL must equal');
    }));
  it('rejects a production key without echoing confidential values', () =>
    withFile(
      [{ ...provider, apiKey: 'xkv_live_fixture_only' }],
      async (env) => {
        await expect(
          loadSandboxSettings(env, 'https://localhost:5444', 'invoicing'),
        ).rejects.toThrow(/^Invalid private provider configuration file$/);
      },
    ));
});
