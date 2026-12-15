import { describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Request } from 'express';
import {
  RETIRED_FUNDING_MESSAGE,
  SandboxFunding,
} from '../../apps/api/src/sandbox/funding.js';
import {
  financialContext,
  FINANCIAL_RETENTION_UNTIL,
} from '../../apps/api/src/sandbox/financial-context.js';
import { HelperStore } from '../../apps/api/src/persistence/helper-store.js';
import { RecordCipher } from '../../apps/api/src/persistence/cipher.js';
import type { SandboxSettings } from '../../apps/api/src/sandbox/config.js';
import type { SandboxMemberAuth } from '../../apps/api/src/sandbox/member-auth.js';

/**
 * Regression for the Dec 14 2026 staging finding, funding side: after an expiring key and its member
 * connection are replaced, `GET /api/live/funding` refused the whole view because the saved review was
 * bound to the earlier connection. The earlier review must stay visible read-only and never be re-pointed.
 */

/** In-memory `helper_records` with the exact statements HelperStore issues; lock statements are no-ops. */
function memoryPool() {
  const rows = new Map<string, unknown>();
  const key = (params: unknown[]) => JSON.stringify([params[0], params[1]]);
  const query = async (text: string, params: unknown[] = []) => {
    if (text.startsWith('INSERT INTO helper_records')) {
      if (rows.has(key(params))) throw new Error('duplicate helper record');
      rows.set(key(params), params[2]);
      return { rowCount: 1, rows: [] };
    }
    if (text.startsWith('SELECT envelope FROM helper_records'))
      return rows.has(key(params))
        ? { rowCount: 1, rows: [{ envelope: rows.get(key(params)) }] }
        : { rowCount: 0, rows: [] };
    if (text.startsWith('UPDATE helper_records')) {
      if (!rows.has(key(params))) return { rowCount: 0, rows: [] };
      rows.set(key(params), params[2]);
      return { rowCount: 1, rows: [] };
    }
    if (text.startsWith('DELETE FROM helper_records')) {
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

function fixture() {
  const settings = {
    origin: 'https://localhost:5444',
    apiUrl: 'https://api.example.test',
    tenantId: randomUUID(),
    workspaceId: randomUUID(),
    encryptionKey: randomBytes(32),
  } as unknown as SandboxSettings;
  const provider = (suffix: string) => ({
    id: 'cognito',
    issuer: 'https://provider.example/',
    clientId: 'synthetic-client',
    providerNamespace: 'synthetic:cognito',
    applicationId: `application-${suffix}`,
    applicationConfigVersion: 1,
    publishableKey: `synthetic-public-selector-${suffix}`,
    apiKeyId: `principal-${suffix}`,
    apiKey: `synthetic-key-${suffix}`,
  });
  const retiredBinding = financialContext(
      settings,
      provider('expired') as never,
    ),
    currentProvider = provider('replacement'),
    currentBinding = financialContext(settings, currentProvider as never);
  const memberId = 'member';
  const { pool, rows } = memoryPool();
  const cipher = () =>
    new RecordCipher(
      'current',
      new Map([
        ['current', (settings as { encryptionKey: Buffer }).encryptionKey],
      ]),
    );
  const options = { retainIndefinitely: true };
  const records = new HelperStore<
    Record<string, unknown> & { expiresAt: number }
  >(pool, 'invoicing:sandbox-funding', cipher(), options);
  const pointers = new HelperStore<
    Record<string, unknown> & { expiresAt: number }
  >(pool, 'invoicing:sandbox-funding-active', cipher(), options);
  const slots = new HelperStore<
    Record<string, unknown> & { expiresAt: number }
  >(pool, 'invoicing:sandbox-funding-slots', cipher(), options);
  const memberKey = createHash('sha256').update(memberId).digest('hex');
  const recordId = (reference: string) =>
    createHash('sha256')
      .update(JSON.stringify([memberId, reference]))
      .digest('hex');
  /** Saves one review exactly as the starter does: a checkpoint record and its active-review pointer. */
  async function seed(
    slot: string,
    context: typeof currentBinding,
    extra: Record<string, unknown> = {},
    pointerOverrides: Record<string, unknown> = {},
  ) {
    const reference = randomUUID();
    const tokenId = randomUUID();
    await records.put(recordId(reference), {
      reference,
      context,
      memberId,
      tokenId,
      amount: '25.00',
      key: randomUUID(),
      walletId: 'wallet',
      address: '0x' + '2'.repeat(40),
      chain: '43113',
      bankId: 'bank',
      poolId: 'pool',
      attempted: true,
      replayUntil: Date.now() - 1,
      expiresAt: FINANCIAL_RETENTION_UNTIL,
      ...extra,
    });
    await pointers.put(slot, {
      memberId,
      reference,
      recordId: recordId(reference),
      context,
      expiresAt: FINANCIAL_RETENTION_UNTIL,
      ...pointerOverrides,
    });
    return { reference, tokenId };
  }
  const upstream = vi.fn(() => {
    throw new Error('No XKOVA call is allowed for a retired or foreign review');
  });
  const resources = new Proxy(
    {},
    { get: () => new Proxy({}, { get: () => upstream }) },
  );
  const context = {
    session: { accountHolderId: memberId },
    binding: { settings: currentProvider },
    resources,
  };
  const auth = {
    require: async () => context,
  } as unknown as SandboxMemberAuth;
  const request = {} as Request;
  return {
    service: new SandboxFunding(settings, pool, auth),
    request,
    context,
    rows,
    upstream,
    seed,
    slots,
    memberKey,
    retiredBinding,
    currentBinding,
    settings,
  };
}

describe('funding view after API key and member connection replacement', () => {
  it('returns the earlier review read-only instead of refusing the whole view, with no XKOVA call', async () => {
    const f = fixture();
    // Saved before the replacement, in the member-wide slot (the staging Dec 14 state).
    const earlier = await f.seed(f.memberKey, f.retiredBinding, {
      resourceId: 'funding-old',
      lastResult: {
        id: 'funding-old',
        state: 'pending_issuance',
        amount: '25.00',
        currency: 'USD',
        transactionHash: null,
      },
    });
    const before = new Map(f.rows);
    const view = await f.service.current(f.request);
    expect(view).toEqual({
      review: null,
      retired: [
        {
          reference: earlier.reference,
          tokenId: earlier.tokenId,
          amount: '25.00',
          attempted: true,
          result: {
            id: 'funding-old',
            state: 'pending_issuance',
            amount: '25.00',
            currency: 'USD',
            transactionHash: null,
          },
        },
      ],
      withheld: 0,
    });
    expect(f.upstream).not.toHaveBeenCalled();
    expect(f.rows).toEqual(before);
  });

  it('refuses a retry of the earlier review before any XKOVA call and changes nothing', async () => {
    const f = fixture();
    const earlier = await f.seed(f.memberKey, f.retiredBinding);
    const before = new Map(f.rows);
    await expect(
      f.service.fund(f.request, {
        reference: earlier.reference,
        tokenId: earlier.tokenId,
        amount: '25.00',
      }),
    ).rejects.toThrow(RETIRED_FUNDING_MESSAGE);
    expect(f.upstream).not.toHaveBeenCalled();
    expect(f.rows).toEqual(before);
  });

  it('shows the current review beside retired ones and withholds only foreign or unmatched ones', async () => {
    const f = fixture();
    const current = await f.seed(f.memberKey, f.currentBinding, {
      resourceId: 'funding-current',
      key: 'current-key',
    });
    const retired = await f.seed('slot-retired', f.retiredBinding);
    await f.seed('slot-foreign', {
      ...f.retiredBinding,
      workspaceId: randomUUID(),
    });
    // A pointer whose checkpoint carries a different binding cannot be trusted and is withheld.
    await f.seed('slot-unmatched', f.retiredBinding, {
      context: f.currentBinding,
    });
    await f.slots.put(f.memberKey, {
      memberId: 'member',
      slots: ['slot-retired', 'slot-foreign', 'slot-unmatched'],
      expiresAt: FINANCIAL_RETENTION_UNTIL,
    });
    const getFunding = vi.fn(async (id: string) => ({
      id,
      tenant_id: (f.settings as { tenantId: string }).tenantId,
      workspace_id: (f.settings as { workspaceId: string }).workspaceId,
      account_holder_id: 'member',
      idempotency_key: 'current-key',
      chain: { ref: '43113' },
      amount: '25.00',
      currency: 'USD',
      state: 'settled',
      transaction_hash: '0x' + 'd'.repeat(64),
    }));
    (f.context as { resources: unknown }).resources = {
      ramps: { getFunding },
    };
    const view = await f.service.current(f.request);
    expect(view.review).toMatchObject({
      reference: current.reference,
      result: { state: 'settled' },
    });
    expect(view.retired.map((r) => r.reference)).toEqual([retired.reference]);
    expect(view.retired[0]!.result).toBeNull();
    expect(view.withheld).toBe(2);
    expect(getFunding).toHaveBeenCalledOnce();
  });
});
