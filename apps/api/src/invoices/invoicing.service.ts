import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  actorProfiles,
  type Actor,
  type Invoice,
  type receiptSchema,
  type draftSchema,
  type authorizeSchema,
} from '@starter/contracts';
import type { z } from 'zod';
import { parseUnits, formatUnits } from '../payments/amount.js';
import { PreviewAttempts } from '../preview/attempts.js';

type Draft = z.infer<typeof draftSchema>;
type Receipt = z.infer<typeof receiptSchema>;
type Record = Invoice & {
  owner: Actor;
  readyAt: number;
  scenario: z.infer<typeof authorizeSchema>['scenario'];
};
const fee = 250_000n;
/** Owns only synthetic invoice/request/payment state. This is not an XKOVA API adapter or ledger. */
export class InvoiceService {
  private invoices = new Map<string, Record>();
  private receipts = new Map<string, Receipt>();
  private attempts = new PreviewAttempts();
  private balances = new Map<Actor, bigint>([
    ['alice', 100_000_000n],
    ['bob', 50_000_000n],
    ['merchant', 0n],
    ['otherBusiness', 0n],
  ]);
  private funding = new Map<Actor, bigint>();
  constructor(private readonly now: () => number = Date.now) {}
  /** Returns only invoices where the server-resolved actor is the issuer or designated payer. */
  snapshot(actor: Actor) {
    this.reconcile();
    return {
      actor,
      pending: [...this.invoices.values()].some(
        (i) => this.visible(actor, i) && i.paymentState === 'pending',
      ),
      invoices: [...this.invoices.values()]
        .filter((i) => this.visible(actor, i))
        .reverse()
        .map((i) => this.project(i)),
      balance: formatUnits(this.balances.get(actor)!),
      available: formatUnits(this.available(actor)),
    };
  }
  /** Creates a business-scoped unique draft. Line totals are fixed, quantity-inclusive decimal strings. */
  create(actor: Actor, input: Draft, key: string): Invoice {
    this.business(actor);
    const total = this.total(input);
    const id = this.attempts.run(
      actor,
      key,
      JSON.stringify(['draft', input]),
      () => {
        if (
          [...this.invoices.values()].some(
            (i) => i.owner === actor && i.reference === input.reference,
          )
        )
          throw new ConflictException(
            'Invoice reference already exists for this business',
          );
        const id = randomUUID();
        this.invoices.set(id, {
          ...structuredClone(input),
          id,
          business: actorProfiles[actor].label,
          owner: actor,
          revision: 1,
          total: formatUnits(total),
          fee: formatUnits(fee),
          asset: 'DEMO_USDC',
          network: 'Preview network',
          state: 'draft',
          paymentState: 'none',
          requestId: null,
          paymentId: null,
          digest: null,
          expiresAt: null,
          receiptId: null,
          readyAt: 0,
          scenario: 'confirmed',
        });
        return id;
      },
    );
    return this.detail(actor, id);
  }
  /** Draft edits are allowed only before issue and always increment the revision. */
  edit(actor: Actor, id: string, input: Omit<Draft, 'reference'>) {
    const invoice = this.owned(actor, id);
    if (invoice.state !== 'draft')
      throw new ConflictException('Issued invoices are immutable');
    const total = this.total(input);
    Object.assign(invoice, structuredClone(input), {
      total: formatUnits(total),
      revision: invoice.revision + 1,
    });
    return this.project(invoice);
  }
  /** Issues exactly one synthetic request for a frozen draft revision. */
  issue(actor: Actor, id: string, key: string) {
    const invoice = this.owned(actor, id);
    this.attempts.run(actor, key, `issue:${id}:${invoice.revision}`, () => {
      if (invoice.state !== 'draft')
        throw new ConflictException('Invoice already issued');
      invoice.requestId = randomUUID();
      invoice.state = 'requested';
      return invoice.requestId;
    });
    return this.project(invoice);
  }
  /** Approval creates one payer-side synthetic payment; it does not sign or settle it. */
  approve(actor: Actor, id: string, key: string) {
    const invoice = this.payer(actor, id);
    this.attempts.run(actor, key, `approve:${id}`, () => {
      if (invoice.state !== 'requested')
        throw new ConflictException('Request is no longer awaiting approval');
      invoice.paymentId = randomUUID();
      invoice.state = 'awaiting_payment';
      invoice.paymentState = 'pending_signing';
      invoice.expiresAt = this.now() + 300_000;
      invoice.digest = createHash('sha256')
        .update(
          JSON.stringify([
            invoice.id,
            invoice.revision,
            invoice.requestId,
            invoice.paymentId,
            invoice.owner,
            invoice.payer,
            invoice.total,
            invoice.fee,
            invoice.asset,
            invoice.network,
            invoice.expiresAt,
          ]),
        )
        .digest('hex');
      return invoice.paymentId;
    });
    return this.project(invoice);
  }
  /** Simulates exact payer authorization; a changed/expired intent or insufficient funds remains blocked. */
  authorize(
    actor: Actor,
    id: string,
    input: z.infer<typeof authorizeSchema>,
    key: string,
  ) {
    const invoice = this.payer(actor, id);
    this.attempts.run(
      actor,
      key,
      JSON.stringify(['authorize', id, input]),
      () => {
        if (invoice.paymentState !== 'pending_signing')
          throw new ConflictException('Payment is not awaiting authorization');
        if (input.digest !== invoice.digest)
          throw new ConflictException('Reviewed intent changed');
        if (!invoice.expiresAt || invoice.expiresAt <= this.now())
          throw new ConflictException('Payment review expired');
        if (parseUnits(invoice.total) + fee > this.available(actor))
          throw new BadRequestException('Insufficient preview funds');
        invoice.paymentState = 'pending';
        invoice.scenario = input.scenario;
        invoice.readyAt = this.now() + 500;
        return invoice.paymentId!;
      },
    );
    return this.project(invoice);
  }
  /** Exact payer may decline before approval; the business may cancel only that same outstanding request. */
  decline(actor: Actor, id: string) {
    const invoice = this.payer(actor, id);
    if (invoice.state !== 'requested')
      throw new ConflictException('Request cannot be declined in this state');
    invoice.state = 'declined';
    return this.project(invoice);
  }
  /** Cancellation never overrides an approved or ambiguous payment. */
  cancel(actor: Actor, id: string) {
    const invoice = this.owned(actor, id);
    if (!['draft', 'requested'].includes(invoice.state))
      throw new ConflictException('Approved requests cannot be cancelled here');
    invoice.state = 'cancelled';
    return this.project(invoice);
  }
  /** Credits capped fixture funds to the current payer only, idempotently; no fiat or chain operation occurs. */
  fund(actor: Actor, amountText: string, key: string) {
    if (actorProfiles[actor].role !== 'payer')
      throw new ForbiddenException('Payer role required');
    const units = this.units(amountText);
    if (units > 1_000_000_000n)
      throw new BadRequestException('Funding cap is 1000 DEMO_USDC');
    this.attempts.run(actor, key, `fund:${units}`, () => {
      if ((this.funding.get(actor) ?? 0n) + units > 10_000_000_000n)
        throw new BadRequestException(
          'Preview run funding allowance exhausted',
        );
      this.funding.set(actor, (this.funding.get(actor) ?? 0n) + units);
      this.balances.set(actor, this.balances.get(actor)! + units);
      return randomUUID();
    });
  }
  /** Detail IDs never grant access to another business or payer's invoice. */
  detail(actor: Actor, id: string) {
    this.reconcile();
    const invoice = this.invoices.get(id);
    if (!invoice || !this.visible(actor, invoice))
      throw new NotFoundException('Invoice not found');
    return this.project(invoice);
  }
  /** A printable receipt exists only after this fixture's matching synthetic confirmation, and is immutable. */
  receipt(actor: Actor, id: string) {
    const invoice = this.detail(actor, id);
    if (!invoice.receiptId)
      throw new ConflictException(
        'A confirmed payment is required for a receipt',
      );
    return structuredClone(this.receipts.get(invoice.receiptId)!);
  }
  private reconcile() {
    for (const i of this.invoices.values()) {
      if (i.paymentState !== 'pending' || i.readyAt > this.now()) continue;
      i.paymentState = i.scenario;
      if (i.paymentState !== 'confirmed') continue;
      this.balances.set(
        i.payer,
        this.balances.get(i.payer)! - parseUnits(i.total) - fee,
      );
      this.balances.set(
        i.owner,
        this.balances.get(i.owner)! + parseUnits(i.total),
      );
      i.state = 'paid';
      if (!i.receiptId) {
        i.receiptId = randomUUID();
        this.receipts.set(i.receiptId, {
          id: i.receiptId,
          invoiceId: i.id,
          reference: i.reference,
          payer: actorProfiles[i.payer].label,
          business: i.business,
          amount: i.total,
          asset: i.asset,
          network: i.network,
          confirmedAt: new Date(this.now()).toISOString(),
          synthetic: true,
        });
      }
    }
  }
  private total(input: Pick<Draft, 'lines'>) {
    let sum = 0n;
    for (const line of input.lines) {
      this.units(line.quantity);
      sum += this.units(line.total);
    }
    if (sum > 1_000_000_000_000n)
      throw new BadRequestException('Invoice exceeds preview limit');
    return sum;
  }
  private units(value: string) {
    try {
      return parseUnits(value);
    } catch {
      throw new BadRequestException(
        'Use a positive decimal with at most six places',
      );
    }
  }
  private available(actor: Actor) {
    let held = 0n;
    for (const i of this.invoices.values())
      if (
        i.payer === actor &&
        ['pending', 'review', 'unknown'].includes(i.paymentState)
      )
        held += parseUnits(i.total) + fee;
    return this.balances.get(actor)! - held;
  }
  private business(actor: Actor) {
    if (actorProfiles[actor].role !== 'business')
      throw new ForbiddenException('Business role required');
  }
  private visible(actor: Actor, i: Record) {
    return i.owner === actor || (i.payer === actor && i.state !== 'draft');
  }
  private owned(actor: Actor, id: string) {
    this.business(actor);
    const invoice = this.invoices.get(id);
    if (!invoice || invoice.owner !== actor)
      throw new NotFoundException('Invoice not found');
    return invoice;
  }
  private payer(actor: Actor, id: string) {
    const invoice = this.invoices.get(id);
    if (!invoice || invoice.payer !== actor || invoice.state === 'draft')
      throw new NotFoundException('Invoice not found');
    return invoice;
  }
  private project({
    owner: _owner,
    readyAt: _readyAt,
    scenario: _scenario,
    ...safe
  }: Record): Invoice {
    return structuredClone(safe);
  }
}
