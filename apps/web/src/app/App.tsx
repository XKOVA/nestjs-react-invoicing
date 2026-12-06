import { useRef, useState } from 'react';
import {
  snapshotSchema,
  receiptSchema,
  type Invoice,
} from '@starter/contracts';
import { useWorkspace } from './useWorkspace.js';
import { useDemoTour } from '../components/DemoTour.js';
import { invoiceTour } from './tour.js';
import { Shell } from '../components/Shell.js';
import { request } from '../api/client.js';
import {
  AmountField,
  ConfirmDialog,
  DemoScenarios,
  JourneyGuide,
  JourneyProgress,
  StatusHelp,
  TechnicalDetails,
  statusLabel,
  focusSection,
} from '../components/Experience.js';
import { amountError, displayAmount } from '../components/amount.js';
import { invoiceJourney } from './journey.js';
import {
  useResultNotifications,
  useNotifications,
  InformationDialog,
} from '../components/Notifications.js';

/** Business-to-payer preview; request approval, simulated authorization and receipt remain distinct steps. */
export function App() {
  const w = useWorkspace(snapshotSchema),
    [selected, setSelected] = useState(''),
    [editingId, setEditingId] = useState(''),
    [confirmation, setConfirmation] = useState<{
      kind: 'cancel' | 'decline';
      id: string;
      reference: string;
    }>(),
    [reference, setReference] = useState('INV-001'),
    [description, setDescription] = useState('Integration workshop'),
    [payer, setPayer] = useState<'alice' | 'bob'>('alice'),
    [total, setTotal] = useState('25'),
    [fund, setFund] = useState('100'),
    [scenario, setScenario] = useState('confirmed'),
    [receipt, setReceipt] = useState<ReturnType<typeof receiptSchema.parse>>(),
    [receiptBusy, setReceiptBusy] = useState(false);
  const { notify, error: notifyError, dismiss } = useNotifications();
  const receiptGeneration = useRef(0);
  const descriptionField = useRef<HTMLInputElement>(null);
  useResultNotifications(
    (w.snapshot?.invoices ?? [])
      .filter((item) => item.paymentId)
      .map((item) => ({
        key: `invoice:${item.id}`,
        status: item.paymentState,
        noun: 'Payment',
        detail: `${item.reference} · ${item.total} DEMO_USDC · ${item.description}. Only this saved invoice’s state determines payment or receipt availability.`,
      })),
    w.snapshot?.actor,
  );
  const invoice =
    w.snapshot?.invoices.find((i) => i.id === selected) ??
    w.snapshot?.invoices[0];
  const business = w.session.signedIn && w.session.role === 'business';
  const editingInvoice = w.snapshot?.invoices.find((i) => i.id === editingId);
  const draft = {
    reference,
    description,
    payer,
    lines: editingInvoice
      ? editingInvoice.lines.map((line, index) =>
          index === 0 ? { ...line, total } : line,
        )
      : [{ description, quantity: '1', total }],
  };
  function newInvoice() {
    const used = new Set(w.snapshot?.invoices.map((i) => i.reference));
    let number = 1;
    while (used.has(`INV-${String(number).padStart(3, '0')}`)) number++;
    setEditingId('');
    setReference(`INV-${String(number).padStart(3, '0')}`);
    setDescription('Integration workshop');
    setTotal('25');
    setPayer('alice');
    focusSection('invoice-form');
  }
  const journey = w.snapshot
    ? invoiceJourney(w.snapshot, invoice, business)
    : undefined;
  function nextStep() {
    if (!journey) return;
    if (journey.actor) {
      receiptGeneration.current++;
      setReceiptBusy(false);
      setReceipt(undefined);
      setEditingId('');
      void w.act('/preview/login', { actor: journey.actor }).then((saved) => {
        if (saved) focusSection('workspace-start');
      });
    } else if (journey.target === 'receipt' && invoice) {
      void showReceipt(invoice);
    } else if (journey.target === 'new-invoice') newInvoice();
    else if (journey.target === 'refresh') w.refresh();
    else focusSection(journey.target ?? 'invoice-form');
  }
  async function showReceipt(i: Invoice) {
    if (receiptBusy) return;
    setReceiptBusy(true);
    dismiss('receipt-error');
    const generation = receiptGeneration.current;
    const notice = notify({
      kind: 'pending',
      title: 'Loading Receipt',
      message: 'Checking the saved, authorized receipt.',
      key: 'receipt-load',
    });
    try {
      const result = await request(`/invoices/${i.id}/receipt`, receiptSchema);
      if (generation !== receiptGeneration.current) return;
      setReceipt(result);
      dismiss(notice);
    } catch (e) {
      if (generation === receiptGeneration.current) {
        dismiss(notice);
        notifyError(e, 'receipt-error');
      }
    } finally {
      if (generation === receiptGeneration.current) setReceiptBusy(false);
    }
  }
  useDemoTour(
    invoiceTour(w.snapshot, invoice, business, journey, !!receipt),
    w.busy || w.loading || receiptBusy,
  );
  return (
    <Shell
      {...w}
      title="Stablecoin Invoicing"
      subtitle="Draft an invoice, request payment and follow it to a synthetic receipt."
      onAction={async (path, body) => {
        receiptGeneration.current++;
        setReceiptBusy(false);
        setReceipt(undefined);
        setEditingId('');
        return w.act(path, body);
      }}
      onRefresh={w.refresh}
    >
      {w.snapshot && (
        <>
          {journey && <JourneyProgress journey={journey} />}
          <div className="stats">
            <section className="card balance">
              <p className="eyebrow">YOUR FIXTURE BALANCE</p>
              <div className="balance-value">
                {displayAmount(w.snapshot.balance)}
                <small>DEMO_USDC</small>
              </div>
              <p className="muted">
                Available {displayAmount(w.snapshot.available)} · Preview
                network
              </p>
            </section>
            <section className="card">
              <p className="eyebrow">INVOICE LIFECYCLE</p>
              <h2>Request ≠ Payment ≠ Receipt</h2>
              <p className="muted">
                Only matching synthetic confirmation produces a receipt. There
                is no real signing or settlement.
              </p>
            </section>
          </div>
          <div className="two-col">
            <section className="card">
              <h2>
                {business
                  ? editingId
                    ? `Edit ${reference}`
                    : 'Create an Invoice'
                  : 'Add Test Funds'}
              </h2>
              {business ? (
                <form
                  id="invoice-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void w
                      .act(
                        editingId
                          ? `/business/invoices/${editingId}/edit`
                          : '/business/invoices',
                        editingId
                          ? { description, payer, lines: draft.lines }
                          : draft,
                      )
                      .then((saved) => {
                        if (saved) {
                          setEditingId('');
                          setSelected(editingId);
                          focusSection('invoice-detail');
                        }
                      });
                  }}
                >
                  <label htmlFor="reference">Invoice reference</label>
                  <input
                    id="reference"
                    readOnly={!!editingId}
                    pattern="[A-Z0-9][A-Z0-9-]{2,30}"
                    aria-describedby="reference-help"
                    value={reference}
                    onChange={(e) => setReference(e.target.value.toUpperCase())}
                    required
                    maxLength={31}
                  />
                  <p className="field-hint" id="reference-help">
                    Use a unique reference, such as INV-001. Letters, numbers
                    and hyphens only; issued revisions cannot be edited.
                  </p>
                  <label htmlFor="description">Description</label>
                  <input
                    id="description"
                    ref={descriptionField}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    required
                    maxLength={100}
                  />
                  <label htmlFor="payer">Designated payer</label>
                  <select
                    id="payer"
                    value={payer}
                    onChange={(e) =>
                      setPayer(e.target.value as 'alice' | 'bob')
                    }
                  >
                    <option value="alice">Alice</option>
                    <option value="bob">Bob</option>
                  </select>
                  <AmountField
                    id="line-total"
                    label="Fixed line total, including all units"
                    value={total}
                    onChange={setTotal}
                    hint={`The total for the first line, including quantity ${editingInvoice?.lines[0]?.quantity ?? '1'}. No hidden tax or unit-price calculation.`}
                  />
                  <p className="muted">
                    Quantity {editingInvoice?.lines[0]?.quantity ?? '1'} ·
                    DEMO_USDC · no tax, discounts, exchange or partial payments.
                    {editingInvoice &&
                      editingInvoice.lines.length > 1 &&
                      ' Additional saved lines are preserved; this field edits only the first line.'}
                  </p>
                  <button disabled={w.busy || !!amountError(total)}>
                    {w.busy
                      ? 'Saving…'
                      : editingId
                        ? 'Save Changes'
                        : 'Save Draft'}
                  </button>
                  {w.snapshot.invoices.length > 0 && (
                    <button
                      type="button"
                      className="quiet"
                      disabled={w.busy}
                      onClick={newInvoice}
                    >
                      Start Another Invoice
                    </button>
                  )}
                </form>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void w.act('/member/funding', { amount: fund });
                  }}
                >
                  <p className="muted">
                    Your synthetic wallet is independent of the wallet starter.
                    Credits are immediate fixture changes, capped at 1,000 per
                    request.
                  </p>
                  <AmountField
                    id="funding"
                    label="Test funding amount"
                    value={fund}
                    onChange={setFund}
                    hint="Add up to 1,000 DEMO_USDC per request. These are instant preview credits."
                  />
                  <button disabled={w.busy || !!amountError(fund)}>
                    Add Synthetic Funds
                  </button>
                </form>
              )}
            </section>
            <section className="card">
              <h2>{business ? 'Business Invoices' : 'Your Payer Inbox'}</h2>
              {!w.snapshot.invoices.length ? (
                <p className="empty">No authorized invoices yet.</p>
              ) : (
                <div className="entity-list">
                  {w.snapshot.invoices.map((i) => (
                    <button
                      className="entity-row"
                      aria-pressed={i.id === invoice?.id}
                      key={i.id}
                      onClick={() => {
                        receiptGeneration.current++;
                        dismiss('receipt-load');
                        setReceiptBusy(false);
                        setSelected(i.id);
                        setReceipt(undefined);

                        focusSection('invoice-detail');
                      }}
                    >
                      <span>
                        <strong>{i.reference}</strong>
                        <small>
                          {i.business} → {i.payer} · Revision {i.revision}
                        </small>
                      </span>
                      <span>
                        {i.total}
                        <small>{i.state}</small>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
          {invoice && (
            <section className="card" id="invoice-detail">
              <p className="eyebrow">AUTHORIZED INVOICE DETAIL</p>
              <h2>
                {invoice.reference} · {invoice.description}
              </h2>
              <InvoiceDetails invoice={invoice} />
              <StatusHelp status={invoice.paymentState} noun="Payment" />
              <div className="actions">
                {business && invoice.state === 'draft' && (
                  <>
                    <button
                      data-tour-id="issue-request"
                      disabled={w.busy}
                      onClick={() =>
                        void w.act(`/business/invoices/${invoice.id}/issue`)
                      }
                    >
                      Issue Payment Request
                    </button>
                    <button
                      className="secondary"
                      disabled={w.busy}
                      onClick={() => {
                        setEditingId(invoice.id);
                        setReference(invoice.reference);
                        setDescription(invoice.description);
                        setPayer(invoice.payer);
                        setTotal(invoice.lines[0]?.total ?? invoice.total);
                        descriptionField.current?.focus();
                      }}
                    >
                      Edit Draft
                    </button>
                  </>
                )}
                {business && ['draft', 'requested'].includes(invoice.state) && (
                  <button
                    className="secondary"
                    disabled={w.busy}
                    onClick={() =>
                      setConfirmation({
                        kind: 'cancel',
                        id: invoice.id,
                        reference: invoice.reference,
                      })
                    }
                  >
                    Cancel Invoice
                  </button>
                )}
                {!business && invoice.state === 'requested' && (
                  <>
                    <button
                      data-tour-id="approve-request"
                      disabled={w.busy}
                      onClick={() =>
                        void w.act(`/member/invoices/${invoice.id}/approve`)
                      }
                    >
                      Approve Request
                    </button>
                    <button
                      className="secondary"
                      disabled={w.busy}
                      onClick={() =>
                        setConfirmation({
                          kind: 'decline',
                          id: invoice.id,
                          reference: invoice.reference,
                        })
                      }
                    >
                      Decline Request
                    </button>
                  </>
                )}
              </div>
              {!business && invoice.paymentState === 'pending_signing' && (
                <>
                  <p className="notice">
                    Request approval created a payment. This separate preview
                    step simulates payer authorization; it produces no real
                    proof or signature.
                  </p>
                  <DemoScenarios>
                    <label htmlFor="outcome">Synthetic payment outcome</label>
                    <select
                      id="outcome"
                      value={scenario}
                      onChange={(e) => setScenario(e.target.value)}
                    >
                      {[
                        'confirmed',
                        'review',
                        'blocked',
                        'failed',
                        'unknown',
                      ].map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>
                  </DemoScenarios>
                  <button
                    data-tour-id="authorize-payment"
                    disabled={w.busy}
                    onClick={() =>
                      void w.act(`/preview/invoices/${invoice.id}/authorize`, {
                        digest: invoice.digest,
                        scenario,
                      })
                    }
                  >
                    Simulate Payer Authorization
                  </button>
                </>
              )}
              {invoice.state === 'paid' && (
                <button
                  className="secondary"
                  data-tour-id="view-receipt"
                  disabled={receiptBusy}
                  onClick={() => void showReceipt(invoice)}
                >
                  View Printable Receipt
                </button>
              )}
            </section>
          )}
          {receipt && (
            <InformationDialog
              open={true}
              title="Payment Receipt"
              className="receipt-dialog"
              onClose={() => setReceipt(undefined)}
            >
              <section className="card receipt" id="receipt">
                <p className="eyebrow">SYNTHETIC RECEIPT · NO REAL FUNDS</p>
                <h3>Confirmed Receipt</h3>
                <dl>
                  <dt>Invoice</dt>
                  <dd>{receipt.reference}</dd>
                  <dt>Paid by</dt>
                  <dd>{receipt.payer}</dd>
                  <dt>Business</dt>
                  <dd>{receipt.business}</dd>
                  <dt>Amount</dt>
                  <dd>
                    {receipt.amount} {receipt.asset}
                  </dd>
                  <dt>Network</dt>
                  <dd>{receipt.network}</dd>
                  <dt>Fixture confirmation</dt>
                  <dd>{new Date(receipt.confirmedAt).toLocaleString()}</dd>
                </dl>
                <p className="intent">Receipt {receipt.id}</p>
                <button
                  data-tour-id="print-receipt"
                  onClick={() => window.print()}
                >
                  Print Receipt
                </button>
              </section>
            </InformationDialog>
          )}
          {journey && (
            <JourneyGuide journey={journey} busy={w.busy} onNext={nextStep} />
          )}
          <ConfirmDialog
            open={!!confirmation}
            title={
              confirmation?.kind === 'decline'
                ? 'Decline This Request?'
                : 'Cancel This Invoice?'
            }
            description={`${confirmation?.reference ?? 'This invoice'} will ${confirmation?.kind === 'decline' ? 'remain unpaid and be marked declined' : 'be cancelled without a payment'}. This cannot authorize a payment or create a receipt.`}
            confirmLabel={
              confirmation?.kind === 'decline'
                ? 'Confirm Decline'
                : 'Confirm Cancellation'
            }
            busy={w.busy}
            onClose={() => setConfirmation(undefined)}
            onConfirm={() =>
              confirmation
                ? w.act(
                    confirmation.kind === 'decline'
                      ? `/member/invoices/${confirmation.id}/decline`
                      : `/business/invoices/${confirmation.id}/cancel`,
                  )
                : Promise.resolve(false)
            }
          />
        </>
      )}
    </Shell>
  );
}
/** Safe, escaped invoice projection; no amount or payer selector here grants authority. */
function InvoiceDetails({ invoice: i }: { invoice: Invoice }) {
  return (
    <>
      <dl>
        <dt>Invoice state</dt>
        <dd>{statusLabel(i.state)}</dd>
        <dt>Payment state</dt>
        <dd>
          <span className={`state ${i.paymentState}`}>
            {statusLabel(i.paymentState)}
          </span>
        </dd>
        <dt>Designated payer</dt>
        <dd>{i.payer}</dd>
        <dt>Invoice total</dt>
        <dd>
          {i.total} {i.asset}
        </dd>
        <dt>Fixture payment fee</dt>
        <dd>
          {i.fee} {i.asset}
        </dd>
        <dt>Network</dt>
        <dd>{i.network}</dd>
      </dl>
      <p className="muted">
        {i.lines
          .map(
            (l) =>
              `${l.quantity} × ${l.description}: fixed line total ${l.total}`,
          )
          .join(' · ')}
      </p>
      {i.digest && (
        <TechnicalDetails>
          <p className="intent">Frozen intent {i.digest}</p>
          <p className="intent">
            Request {i.requestId} · Payment {i.paymentId}
          </p>
        </TechnicalDetails>
      )}
    </>
  );
}
