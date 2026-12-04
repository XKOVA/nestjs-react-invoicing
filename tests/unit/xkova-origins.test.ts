import { describe, expect, it } from 'vitest';
import {
  DEFAULT_XKOVA_API_ORIGIN,
  DEFAULT_XKOVA_SIGNING_ORIGIN,
  parseAllowedApiOrigins,
  resolveApiOrigin,
  resolveSigningOrigin,
} from '../../apps/api/src/sandbox/xkova-origins.js';

describe('XKOVA origin configuration', () => {
  it('adds nothing when the allowlist is unset or blank', () => {
    expect(parseAllowedApiOrigins(undefined)).toEqual([]);
    expect(parseAllowedApiOrigins('  ')).toEqual([]);
  });
  it('accepts exact HTTPS origins, trimming spaces and duplicates', () => {
    expect(
      parseAllowedApiOrigins(
        'https://api.example.test, https://api2.example.test:8443,https://api.example.test',
      ),
    ).toEqual(['https://api.example.test', 'https://api2.example.test:8443']);
  });
  it.each([
    'http://api.example.test',
    'https://api.example.test/',
    'https://api.example.test/v1',
    'https://api.example.test?x=1',
    'https://*.example.test',
    'https://user@api.example.test',
    'https://127.0.0.1',
    'https://[::1]',
    'https://API.example.test',
    'api.example.test',
    'https://api.example.test,',
    'https://api.example.test,,https://b.example.test',
    ',https://api.example.test',
  ])('rejects %s without echoing it', (value) => {
    expect(() => parseAllowedApiOrigins(value)).toThrow(
      /^Invalid XKOVA_ALLOWED_API_ORIGINS: use comma-separated/,
    );
  });
  it('allows the built-in origin or a listed origin only', () => {
    expect(resolveApiOrigin(DEFAULT_XKOVA_API_ORIGIN, [])).toBe(
      DEFAULT_XKOVA_API_ORIGIN,
    );
    expect(
      resolveApiOrigin('https://api.example.test', [
        'https://api.example.test',
      ]),
    ).toBe('https://api.example.test');
    for (const value of [
      undefined,
      'https://api.example.test',
      'https://api.xkova.com',
      DEFAULT_XKOVA_API_ORIGIN + '/v1',
    ])
      expect(() => resolveApiOrigin(value, [])).toThrow(
        'XKOVA_API_URL must equal',
      );
  });
  it('defaults and validates the signing origin', () => {
    expect(resolveSigningOrigin(undefined)).toBe(DEFAULT_XKOVA_SIGNING_ORIGIN);
    expect(resolveSigningOrigin('https://sign.example.test')).toBe(
      'https://sign.example.test',
    );
    for (const value of [
      'http://sign.example.test',
      'https://sign.example.test/',
      'https://10.0.0.1',
    ])
      expect(() => resolveSigningOrigin(value)).toThrow(
        /^Invalid XKOVA_SIGNING_ORIGIN/,
      );
  });
});
