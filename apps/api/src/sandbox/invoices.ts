import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { XKOVAClient } from '@xkova/sdk';
import {
  liveDraftInput,
  liveInvoiceSchema,
  livePaymentSchema,
  canContinueLivePayment,
  type LiveAsset,
  type LiveDraftInput,
  type LiveInvoice,
} from '@starter/contracts';
import { UPSTREAM_TIMEOUT_MS, type SandboxMemberAuth } from './member-auth.js';
import {
  financialContext,
  financialEnvironment,
  bindingStanding,
  sameFinancialEnvironment,
  FINANCIAL_RETENTION_UNTIL,
  FINANCIAL_REPLAY_MS,
} from './financial-context.js';
import { SandboxInvoiceStore, type InvoiceRecord } from './invoice-store.js';
import {
  formatUnits,
  parseUnits,
  parseResourceUnits,
} from '../payments/amount.js';
import {
  WALLET_CHAIN_NOT_READY_MESSAGE,
  isWalletMonitoringNotReady,
  isWalletReadyOnChain,
} from './wallet-readiness.js';
import { rethrowDefiniteRefusal } from './errors.js';
import type { SandboxSettings } from './config.js';

type Context = NonNullable<Awaited<ReturnType<SandboxMemberAuth['resolve']>>>;
type RequestResource = Awaited<
  ReturnType<Context['resources']['paymentRequests']['retrieve']>
>;
type PaymentRecovery = Awaited<
  ReturnType<Context['resources']['payments']['recovery']>
>;
type PaymentResource = Awaited<
  ReturnType<Context['resources']['payments']['retrieve']>
>;
/** Bounded, display-safe failure fields; null unless XKOVA reports a failure code or detail. */
export function paymentFailure(payment: {
  failure_reason_code?: string | null;
  failure_reason_detail?: string | null;
}) {
  const bound = (value: unknown, max: number) =>
    typeof value === 'string' && value.trim()
      ? value.trim().slice(0, max)
      : null;
  const code = bound(payment.failure_reason_code, 120);
  const detail = bound(payment.failure_reason_detail, 500);
  return code || detail ? { code, detail } : null;
}
const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Upstream reads per list are bounded; they no longer hold a pooled connection while they wait. */
export const LIST_RECONCILE_CONCURRENCY = 4;
const TERMINAL_REQUEST_STATES = new Set(['declined', 'expired', 'cancelled']);
const TERMINAL_PAYMENT_STATUSES = new Set(['confirmed', 'failed', 'cancelled']);
const TERMINAL_RECOVERY_STATES = new Set(['completed', 'cancelled', 'failed']);
/** Key-order independent comparison of stored state, ignoring the bookkeeping timestamp. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (key, item) =>
    key === 'updatedAt'
      ? undefined
      : item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((name) => [name, (item as Record<string, unknown>)[name]]),
          )
        : item,
  );
}
/**
 * How a saved invoice relates to the member connection this request uses.
 * - `current`: the viewer's stored binding equals the current registration and credential exactly.
 * - `retired`: same environment (API origin, application origin, tenant, workspace) and the same account
 *   holder, but an earlier registration or API key. Typical after an expiring key is replaced, because a
 *   member connection cannot be moved to a new key. Read-only from saved state.
 * - `foreign`: another environment, or no stored binding to compare. Withheld from the list; refused on access.
 */
type Standing = 'current' | 'retired' | 'foreign';
export const RETIRED_CONNECTION_MESSAGE =
  'This invoice was saved under an earlier member connection or API key. It is shown from saved state and cannot be changed, approved, signed or cancelled here, because its retained operations belong to that earlier connection. Its XKOVA request and payment are unchanged. Create a new invoice under the current connection if payment is still needed.';
const FOREIGN_RECORD_MESSAGE =
  'The stored financial authority belongs to another environment, registration or credential principal. Reconcile it under the original reviewed configuration.';
type Observation = {
  request?: RequestResource;
  payment?: PaymentResource;
  recovery?: PaymentRecovery;
};

/** A requester is the current application member, never an institution merchant or staff principal. */
export class SandboxInvoices {
  constructor(
    private readonly settings: SandboxSettings,
    private readonly store: SandboxInvoiceStore,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  /** Reads the configured workspace's actual eligible, certified fungible catalog. No fixture asset is substituted. */
  async assets(context: Context): Promise<LiveAsset[]> {
    const client = XKOVAClient.forTenant({
      baseUrl: this.settings.apiUrl,
      apiKey: context.binding.settings.apiKey,
      timeoutMs: UPSTREAM_TIMEOUT_MS,
      fetchImpl: this.fetchImpl,
    });
    const response = await client.workspaceTokens.list();
    return response.data
      .filter(
        (asset) =>
          asset.rails_eligible &&
          asset.asset_standard === 'fungible' &&
          asset.certification.direct_send === 'certified' &&
          Number.isInteger(asset.decimals) &&
          asset.decimals! >= 0 &&
          asset.decimals! <= 18,
      )
      .map((asset) => ({
        id: asset.token_deployment_id,
        symbol: asset.token_symbol,
        decimals: asset.decimals!,
        chainId: asset.chain_id,
        chainRef: asset.chain_ref,
        contract: asset.contract_ref,
      }));
  }
  /**
   * Lists from local state. Settled invoices (no upstream identity yet, or a terminal request/payment with a
   * stored terminal recovery read) make no upstream call. Others reconcile with bounded concurrency; their
   * upstream reads run without a lock or a held database connection.
   */
  /**
   * A binding mismatch is scoped to the record: retired-connection invoices are returned read-only from saved
   * state with no XKOVA call, and foreign records are withheld and counted. Neither blocks the rest of the list.
   */
  async list(
    context: Context,
  ): Promise<{ invoices: LiveInvoice[]; withheld: number }> {
    const records = await this.store.list(context.session.accountHolderId);
    const visible = records.filter(
      (record) =>
        record.requesterId === context.session.accountHolderId ||
        record.phase !== 'draft',
    );
    for (const record of visible) this.assertVisible(record, context);
    const shown: { record: InvoiceRecord; standing: Standing }[] = [];
    let withheld = 0;
    for (const record of visible) {
      const standing = this.standing(record, context);
      if (standing === 'foreign') withheld++;
      else shown.push({ record, standing });
    }
    const invoices: LiveInvoice[] = new Array(shown.length);
    let next = 0;
    const worker = async () => {
      while (next < shown.length) {
        const index = next++;
        const { record, standing } = shown[index]!;
        invoices[index] =
          standing === 'retired'
            ? this.projectWithRecovery(record, 'retired')
            : this.settled(record)
              ? this.projectWithRecovery(record)
              : await this.refresh(context, record);
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(LIST_RECONCILE_CONCURRENCY, shown.length) },
        worker,
      ),
    );
    return { invoices, withheld };
  }
  /** Same idempotency identity with changed input conflicts, including after a process restart. */
  async create(context: Context, input: LiveDraftInput, key: string) {
    input = liveDraftInput.parse(input);
    if (input.payerId === context.session.accountHolderId)
      throw new BadRequestException('Choose a different enrolled payer');
    const id = digest([context.session.accountHolderId, key]);
    return this.store.exclusive(id, async () => {
      const existing = await this.store.get(id);
      if (existing) {
        this.assertParty(existing, context);
        if (existing.inputDigest !== digest(input))
          throw new ConflictException(
            'This draft identity already has different input',
          );
        return this.project(existing);
      }
      const asset = (await this.assets(context)).find(
        (asset) => asset.id === input.tokenDeploymentId,
      );
      if (!asset)
        throw new BadRequestException(
          'Choose an eligible certified workspace asset',
        );
      const units = this.total(input, asset.decimals);
      const record: InvoiceRecord = {
        ...input,
        id,
        requesterId: context.session.accountHolderId,
        revision: 1,
        amount: formatUnits(units, asset.decimals),
        units: String(units),
        asset,
        receivingWallet: null,
        phase: 'draft',
        request: null,
        payment: null,
        updatedAt: new Date().toISOString(),
        environment: financialEnvironment(this.settings),
        requesterBinding: financialContext(
          this.settings,
          context.binding.settings,
        ),
        actionReplayUntil: {},
        inputDigest: digest(input),
        issueKey: randomUUID(),
        memo: `Invoice ${input.reference} [${id}]`,
        actionKeys: {},
        expiresAt: FINANCIAL_RETENTION_UNTIL,
      };
      await this.store.put(record);
      return this.project(record);
    });
  }
  async edit(
    context: Context,
    id: string,
    input: LiveDraftInput,
    revision: number,
  ) {
    return this.store.exclusive(id, async () => {
      const record = await this.require(id, context);
      this.assertRequester(record, context);
      if (record.phase !== 'draft' || record.revision !== revision)
        throw new ConflictException(
          'Refresh the current draft revision before editing',
        );
      input = liveDraftInput.parse(input);
      if (input.payerId === record.requesterId)
        throw new BadRequestException('Choose a different enrolled payer');
      const asset = (await this.assets(context)).find(
        (asset) => asset.id === input.tokenDeploymentId,
      );
      if (!asset)
        throw new BadRequestException(
          'Choose an eligible certified workspace asset',
        );
      const units = this.total(input, asset.decimals);
      const next: InvoiceRecord = {
        ...record,
        ...input,
        asset,
        amount: formatUnits(units, asset.decimals),
        units: String(units),
        revision: revision + 1,
        environment: financialEnvironment(this.settings),
        requesterBinding: financialContext(
          this.settings,
          context.binding.settings,
        ),
        actionReplayUntil: {},
        inputDigest: digest(input),
        memo: `Invoice ${input.reference} [${id}]`,
        updatedAt: new Date().toISOString(),
      };
      await this.store.replace(next);
      return this.project(next);
    });
  }
  /** Freezes one request per invoice revision; a lost response is reconciled before the same retained mutation is retried. */
  async issue(context: Context, id: string, revision: number) {
    return this.store.exclusive(id, async () => {
      let record = await this.require(id, context);
      this.assertRequester(record, context);
      if (record.revision !== revision)
        throw new ConflictException('The reviewed revision changed');
      if (record.request)
        return this.withRecovery(
          context,
          await this.reconcile(context, record),
        );
      if (
        record.phase !== 'draft' &&
        (!record.issueReplayUntil || Date.now() >= record.issueReplayUntil)
      )
        throw new ConflictException(
          'Issuance remains fenced after its safe replay window. Obtain exact-resource reconciliation; do not create a replacement request.',
        );
      if (
        !(await this.assets(context)).some(
          (asset) => JSON.stringify(asset) === JSON.stringify(record.asset),
        )
      )
        throw new ConflictException(
          'Asset eligibility changed; do not issue the old review',
        );
      const readiness = await context.resources.self.walletReadiness();
      const receivers = readiness.wallets.filter(
        (wallet) =>
          wallet.tenant_id === this.settings.tenantId &&
          wallet.account_holder_id === record.requesterId &&
          wallet.chain_id === record.asset.chainId &&
          wallet.chain.ref === record.asset.chainRef &&
          wallet.state === 'active' &&
          /^0x[0-9a-f]{40}$/i.test(wallet.address),
      );
      if (receivers.length !== 1)
        throw new ConflictException(
          'Provision the canonical receiving wallet on the reviewed chain first',
        );
      const receiving = receivers[0]!;
      // The reviewed chain's own entry decides; another chain's lag never blocks this invoice.
      if (!isWalletReadyOnChain(readiness, receiving.id, record.asset.chainRef))
        throw new ConflictException(WALLET_CHAIN_NOT_READY_MESSAGE);
      if (
        record.receivingWallet &&
        (record.receivingWallet.id !== receiving.id ||
          record.receivingWallet.address.toLowerCase() !==
            receiving.address.toLowerCase())
      )
        throw new ConflictException(
          'The original receiving wallet changed; reconcile the retained request before continuing',
        );
      const phaseBeforeAttempt = record.phase;
      record = {
        ...record,
        receivingWallet: { id: receiving.id, address: receiving.address },
        phase: 'issuing',
        issueReplayUntil:
          record.issueReplayUntil ?? Date.now() + FINANCIAL_REPLAY_MS,
        updatedAt: new Date().toISOString(),
      };
      await this.store.replace(record);
      try {
        const request = await context.resources.paymentRequests.create(
          {
            payer: { account_holder_id: record.payerId },
            amount: record.amount,
            token_deployment_id: record.asset.id,
            memo: record.memo,
            require_member_payer: true,
            notify_recipient: false,
          },
          { idempotencyKey: record.issueKey },
        );
        record = this.applyRequest(record, request);
        await this.store.replace(record);
        return this.project(record);
      } catch (error) {
        if (isWalletMonitoringNotReady(error)) {
          // XKOVA refused before running the request. Keep the retained key; a draft stays a draft, while
          // an earlier ambiguous attempt keeps its unknown fence. The member retries explicitly.
          await this.store.replace({
            ...record,
            phase: phaseBeforeAttempt === 'draft' ? 'draft' : 'unknown',
          });
          throw error;
        }
        await this.store.replace({ ...record, phase: 'unknown' });
        rethrowDefiniteRefusal(error);
        throw new ServiceUnavailableException(
          'Request issuance is unresolved. Refresh this invoice before explicitly retrying the same request.',
        );
      }
    });
  }
  /** Every resource/detail refresh rechecks both local participation and upstream exact requester/payer binding. */
  async read(context: Context, id: string) {
    // No exact request-ID/idempotency lookup is published. Matching memo/input never establishes operation identity.
    const record = await this.store.get(id);
    if (!record) throw new NotFoundException('Invoice not found');
    this.assertVisible(record, context);
    const standing = this.standing(record, context);
    if (standing === 'foreign')
      throw new ConflictException(FOREIGN_RECORD_MESSAGE);
    // Saved state only: the current credential never reads or rewrites a retired connection's record.
    if (standing === 'retired')
      return this.projectWithRecovery(record, 'retired');
    return this.refresh(context, record);
  }
  /** Reads that lead to an action refuse a retired-connection invoice before any XKOVA call. */
  private async readCurrent(context: Context, id: string) {
    const invoice = await this.read(context, id);
    if (invoice.connection === 'retired')
      throw new ConflictException(RETIRED_CONNECTION_MESSAGE);
    return invoice;
  }
  async decide(
    context: Context,
    id: string,
    action: 'approve' | 'decline' | 'cancel',
  ) {
    return this.store.exclusive(id, async () => {
      let record = await this.reconcile(
        context,
        await this.require(id, context),
      );
      if (action === 'cancel') this.assertRequester(record, context);
      else if (record.payerId !== context.session.accountHolderId)
        throw new ForbiddenException(
          'Only the named payer can decide this request',
        );
      if (!record.request)
        throw new ConflictException('The issued request is unresolved');
      if (record.request.state !== 'pending') return this.project(record);
      if (record.pendingAction && record.pendingAction !== action)
        throw new ConflictException(
          'Reconcile the existing decision before choosing another',
        );
      if (
        record.actionKeys[action] &&
        (!record.actionReplayUntil?.[action] ||
          Date.now() >= record.actionReplayUntil[action]!)
      )
        throw new ConflictException(
          'The ambiguous decision remains fenced after its safe replay window; reconcile the exact request/payment before further mutation.',
        );
      const key = record.actionKeys[action] ?? randomUUID();
      record = {
        ...record,
        actionKeys: { ...record.actionKeys, [action]: key },
        pendingAction: action,
        ...(action !== 'cancel'
          ? {
              payerBinding:
                record.payerBinding ??
                financialContext(this.settings, context.binding.settings),
            }
          : {}),
        actionReplayUntil: {
          ...record.actionReplayUntil,
          [action]:
            record.actionReplayUntil?.[action] ??
            Date.now() + FINANCIAL_REPLAY_MS,
        },
      };
      if (action === 'approve') {
        const [readiness, consents] = await Promise.all([
          context.resources.self.walletReadiness(),
          context.resources.self.consents(),
        ]);
        const wallets = readiness.wallets.filter(
          (wallet) =>
            wallet.tenant_id === this.settings.tenantId &&
            wallet.account_holder_id === record.payerId &&
            wallet.chain_id === record.asset.chainId &&
            wallet.chain.ref === record.asset.chainRef &&
            wallet.state === 'active' &&
            /^0x[0-9a-f]{40}$/i.test(wallet.address),
        );
        if (wallets.length !== 1 || !consents.consents_current)
          throw new ConflictException(
            'The named payer needs the canonical same-chain wallet and current required consents',
          );
        if (
          !isWalletReadyOnChain(
            readiness,
            wallets[0]!.id,
            record.asset.chainRef,
          )
        )
          throw new ConflictException(WALLET_CHAIN_NOT_READY_MESSAGE);
        if (record.senderWalletId && record.senderWalletId !== wallets[0]!.id)
          throw new ConflictException('The reviewed sender wallet changed');
        record.senderWalletId = wallets[0]!.id;
        record.senderAddress = wallets[0]!.address;
      }
      await this.store.replace(record);
      try {
        if (action === 'approve') {
          const payment = await context.resources.paymentRequests.approve(
            record.request!.id,
            {
              senderWalletId: record.senderWalletId!,
              accountHolderId: context.session.accountHolderId,
            },
            { idempotencyKey: key },
          );
          record = this.applyPayment(
            {
              ...record,
              request: {
                ...record.request!,
                state: 'approved',
                paymentId: payment.id,
              },
            },
            payment,
          );
        } else {
          const request =
            action === 'cancel'
              ? await context.resources.paymentRequests.cancel(
                  record.request!.id,
                  {
                    idempotencyKey: key,
                  },
                )
              : await context.resources.paymentRequests.decline(
                  record.request!.id,
                  {},
                  { idempotencyKey: key },
                );
          record = this.applyRequest(record, request);
        }
        delete record.pendingAction;
        await this.store.replace(record);
        return this.project(record);
      } catch (error) {
        rethrowDefiniteRefusal(error);
        throw new ServiceUnavailableException(
          'The decision outcome is unresolved. Refresh the existing request before retrying its retained operation. Approval is not authorization, signing or settlement.',
        );
      }
    });
  }
  /** Normal member recovery, bound to this invoice's exact payment and participants. */
  async recovery(context: Context, id: string) {
    const invoice = await this.readCurrent(context, id);
    if (!invoice.payment)
      throw new ConflictException('This invoice has no resulting payment');
    return invoice;
  }

  /** Cancel only the authenticated sender's unsigned payment. Persist one operation before dispatch; ambiguous outcomes retain its key. */
  async cancelPayment(context: Context, id: string) {
    return this.store.exclusive(id, async () => {
      let record = await this.reconcile(
        context,
        await this.require(id, context),
      );
      if (record.payerId !== context.session.accountHolderId)
        throw new ForbiddenException(
          'Only the named payer can cancel the resulting payment',
        );
      if (!record.payment)
        throw new ConflictException('This invoice has no resulting payment');
      const recovery = await context.resources.payments.recovery(
        record.payment.id,
      );
      record = this.applyPayment(record, recovery.payment);
      if (
        recovery.state === 'cancelled' &&
        record.payment!.status === 'cancelled'
      )
        return this.withRecovery(context, record, recovery);
      if (!recovery.can_cancel || record.payment!.transaction)
        throw new ConflictException(
          'The resulting payment cannot be cancelled; refresh its authoritative recovery state',
        );
      if (
        record.paymentCancellation &&
        Date.now() >= record.paymentCancellation.replayUntil
      )
        throw new ConflictException(
          'The cancellation replay window expired; reconcile the exact payment without a new operation',
        );
      record = {
        ...record,
        paymentCancellation: record.paymentCancellation ?? {
          key: randomUUID(),
          replayUntil: Date.now() + FINANCIAL_REPLAY_MS,
          pending: true,
        },
      };
      await this.store.replace(record);
      try {
        const cancelled = await context.resources.payments.cancelForMember(
          record.payment!.id,
          {
            idempotencyKey: record.paymentCancellation!.key,
          },
        );
        record = this.applyPayment(record, cancelled.payment);
        if (
          cancelled.state !== 'cancelled' ||
          record.payment!.status !== 'cancelled' ||
          record.payment!.transaction
        )
          throw new Error('Cancellation has no authoritative terminal result');
        return await this.withRecovery(context, record, cancelled);
      } catch (error) {
        rethrowDefiniteRefusal(error);
        throw new ServiceUnavailableException(
          'The payment cancellation outcome is unresolved. Refresh the same payment before explicitly retrying its retained cancellation. Do not create a replacement payment.',
        );
      }
    });
  }

  private async withRecovery(
    context: Context,
    record: InvoiceRecord,
    actual?: PaymentRecovery,
  ): Promise<LiveInvoice> {
    if (!record.payment) return this.project(record);
    const recovery =
      actual ?? (await context.resources.payments.recovery(record.payment.id));
    record = this.applyRecovery(record, recovery);
    await this.store.replace(record);
    return this.projectWithRecovery(record);
  }
  private applyRecovery(
    record: InvoiceRecord,
    recovery: PaymentRecovery,
  ): InvoiceRecord {
    record = this.applyPayment(record, recovery.payment);
    if (
      recovery.state === 'cancelled' &&
      record.payment!.status === 'cancelled' &&
      record.paymentCancellation
    )
      record = {
        ...record,
        paymentCancellation: { ...record.paymentCancellation, pending: false },
      };
    return {
      ...record,
      lastRecovery: {
        state: livePaymentSchema.shape.recovery
          .unwrap()
          .shape.state.parse(recovery.state),
        canContinue:
          recovery.can_continue && !record.paymentCancellation?.pending,
        canCancel: recovery.can_cancel,
        cancellationPending: record.paymentCancellation?.pending === true,
        signingExpiresAt: recovery.payment.signing_expires_at,
      },
    };
  }
  private projectWithRecovery(
    record: InvoiceRecord,
    connection: LiveInvoice['connection'] = 'current',
  ): LiveInvoice {
    const projected = this.project(record, connection);
    if (!projected.payment || !record.lastRecovery) return projected;
    // A retired connection's saved recovery never offers continuation or cancellation.
    const recovery =
      connection === 'retired'
        ? { ...record.lastRecovery, canContinue: false, canCancel: false }
        : record.lastRecovery;
    return liveInvoiceSchema.parse({
      ...projected,
      payment: { ...projected.payment, recovery },
    });
  }
  /** No upstream read can change this record: nothing issued yet, or a terminal outcome already observed. */
  private settled(record: InvoiceRecord) {
    if (!record.request) return true;
    if (record.pendingAction || record.paymentCancellation?.pending)
      return false;
    if (TERMINAL_REQUEST_STATES.has(record.request.state))
      return !record.request.paymentId && !record.payment;
    return (
      record.request.state === 'approved' &&
      !!record.request.paymentId &&
      !!record.payment &&
      TERMINAL_PAYMENT_STATUSES.has(record.payment.status) &&
      !!record.lastRecovery &&
      TERMINAL_RECOVERY_STATES.has(record.lastRecovery.state)
    );
  }
  /** Upstream reads only; no lock and no held connection. */
  private async observe(
    context: Context,
    record: InvoiceRecord,
  ): Promise<Observation> {
    if (!record.request) return {};
    const request = await context.resources.paymentRequests.retrieve(
      record.request.id,
    );
    const payment = request.spawned_txn_id
      ? await context.resources.payments.retrieve(request.spawned_txn_id)
      : undefined;
    const recovery = payment
      ? await context.resources.payments.recovery(payment.id)
      : undefined;
    return { request, payment, recovery };
  }
  private apply(record: InvoiceRecord, observed: Observation) {
    if (!observed.request) return record;
    let next = this.applyRequest(record, observed.request);
    if (next.request!.paymentId && observed.payment)
      next = this.applyPayment(next, observed.payment);
    if (next.request!.state !== 'pending') delete next.pendingAction;
    if (observed.recovery) next = this.applyRecovery(next, observed.recovery);
    return next;
  }
  /**
   * Reads upstream outside any lock, then takes the invoice lock only to compare-and-write a changed state.
   * A concurrent writer causes a bounded retry; persistent contention falls back to the serialized path.
   */
  private async refresh(
    context: Context,
    snapshot: InvoiceRecord,
  ): Promise<LiveInvoice> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const next = this.apply(snapshot, await this.observe(context, snapshot));
      if (canonical(next) === canonical(snapshot))
        return this.projectWithRecovery(snapshot);
      const changed = await this.store.exclusive(snapshot.id, async () => {
        const latest = await this.require(snapshot.id, context);
        if (canonical(latest) !== canonical(snapshot)) return latest;
        await this.store.replace(next);
        return undefined;
      });
      if (!changed) return this.projectWithRecovery(next);
      snapshot = changed;
    }
    return this.store.exclusive(snapshot.id, async () =>
      this.withRecovery(
        context,
        await this.reconcile(context, await this.require(snapshot.id, context)),
      ),
    );
  }

  /** Only the exact payer can initiate fresh signing of the authoritative resulting payment. */
  async signingPayment(context: Context, id: string) {
    const invoice = await this.readCurrent(context, id);
    if (invoice.payerId !== context.session.accountHolderId)
      throw new ForbiddenException(
        'Only the named payer can authorize this payment',
      );
    if (!invoice.payment || !canContinueLivePayment(invoice.payment))
      throw new ConflictException(
        'Refresh the resulting payment; it is not ready for signing',
      );
    const [wallet, action] = await Promise.all([
      context.resources.self.walletReadiness(),
      context.resources.self.actionReadiness(),
    ]);
    if (
      !action.action_authorization_enabled ||
      !isWalletReadyOnChain(
        wallet,
        invoice.payment.senderWalletId,
        invoice.asset.chainRef,
      ) ||
      !wallet.wallets.some(
        (wallet) =>
          wallet.tenant_id === this.settings.tenantId &&
          wallet.id === invoice.payment!.senderWalletId &&
          wallet.account_holder_id === context.session.accountHolderId &&
          wallet.chain_id === invoice.asset.chainId &&
          wallet.chain.ref === invoice.asset.chainRef &&
          wallet.address.toLowerCase() ===
            invoice.payment!.senderAddress.toLowerCase() &&
          wallet.state === 'active',
      )
    )
      throw new ConflictException(
        'Current payer wallet and fresh-action readiness must match the exact resulting payment',
      );
    return invoice.payment.id;
  }
  private async reconcile(context: Context, record: InvoiceRecord) {
    if (!record.request) return record;
    record = this.applyRequest(
      record,
      await context.resources.paymentRequests.retrieve(record.request!.id),
    );
    if (record.request!.paymentId)
      record = this.applyPayment(
        record,
        await context.resources.payments.retrieve(record.request!.paymentId),
      );
    if (record.request!.state !== 'pending') delete record.pendingAction;
    await this.store.replace(record);
    return record;
  }
  private applyRequest(
    record: InvoiceRecord,
    request: RequestResource,
  ): InvoiceRecord {
    if (
      !request.id ||
      !request.state ||
      request.requester_id !== record.requesterId ||
      request.payer_id !== record.payerId ||
      request.token_deployment_id !== record.asset.id ||
      request.memo !== record.memo ||
      !request.amount ||
      parseResourceUnits(request.amount, record.asset.decimals).toString() !==
        record.units ||
      (record.request && record.request!.id !== request.id)
    )
      throw new ForbiddenException(
        'Authoritative request binding differs from the reviewed invoice',
      );
    if (
      record.request?.paymentId &&
      record.request.paymentId !== request.spawned_txn_id
    )
      throw new ConflictException('The resulting payment binding changed');
    return {
      ...record,
      phase: 'issued',
      request: {
        id: request.id,
        state: liveInvoiceSchema.shape.request
          .unwrap()
          .shape.state.parse(request.state),
        paymentId: request.spawned_txn_id ?? null,
      },
      updatedAt: new Date().toISOString(),
    };
  }
  private applyPayment(
    record: InvoiceRecord,
    payment: PaymentResource,
  ): InvoiceRecord {
    if (
      payment.id !== record.request?.paymentId ||
      payment.tenant_id !== this.settings.tenantId ||
      payment.from_account_holder_id !== record.payerId ||
      payment.to_account_holder_id !== record.requesterId ||
      payment.token_deployment_id !== record.asset.id ||
      payment.chain_id !== record.asset.chainId ||
      payment.chain.ref !== record.asset.chainRef ||
      (record.senderWalletId &&
        payment.from_wallet_id !== record.senderWalletId) ||
      (record.senderAddress &&
        payment.from_wallet_address.toLowerCase() !==
          record.senderAddress.toLowerCase()) ||
      !record.receivingWallet ||
      payment.to_address.toLowerCase() !==
        record.receivingWallet.address.toLowerCase() ||
      (payment.to_wallet_id !== null &&
        payment.to_wallet_id !== record.receivingWallet.id) ||
      parseResourceUnits(
        payment.gross_amount,
        record.asset.decimals,
      ).toString() !== record.units
    )
      throw new ForbiddenException(
        'Resulting payment differs from the named payer and immutable invoice',
      );
    return {
      ...record,
      payment: {
        id: payment.id,
        status: payment.status,
        senderWalletId: payment.from_wallet_id,
        senderAddress: payment.from_wallet_address,
        receiverAddress: payment.to_address,
        grossAmount: payment.gross_amount,
        netAmount: payment.net_amount,
        fees: payment.fee_snapshot.map((fee) => ({
          amount: fee.computed_amount ?? null,
          basis: fee.basis ?? null,
        })),
        transaction: payment.tx_ref,
        finalizedAt: payment.finalized_at,
        failure: paymentFailure(payment),
      },
      updatedAt: new Date().toISOString(),
    };
  }
  private total(input: LiveDraftInput, decimals: number) {
    try {
      const total = input.lines.reduce((sum, line) => {
        parseUnits(line.quantity, 6);
        return sum + parseUnits(line.lineTotal, decimals);
      }, 0n);
      parseUnits(formatUnits(total, decimals), decimals);
      return total;
    } catch {
      throw new BadRequestException(
        'Use positive decimal quantities and exact catalog precision for every fixed line total',
      );
    }
  }
  private async require(id: string, context: Context) {
    const record = await this.store.get(id);
    if (!record) throw new NotFoundException('Invoice not found');
    this.assertParty(record, context);
    return record;
  }
  /** Participation only: the member is the requester, or the named payer of an issued invoice. */
  private assertVisible(record: InvoiceRecord, context: Context) {
    if (
      ![record.requesterId, record.payerId].includes(
        context.session.accountHolderId,
      ) ||
      (record.phase === 'draft' &&
        record.requesterId !== context.session.accountHolderId)
    )
      throw new NotFoundException('Invoice not found');
  }
  /**
   * Compares the viewer's own stored binding with the current one. A payer who has not yet acted has no
   * binding of their own and follows the current connection, as before. Equivalence is never inferred:
   * `retired` needs an exact environment match inside the stored binding, and nothing is re-pointed.
   */
  private standing(record: InvoiceRecord, context: Context): Standing {
    const environment = financialEnvironment(this.settings);
    if (!sameFinancialEnvironment(record.environment, environment))
      return 'foreign';
    const own =
      record.requesterId === context.session.accountHolderId
        ? record.requesterBinding
        : record.payerBinding;
    if (!own)
      return record.requesterId === context.session.accountHolderId
        ? 'foreign'
        : 'current';
    return bindingStanding(
      own,
      financialContext(this.settings, context.binding.settings),
    );
  }
  /** Every mutation and authoritative read: only a current-connection record proceeds. */
  private assertParty(record: InvoiceRecord, context: Context) {
    this.assertVisible(record, context);
    const standing = this.standing(record, context);
    if (standing === 'foreign')
      throw new ConflictException(FOREIGN_RECORD_MESSAGE);
    if (standing === 'retired')
      throw new ConflictException(RETIRED_CONNECTION_MESSAGE);
  }
  private assertRequester(record: InvoiceRecord, context: Context) {
    if (record.requesterId !== context.session.accountHolderId)
      throw new ForbiddenException(
        'Only the requester can change this invoice',
      );
  }
  private project(
    record: InvoiceRecord,
    connection: LiveInvoice['connection'] = 'current',
  ): LiveInvoice {
    const {
      environment: _environment,
      requesterBinding: _requesterBinding,
      payerBinding: _payerBinding,
      issueReplayUntil: _issueReplayUntil,
      actionReplayUntil: _actionReplayUntil,
      inputDigest: _inputDigest,
      issueKey: _issueKey,
      memo: _memo,
      actionKeys: _actionKeys,
      pendingAction: _pendingAction,
      paymentCancellation: _paymentCancellation,
      senderWalletId: _senderWalletId,
      senderAddress: _senderAddress,
      lastRecovery: _lastRecovery,
      expiresAt: _expiresAt,
      ...safe
    } = record;
    return liveInvoiceSchema.parse({ ...safe, connection });
  }
}
