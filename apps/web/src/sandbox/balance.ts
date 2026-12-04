import { z } from 'zod';

/** Validates the member balance boundary without inferring balances from absent rows. */
export const balanceSchema = z
  .object({
    balances: z.array(
      z
        .object({
          wallet_id: z.string().nullable(),
          wallet_address: z.string(),
          chain_id: z.number(),
          token_symbol: z.string().nullable(),
          balance: z.string(),
          decimals: z.number().nullable(),
          token_address: z.string(),
          last_updated_block: z.string(),
          token_standard: z.enum([
            'external_erc20',
            'erc20',
            'erc721',
            'erc1155',
          ]),
          token_id: z.string().nullable(),
        })
        .strict(),
    ),
    data_freshness: z.array(z.unknown()),
  })
  .strict();
