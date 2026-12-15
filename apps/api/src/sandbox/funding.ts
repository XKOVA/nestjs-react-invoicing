import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Pool } from 'pg';
import { isTerminal, XKOVAClient } from '@xkova/sdk';
import type { Request } from 'express';
import { RecordCipher } from '../persistence/cipher.js';
import { HelperStore } from '../persistence/helper-store.js';
import { parseUnits } from '../payments/amount.js';
import {
  WALLET_CHAIN_NOT_READY_MESSAGE,
  isWalletReadyOnChain,
} from './wallet-readiness.js';
import { rethrowDefiniteRefusal } from './errors.js';
import type { SandboxSettings } from './config.js';
import {
  bindingStanding,
  financialContext,
  sameFinancialBinding,
  FINANCIAL_RETENTION_UNTIL,
  FINANCIAL_REPLAY_MS,
  type FinancialContext,
} from './financial-context.js';
import { UPSTREAM_TIMEOUT_MS, type SandboxMemberAuth } from './member-auth.js';

export const RETIRED_FUNDING_MESSAGE =
  'This funding review was saved under an earlier member connection or API key. It is shown from saved state and cannot be resumed or retried here, because its retained operation belongs to that earlier connection. Its XKOVA funding request is unchanged. Start a new funding review with a new reference under the current connection if funds are still needed.';
const FOREIGN_FUNDING_MESSAGE =
  'Funding belongs to another environment, registration or credential principal; preserve and reconcile the original attempt';

type FundingResult = {
  id: string;
  state: string;
  amount: string;
  currency: string;
  transactionHash: string | null;
};
type FundingReview = {
  reference: string;
  tokenId: string;
  amount: string;
  attempted: boolean;
  result: FundingResult | null;
};
/**
 * The slots that hold one member's active-review pointers, one per member connection. The member-wide
 * slot (`memberKey`) keeps the pointer written before connection slots existed; it is never overwritten
 * by another connection, so a key or connection replacement leaves the earlier review in place.
 */
type FundingSlots = { memberId: string; slots: string[]; expiresAt: number };
type FundingPointer = {
  memberId: string;
  reference: string;
  recordId: string;
  context: FinancialContext;
  expiresAt: number;
};
type Funding = {
  reference: string;
  context: FinancialContext;
  replayUntil?: number;
  memberId: string;
  tokenId: string;
  amount: string;
  key: string;
  walletId: string;
  address: string;
  chain: string;
  bankId: string;
  poolId: string;
  attempted: boolean;
  resourceId?: string;
  /** Last authoritative projection, shown read-only if this record's connection is later retired. */
  lastResult?: FundingResult;
  expiresAt: number;
};
/** Bounded test-dollar funding through public self banking context and an owned canonical wallet only. */
export class SandboxFunding {
  private readonly store: HelperStore<Funding>;
  private readonly active: HelperStore<FundingPointer>;
  private readonly slots: HelperStore<FundingSlots>;
  constructor(
    private readonly settings: SandboxSettings,
    pool: Pool,
    private readonly auth: SandboxMemberAuth,
    private readonly fetchImpl?: typeof fetch,
  ) {
    this.active = new HelperStore(
      pool,
      'invoicing:sandbox-funding-active',
      new RecordCipher(
        'current',
        new Map([['current', settings.encryptionKey]]),
      ),
      { retainIndefinitely: true },
    );
    this.store = new HelperStore(
      pool,
      'invoicing:sandbox-funding',
      new RecordCipher(
        'current',
        new Map([['current', settings.encryptionKey]]),
      ),
      { retainIndefinitely: true },
    );
    this.slots = new HelperStore(
      pool,
      'invoicing:sandbox-funding-slots',
      new RecordCipher(
        'current',
        new Map([['current', settings.encryptionKey]]),
      ),
      { retainIndefinitely: true },
    );
  }
  /** Reuses the original upstream identity after ambiguous response loss. The browser never chooses a member, bank account or address. */
  async fund(
    request: Request,
    input: { reference: string; tokenId: string; amount: string },
  ) {
    const context = await this.auth.require(request, true),
      memberId = context.session.accountHolderId;
    let units: bigint;
    try {
      units = parseUnits(input.amount, 2);
    } catch {
      throw new BadRequestException(
        'Use a positive USD amount with at most two decimal places',
      );
    }
    if (units > 10000n)
      throw new BadRequestException(
        'Each sandbox funding request is limited to 100 USD',
      );
    const id = createHash('sha256')
      .update(JSON.stringify([memberId, input.reference]))
      .digest('hex');
    const memberKey = this.memberKey(memberId);
    return this.active.runExclusive(memberKey, async () => {
      const binding = financialContext(this.settings, context.binding.settings);
      // This connection's own slot; another connection's review never blocks or is overwritten here.
      const slot = await this.slotFor(memberId, binding);
      const pointer = await this.active.get(slot);
      if (pointer && !sameFinancialBinding(pointer.context, binding))
        throw new ConflictException(
          'The saved funding review belongs to another environment, registration or credential principal',
        );
      if (pointer && pointer.reference !== input.reference) {
        const existing = await this.store.get(pointer.recordId);
        if (!existing || !sameFinancialBinding(existing.context, binding))
          throw new ConflictException(
            'The previous funding checkpoint has a different authority binding',
          );
        if (!existing.resourceId)
          throw new ConflictException(
            'An earlier funding outcome is unresolved. Resume its saved reference before starting another review',
          );
        const result = this.project(
          await context.resources.ramps.getFunding(existing.resourceId),
          existing,
        );
        if (!isTerminal('FundingRequestState', result.state))
          throw new ConflictException(
            'Reconcile the earlier funding operation before starting another review',
          );
      }
      return this.store.runExclusive(id, async () => {
        let record = await this.store.get(id);
        // Scoped to this saved reference: a retired or foreign record is refused before any XKOVA call.
        if (record) {
          const standing = bindingStanding(record.context, binding);
          if (standing === 'retired')
            throw new ConflictException(RETIRED_FUNDING_MESSAGE);
          if (standing === 'foreign')
            throw new ConflictException(FOREIGN_FUNDING_MESSAGE);
        }
        if (
          record &&
          (record.amount !== input.amount ||
            record.tokenId !== input.tokenId ||
            record.memberId !== memberId)
        )
          throw new ConflictException(
            'The saved funding identity has different reviewed input',
          );
        if (!record) {
          const client = XKOVAClient.forTenant({
            baseUrl: this.settings.apiUrl,
            apiKey: context.binding.settings.apiKey,
            fetchImpl: this.fetchImpl,
            timeoutMs: UPSTREAM_TIMEOUT_MS,
          });
          const catalog = await client.workspaceTokens.list();
          const asset = catalog.data.find(
            (asset) =>
              asset.token_deployment_id === input.tokenId &&
              asset.token_symbol === 'dUSDC' &&
              asset.sandbox_ramp_available &&
              asset.rails_eligible &&
              asset.asset_standard === 'fungible' &&
              asset.certification.direct_send === 'certified' &&
              /^[1-9]\d{0,15}$/.test(asset.chain_ref) &&
              Number.isSafeInteger(Number(asset.chain_ref)),
          );
          if (!asset)
            throw new BadRequestException(
              'This asset has no supported sandbox dUSDC funding route',
            );
          const [wallets, banking] = await Promise.all([
            context.resources.self.walletReadiness(),
            context.resources.self.sandboxBankingContext(),
          ]);
          if (banking.account_holder_id !== memberId)
            throw new ForbiddenException('Sandbox bank ownership rejected');
          const owned = wallets.wallets.filter(
            (wallet) =>
              wallet.tenant_id === this.settings.tenantId &&
              wallet.account_holder_id === memberId &&
              wallet.chain_id === asset.chain_id &&
              wallet.chain.ref === asset.chain_ref &&
              wallet.state === 'active' &&
              /^0x[0-9a-f]{40}$/i.test(wallet.address),
          );
          if (owned.length !== 1)
            throw new ConflictException(
              'Prepare the owned canonical wallet for this funding chain',
            );
          const wallet = owned[0]!;
          // Gate on this chain's own readiness entry, never the aggregate status.
          if (!isWalletReadyOnChain(wallets, wallet.id, asset.chain_ref))
            throw new ConflictException(WALLET_CHAIN_NOT_READY_MESSAGE);
          record = {
            reference: input.reference,
            context: financialContext(this.settings, context.binding.settings),
            memberId,
            tokenId: input.tokenId,
            amount: input.amount,
            key: randomUUID(),
            walletId: wallet.id,
            address: wallet.address,
            chain: asset.chain_ref,
            bankId: banking.savings_bank_account_id,
            poolId: banking.pool_bank_account_id,
            attempted: false,
            expiresAt: FINANCIAL_RETENTION_UNTIL,
          };
          await this.store.put(id, record);
        }
        const active = {
          memberId,
          reference: input.reference,
          recordId: id,
          context: binding,
          expiresAt: FINANCIAL_RETENTION_UNTIL,
        };
        if (pointer) await this.active.replace(slot, active);
        else {
          await this.active.put(slot, active);
          await this.remember(memberId, slot);
        }
        if (record.resourceId)
          return this.saveResult(
            id,
            record,
            this.project(
              await context.resources.ramps.getFunding(record.resourceId),
              record,
            ),
          );
        if (record.attempted) {
          let cursor: string | undefined,
            complete = false;
          for (let page = 0; page < 10; page++) {
            const result = await context.resources.ramps.listFunding({
              limit: 100,
              ...(cursor ? { cursor } : {}),
            });
            const existing = result.data.find(
              (item) => item.idempotency_key === record!.key,
            );
            if (existing) {
              const safe = this.project(existing, record);
              record = { ...record, resourceId: existing.id, lastResult: safe };
              await this.store.replace(id, record);
              return safe;
            }
            if (!result.has_more) {
              complete = true;
              break;
            }
            if (!result.next_cursor || result.next_cursor === cursor) break;
            cursor = result.next_cursor;
          }
          if (!complete)
            throw new ServiceUnavailableException(
              'Existing funding reconciliation is incomplete; do not create a replacement',
            );
        }
        if (
          record.attempted &&
          (!record.replayUntil || Date.now() >= record.replayUntil)
        )
          throw new ConflictException(
            'Funding remains fenced after its safe replay window; reconcile the exact retained operation and do not create another request',
          );
        const currentWallet = await context.resources.self.walletReadiness();
        if (
          !currentWallet.wallets.some(
            (wallet) =>
              wallet.id === record!.walletId &&
              wallet.tenant_id === this.settings.tenantId &&
              wallet.account_holder_id === memberId &&
              wallet.address.toLowerCase() === record!.address.toLowerCase() &&
              wallet.chain.ref === record!.chain &&
              wallet.state === 'active',
          )
        )
          throw new ConflictException(
            'The original funding wallet changed; reconcile the retained operation before continuing',
          );
        if (!isWalletReadyOnChain(currentWallet, record.walletId, record.chain))
          throw new ConflictException(WALLET_CHAIN_NOT_READY_MESSAGE);
        record = {
          ...record,
          attempted: true,
          replayUntil: record.replayUntil ?? Date.now() + FINANCIAL_REPLAY_MS,
        };
        await this.store.replace(id, record);
        try {
          const result = await context.resources.ramps.fundSandboxWallet(
            {
              account_holder_id: memberId,
              fiat_amount: record.amount,
              fiat: 'USD',
              chain: {
                kind: 'evm',
                // The catalog's canonical EVM ref is the decimal chain ID.
                chain_id: Number(record.chain),
              },
              source_bank_account_id: record.bankId,
              source_bank_account_type: 'savings',
              pool_bank_account_id: record.poolId,
              destination_address: record.address,
              memo: `Invoicing sandbox funding ${id}`,
            },
            { idempotencyKey: record.key },
          );
          const safe = this.project(result, record);
          await this.store.replace(id, {
            ...record,
            resourceId: result.id,
            lastResult: safe,
          });
          return safe;
        } catch (error) {
          // A definite refusal keeps the same retained key for an explicit retry; nothing is retried here.
          rethrowDefiniteRefusal(error);
          throw new ServiceUnavailableException(
            'The funding result is unresolved. Retry this same saved funding identity after reconciliation; do not create another request.',
          );
        }
      });
    });
  }
  /** Restores the retained current review after reload without retrying a financial mutation. */
  /**
   * A binding mismatch is scoped to its own review: earlier-connection reviews are returned read-only from
   * saved state in `retired` with no XKOVA call, and reviews from another environment, or whose checkpoint
   * does not match its pointer, are withheld and counted. Neither blocks the current connection's review.
   */
  async current(request: Request): Promise<{
    review: FundingReview | null;
    retired: FundingReview[];
    withheld: number;
  }> {
    const context = await this.auth.require(request),
      memberId = context.session.accountHolderId;
    const binding = financialContext(this.settings, context.binding.settings);
    return this.active.runExclusive(this.memberKey(memberId), async () => {
      let review: FundingReview | null = null,
        withheld = 0;
      const retired: FundingReview[] = [];
      for (const slot of await this.memberSlots(memberId)) {
        const pointer = await this.active.get(slot);
        if (!pointer) continue;
        const record =
          pointer.memberId === memberId
            ? await this.store.get(pointer.recordId)
            : null;
        const standing =
          record &&
          record.memberId === memberId &&
          sameFinancialBinding(record.context, pointer.context)
            ? bindingStanding(pointer.context, binding)
            : 'foreign';
        if (standing === 'foreign' || !record) {
          withheld++;
          continue;
        }
        const saved = (result: FundingResult | null): FundingReview => ({
          reference: pointer.reference,
          tokenId: record.tokenId,
          amount: record.amount,
          attempted: record.attempted,
          result,
        });
        if (standing === 'retired') {
          retired.push(saved(record.lastResult ?? null));
          continue;
        }
        review = saved(
          record.resourceId
            ? await this.store.runExclusive(pointer.recordId, async () =>
                this.saveResult(
                  pointer.recordId,
                  record,
                  this.project(
                    await context.resources.ramps.getFunding(
                      record.resourceId!,
                    ),
                    record,
                  ),
                ),
              )
            : null,
        );
      }
      return { review, retired, withheld };
    });
  }
  private memberKey(memberId: string) {
    return createHash('sha256').update(memberId).digest('hex');
  }
  /**
   * The pointer slot for one member connection. The member-wide slot is used only while it already holds
   * this exact connection's pointer, so records written before connection slots existed keep their fence.
   */
  private async slotFor(memberId: string, binding: FinancialContext) {
    const legacy = this.memberKey(memberId);
    const existing = await this.active.get(legacy);
    if (existing && sameFinancialBinding(existing.context, binding))
      return legacy;
    return createHash('sha256')
      .update(
        JSON.stringify([
          memberId,
          createHash('sha256').update(JSON.stringify(binding)).digest('hex'),
        ]),
      )
      .digest('hex');
  }
  /** Every slot that has held a pointer for this member, member-wide slot first. */
  private async memberSlots(memberId: string) {
    const index = await this.slots.get(this.memberKey(memberId));
    return [
      this.memberKey(memberId),
      ...(index?.memberId === memberId ? index.slots : []),
    ];
  }
  /** Records a new connection slot so a later replacement can still list it. Adds only; never removes. */
  private async remember(memberId: string, slot: string) {
    if (slot === this.memberKey(memberId)) return;
    const key = this.memberKey(memberId);
    const index = await this.slots.get(key);
    if (!index)
      return this.slots.put(key, {
        memberId,
        slots: [slot],
        expiresAt: FINANCIAL_RETENTION_UNTIL,
      });
    if (!index.slots.includes(slot))
      await this.slots.replace(key, {
        ...index,
        slots: [...index.slots, slot],
      });
  }
  /** Saves the latest authoritative projection on its own record; unchanged results write nothing. */
  private async saveResult(id: string, record: Funding, result: FundingResult) {
    if (JSON.stringify(record.lastResult) !== JSON.stringify(result))
      await this.store.replace(id, { ...record, lastResult: result });
    return result;
  }
  private project(
    result: Awaited<
      ReturnType<
        NonNullable<
          Awaited<ReturnType<SandboxMemberAuth['resolve']>>
        >['resources']['ramps']['getFunding']
      >
    >,
    record: Funding,
  ) {
    if (
      result.tenant_id !== this.settings.tenantId ||
      result.account_holder_id !== record.memberId ||
      result.workspace_id !== this.settings.workspaceId ||
      result.idempotency_key !== record.key ||
      result.chain.ref !== record.chain ||
      parseUnits(result.amount, 2) !== parseUnits(record.amount, 2)
    )
      throw new ForbiddenException('Authoritative funding binding rejected');
    return {
      id: result.id,
      state: result.state,
      amount: result.amount,
      currency: result.currency,
      transactionHash:
        result.state === 'settled' ? (result.transaction_hash ?? null) : null,
    };
  }
}
