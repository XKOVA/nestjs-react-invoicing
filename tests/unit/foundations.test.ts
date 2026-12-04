import { describe, it, expect } from 'vitest';
import { parseUnits, formatUnits } from '../../apps/api/src/payments/amount.js';
import { loadConfig } from '../../apps/api/src/config/config.js';
import { RecordCipher } from '../../apps/api/src/persistence/cipher.js';
import { randomBytes } from 'node:crypto';
describe('T04 exact amount handling', () => {
  it.each([
    '0',
    '-1',
    '1e3',
    '1.0000001',
    'NaN',
    ' 1',
    '01',
    '.1',
    '9999999999999999999',
  ])('rejects %s', (value) => expect(() => parseUnits(value)).toThrow());
  it('preserves the smallest unit without binary arithmetic', () => {
    expect(parseUnits('0.000001')).toBe(1n);
    expect(formatUnits(parseUnits('123456.123456'))).toBe('123456.123456');
  });
});
describe('T11 configuration isolation', () => {
  it('defaults to preview and refuses injected credentials or production', () => {
    expect(loadConfig({}).mode).toBe('preview');
    expect(() => loadConfig({ XKOVA_API_KEY: 'example' })).toThrow(
      'Preview refuses',
    );
    expect(() => loadConfig({ APP_MODE: 'production' })).toThrow();
    expect(() =>
      loadConfig({ APP_MODE: 'sandbox', XKOVA_API_KEY: 'xkv_live_fixture' }),
    ).toThrow('sandbox API keys');
    expect(() =>
      loadConfig({
        APP_MODE: 'sandbox',
        XKOVA_API_URL: 'https://api.xkova.com',
      }),
    ).toThrow('sandbox URL');
    expect(() => loadConfig({ APP_MODE: 'sandbox' })).toThrow('Live startup');
    expect(() =>
      loadConfig({ APP_ORIGIN: 'https://localhost:3443/path' }),
    ).toThrow('exact HTTPS');
  });
});
describe('T15 authenticated encryption and rotation', () => {
  it('detects tampering, wrong binding, missing keys; re-encrypts with a new active key', () => {
    const oldKey = randomBytes(32),
      newKey = randomBytes(32);
    const old = new RecordCipher('old', new Map([['old', oldKey]]));
    const rotated = new RecordCipher(
      'new',
      new Map([
        ['old', oldKey],
        ['new', newKey],
      ]),
    );
    const record = old.encrypt(
      { refreshToken: 'synthetic-confidential' },
      'sessions/alice',
    );
    expect(JSON.stringify(record)).not.toContain('synthetic-confidential');
    expect(() => rotated.decrypt(record, 'sessions/bob')).toThrow();
    expect(() =>
      rotated.decrypt(
        { ...record, tag: randomBytes(16).toString('base64') },
        'sessions/alice',
      ),
    ).toThrow();
    const next = rotated.encrypt(
      rotated.decrypt(record, 'sessions/alice'),
      'sessions/alice',
    );
    expect(next.keyId).toBe('new');
    expect(() =>
      new RecordCipher('new', new Map([['new', newKey]])).decrypt(
        record,
        'sessions/alice',
      ),
    ).toThrow('unavailable');
  });
});
