import { describe, it, expect } from 'vitest';
import { InvoiceService } from '../../apps/api/src/invoices/invoicing.service.js';
const draft = {
  reference: 'INV-001',
  description: 'Workshop',
  payer: 'alice' as const,
  lines: [{ description: 'Fixed total', quantity: '1.5', total: '25.123456' }],
};
describe('T03–T09 synthetic invoice invariants', () => {
  it('freezes issued revisions, separates approval from signing, deduplicates retries and creates one immutable receipt only after confirmation', () => {
    let now = Date.now();
    const s = new InvoiceService(() => now);
    const i = s.create('merchant', draft, 'create-invoice-attempt');
    expect(s.create('merchant', draft, 'create-invoice-attempt').id).toBe(i.id);
    expect(() => s.detail('alice', i.id)).toThrow('not found');
    const revised = s.edit('merchant', i.id, {
      ...draft,
      description: 'Revised',
    });
    expect(revised.revision).toBe(2);
    const issued = s.issue('merchant', i.id, 'issue-invoice-attempt');
    expect(s.issue('merchant', i.id, 'issue-invoice-attempt').requestId).toBe(
      issued.requestId,
    );
    expect(() => s.edit('merchant', i.id, draft)).toThrow('immutable');
    expect(() => s.approve('bob', i.id, 'approve-payer-attempt')).toThrow(
      'not found',
    );
    expect(() => s.detail('otherBusiness', i.id)).toThrow('not found');
    const approved = s.approve('alice', i.id, 'approve-payer-attempt');
    expect(approved.paymentState).toBe('pending_signing');
    expect(s.approve('alice', i.id, 'approve-payer-attempt').paymentId).toBe(
      approved.paymentId,
    );
    expect(() => s.receipt('merchant', i.id)).toThrow('confirmed');
    expect(() =>
      s.authorize(
        'alice',
        i.id,
        { digest: 'changed', scenario: 'confirmed' },
        'auth-payer-attempt',
      ),
    ).toThrow('changed');
    s.authorize(
      'alice',
      i.id,
      { digest: approved.digest!, scenario: 'confirmed' },
      'auth-payer-attempt',
    );
    expect(s.detail('alice', i.id).state).toBe('awaiting_payment');
    now += 501;
    const receipt = s.receipt('alice', i.id);
    expect(s.receipt('merchant', i.id)).toEqual(receipt);
    expect(receipt.amount).toBe('25.123456');
    expect(s.snapshot('merchant').balance).toBe('25.123456');
    expect(s.snapshot('alice').balance).toBe('74.626544');
    s.authorize(
      'alice',
      i.id,
      { digest: approved.digest!, scenario: 'confirmed' },
      'auth-payer-attempt',
    );
    expect(s.receipt('alice', i.id).id).toBe(receipt.id);
  });
  it.each(['review', 'blocked', 'failed', 'unknown'] as const)(
    '%s cannot mark an invoice paid or produce a receipt',
    (scenario) => {
      let now = Date.now();
      const s = new InvoiceService(() => now),
        i = s.create('merchant', draft, 'create-invoice-attempt');
      s.issue('merchant', i.id, 'issue-invoice-attempt');
      const a = s.approve('alice', i.id, 'approve-payer-attempt');
      s.authorize(
        'alice',
        i.id,
        { digest: a.digest!, scenario },
        'auth-payer-attempt',
      );
      now += 501;
      expect(s.detail('merchant', i.id).paymentState).toBe(scenario);
      expect(() => s.receipt('alice', i.id)).toThrow('confirmed');
      expect(s.snapshot('merchant').balance).toBe('0.000000');
    },
  );
  it('enforces per-business references, amount precision, roles and changed-input idempotency conflicts', () => {
    const s = new InvoiceService();
    const i = s.create('merchant', draft, 'create-invoice-attempt');
    expect(() =>
      s.create(
        'merchant',
        { ...draft, description: 'changed' },
        'create-invoice-attempt',
      ),
    ).toThrow('different');
    expect(() => s.create('merchant', draft, 'other-create-attempt')).toThrow(
      'reference',
    );
    expect(
      s.create('otherBusiness', draft, 'other-create-attempt').id,
    ).not.toBe(i.id);
    expect(() => s.create('alice', draft, 'payer-create-attempt')).toThrow(
      'Business',
    );
    expect(() =>
      s.create(
        'merchant',
        {
          ...draft,
          reference: 'INV-002',
          lines: [{ description: 'x', quantity: '1', total: '1.0000001' }],
        },
        'invalid-create-attempt',
      ),
    ).toThrow('decimal');
  });
  it('cancellation and decline cannot overtake approved payment state', () => {
    const s = new InvoiceService(),
      i = s.create('merchant', draft, 'create-invoice-attempt');
    s.issue('merchant', i.id, 'issue-invoice-attempt');
    s.approve('alice', i.id, 'approve-payer-attempt');
    expect(() => s.cancel('merchant', i.id)).toThrow('cannot');
    expect(() => s.decline('alice', i.id)).toThrow('cannot');
  });
  it('expired payer intent cannot be used and funding retries are capped and member-bound', () => {
    let now = Date.now();
    const s = new InvoiceService(() => now),
      i = s.create('merchant', draft, 'create-invoice-attempt');
    s.issue('merchant', i.id, 'issue-invoice-attempt');
    const a = s.approve('alice', i.id, 'approve-payer-attempt');
    now += 300001;
    expect(() =>
      s.authorize(
        'alice',
        i.id,
        { digest: a.digest!, scenario: 'confirmed' },
        'auth-payer-attempt',
      ),
    ).toThrow('expired');
    s.fund('alice', '100', 'fund-payer-attempt');
    s.fund('alice', '100.0', 'fund-payer-attempt');
    expect(s.snapshot('alice').balance).toBe('200.000000');
    expect(() => s.fund('merchant', '10', 'fund-business-attempt')).toThrow(
      'Payer',
    );
    expect(() => s.fund('bob', '1001', 'fund-cap-attempt-1')).toThrow('cap');
  });
});
