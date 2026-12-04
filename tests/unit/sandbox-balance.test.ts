import { expect, it } from 'vitest';
import { balanceSchema } from '../../apps/web/src/sandbox/balance.js';

it('accepts the emitted member balance DTO token fields while retaining strict validation', () => {
  const entry = {
    wallet_id: 'wal_fixture',
    wallet_address: '0x' + '1'.repeat(40),
    chain_id: 43113,
    token_symbol: 'dUSDC',
    balance: '25000000',
    decimals: 6,
    token_address: '0x' + '2'.repeat(40),
    last_updated_block: '12345',
    token_standard: 'external_erc20',
    token_id: null,
  };
  const response = (row: unknown) => ({
    balances: [row],
    data_freshness: [{ chain_id: 43113, through_block: '12345' }],
  });
  for (const [token_standard, token_id] of [
    ['external_erc20', null],
    ['erc20', null],
    ['erc721', '17'],
    ['erc1155', '9007199254740993'],
  ] as const) {
    const row = { ...entry, token_standard, token_id };
    expect(balanceSchema.parse(response(row))).toEqual(response(row));
  }
  for (const invalid of [
    { ...entry, token_standard: 'native' },
    { ...entry, token_standard: null },
    { ...entry, token_id: 17 },
    { ...entry, unexpected: true },
    Object.fromEntries(Object.entries(entry).filter(([k]) => k !== 'token_id')),
    Object.fromEntries(
      Object.entries(entry).filter(([k]) => k !== 'token_standard'),
    ),
  ])
    expect(balanceSchema.safeParse(response(invalid)).success).toBe(false);
  expect(
    balanceSchema.safeParse({ ...response(entry), unexpected: true }).success,
  ).toBe(false);
  expect(balanceSchema.parse({ balances: [], data_freshness: [] })).toEqual({
    balances: [],
    data_freshness: [],
  });
});
