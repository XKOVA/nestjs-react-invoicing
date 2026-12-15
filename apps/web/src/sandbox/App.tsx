import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { z } from 'zod';
import {
  liveAssetSchema,
  liveInvoiceSchema,
  liveInvoiceListSchema,
  canContinueLivePayment,
  isLiveChainReady,
  liveReadinessSchema,
  liveSessionSchema,
  memberProviderIdSchema,
  type LiveAsset,
  type LiveDraftInput,
  type LiveInvoice,
  type MemberProviderId,
} from '@starter/contracts';
import { request, RequestFailure } from '../api/client.js';
import { amountError } from '../components/amount.js';
import {
  InformationDialog,
  useNotifications,
} from '../components/Notifications.js';
import { TourControls, useDemoTour } from '../components/DemoTour.js';
import { sandboxInvoiceTour } from './tour.js';
import { balanceSchema } from './balance.js';
import { watchReadiness } from './readiness.js';
import {
  invoiceActionApplied,
  isInterruptedMutation,
  isSessionEnded,
  unavailableRetryDelayMs,
  type InvoiceAction,
} from './mutation-recovery.js';

const runtimeSchema = z
  .object({
    mode: z.literal('sandbox'),
    evidence: z.enum(['sandbox', 'synthetic']),
    starter: z.literal('invoicing'),
    providers: z.array(memberProviderIdSchema),
    identity: z.literal('member'),
    apiOrigin: z.string(),
    workspaceId: z.string(),
    requesterRole: z.literal('current-member-only'),
    realSigning: z.literal('controlled-member-action'),
  })
  .strict();
/** Button and status label for a provider slot. Rename `oidc` to your provider's name if you use that slot. */
const providerName = (provider: MemberProviderId) =>
  provider === 'auth0'
    ? 'Auth0'
    : provider === 'cognito'
      ? 'Cognito'
      : 'Single Sign-On';
const policySchema = z
  .object({
    type: z.enum(['tos', 'privacy', 'marketing']),
    version: z.string(),
    url: z.url().refine((url) => new URL(url).protocol === 'https:'),
    required: z.boolean(),
  })
  .strict();
const consentsSchema = z
  .object({
    current: z.boolean(),
    policies: z.array(policySchema),
    missing: z.array(
      z
        .object({
          type: z.enum(['tos', 'privacy', 'marketing']),
          version: z.string(),
        })
        .strict(),
    ),
  })
  .strict();
const activitySchema = z.object({
  data: z.array(
    z
      .object({
        payment_id: z.string(),
        status: z.string(),
        direction: z.enum(['sent', 'received']),
        gross_amount: z.string(),
        token_symbol: z.string().nullable(),
        tx_ref: z.string().nullable(),
      })
      .passthrough(),
  ),
  next_cursor: z.string().nullable(),
  has_more: z.boolean(),
});
const fundingSchema = z
  .object({
    id: z.string(),
    state: z.enum([
      'pending_compliance',
      'pending_issuance',
      'settled',
      'failed',
    ]),
    amount: z.string(),
    currency: z.string(),
    transactionHash: z
      .string()
      .regex(/^0x[0-9a-f]{64}$/i)
      .nullable(),
  })
  .strict();
const savedFundingSchema = z
  .object({
    reference: z.uuid(),
    tokenId: z.uuid(),
    amount: z.string(),
    attempted: z.boolean(),
    result: fundingSchema.nullable(),
  })
  .strict();
/** `retired`: saved under an earlier connection, read-only. `withheld`: another environment, not shown. */
const fundingReviewSchema = z
  .object({
    review: savedFundingSchema.nullable(),
    retired: z.array(savedFundingSchema),
    withheld: z.number().int().nonnegative(),
  })
  .strict();
const launchSchema = z
  .object({
    authorizationUrl: z
      .url()
      .refine((value) => new URL(value).protocol === 'https:'),
  })
  .strict();
type Session = z.infer<typeof liveSessionSchema>;
type Readiness = z.infer<typeof liveReadinessSchema>;
type ConsentState = z.infer<typeof consentsSchema>;
const blank = (): LiveDraftInput => ({
  reference: '',
  description: '',
  payerId: '',
  tokenDeploymentId: '',
  lines: [{ description: '', quantity: '1', lineTotal: '' }],
});

/** Sandbox application state is validated at every boundary. Authority always comes from the opaque BFF session. */
export function SandboxApp() {
  const [purposeOpen, setPurposeOpen] = useState(
    () => !matchMedia('(max-width:850px)').matches,
  );
  const [runtime, setRuntime] = useState<z.infer<typeof runtimeSchema>>(),
    [session, setSession] = useState<Session>({ signedIn: false });
  const [assets, setAssets] = useState<LiveAsset[]>([]),
    [invoices, setInvoices] = useState<LiveInvoice[]>([]),
    [withheld, setWithheld] = useState(0),
    [retiredFunding, setRetiredFunding] = useState<
      z.infer<typeof savedFundingSchema>[]
    >([]),
    [withheldFunding, setWithheldFunding] = useState(0),
    [selected, setSelected] = useState<string>();
  const [readiness, setReadiness] = useState<Readiness>(),
    [consents, setConsents] = useState<ConsentState>(),
    [accepted, setAccepted] = useState<string[]>([]);
  const [balances, setBalances] = useState<z.infer<typeof balanceSchema>>(),
    [balanceOutage, setBalanceOutage] = useState<{
      error: unknown;
      attempt: number;
    }>(),
    [activity, setActivity] = useState<z.infer<typeof activitySchema>>();
  const activityExpanded = useRef(false);
  const [form, setForm] = useState(blank),
    [editId, setEditId] = useState<string>(),
    [receipt, setReceipt] = useState<LiveInvoice>(),
    [details, setDetails] =
      useState<z.infer<typeof activitySchema>['data'][number]>();
  const [fundingAmount, setFundingAmount] = useState('25.00'),
    [fundingAsset, setFundingAsset] = useState(''),
    [fundingFrozen, setFundingFrozen] = useState(false),
    [fundingResult, setFundingResult] =
      useState<z.infer<typeof fundingSchema>>();
  const receiptOpener = useRef<{
    node: HTMLElement;
    actor: string | undefined;
  } | null>(null);
  const fundingReference = useRef<string>(crypto.randomUUID());
  const fundingEditingNew = useRef(false);
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true);
  const notifications = useNotifications();
  const generation = useRef(0),
    controller = useRef<AbortController | null>(null),
    mutating = useRef(false),
    identity = useRef<string | undefined>(undefined),
    draftKey = useRef(crypto.randomUUID());
  const fundingValidation =
    amountError(fundingAmount, 2) ??
    (BigInt(fundingAmount.split('.')[0] ?? '0') * 100n +
      BigInt((fundingAmount.split('.')[1] ?? '').padEnd(2, '0') || '0') >
    10000n
      ? 'Each sandbox funding request is limited to 100 USD.'
      : undefined);
  const [signingClock, setSigningClock] = useState(Date.now());
  const current = invoices.find((invoice) => invoice.id === selected);
  const signingDeadline = Date.parse(
    current?.payment?.recovery?.signingExpiresAt ?? '',
  );
  useEffect(() => {
    if (!Number.isFinite(signingDeadline) || signingDeadline <= Date.now())
      return;
    const timer = setTimeout(
      () => setSigningClock(Date.now()),
      Math.min(2147483647, signingDeadline - Date.now() + 1),
    );
    return () => clearTimeout(timer);
  }, [signingDeadline]);
  const requester =
    session.signedIn && current?.requesterId === session.accountHolderId;
  // Saved under an earlier member connection or key: shown read-only, every action is withheld.
  const retired = current?.connection === 'retired';
  // Each action runs on one chain; gate on that chain's readiness entry, never the aggregate status.
  const memberReady =
    (current
      ? isLiveChainReady(readiness, current.asset.chainRef)
      : !!readiness?.wallet.chains.some((entry) => entry.ready)) &&
    !!consents?.current;
  useDemoTour(
    sandboxInvoiceTour(session.signedIn, current, requester, memberReady),
    busy || loading,
  );

  /** Clears every member-bound value when the signed-in identity changes or ends. */
  function resetIdentity(nextIdentity: string | undefined) {
    identity.current = nextIdentity;
    notifications.clear();
    setInvoices([]);
    setWithheld(0);
    setRetiredFunding([]);
    setWithheldFunding(0);
    setSelected(undefined);
    setReceipt(undefined);
    setDetails(undefined);
    setForm(blank());
    setEditId(undefined);
    setAccepted([]);
    setBalances(undefined);
    setBalanceOutage(undefined);
    setActivity(undefined);
    activityExpanded.current = false;
    setReadiness(undefined);
    setConsents(undefined);
    draftKey.current = crypto.randomUUID();
    fundingReference.current = crypto.randomUUID();
    fundingEditingNew.current = false;
    setFundingAmount('25.00');
    setFundingAsset('');
    setFundingFrozen(false);
    setFundingResult(undefined);
  }
  /** The BFF ended the session after an upstream authentication failure: return to sign-in. */
  function endSession() {
    resetIdentity(undefined);
    setSession({ signedIn: false });
    notifications.notify({
      kind: 'error',
      title: 'Sign In Again',
      message: 'Your session ended. Sign in again.',
      key: 'session-ended',
    });
  }

  const load = useCallback(async () => {
    const version = ++generation.current;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    try {
      const [configuration, member] = await Promise.all([
        request('/runtime', runtimeSchema, { signal: abort.signal }),
        request('/live/session', liveSessionSchema, { signal: abort.signal }),
      ]);
      if (version !== generation.current) return;
      const nextIdentity = member.signedIn ? member.accountHolderId : undefined;
      if (identity.current !== nextIdentity) resetIdentity(nextIdentity);
      setRuntime(configuration);
      setSession(member);
      if (member.signedIn) {
        // Each read settles independently: one failed read never blanks the others.
        const settled = await Promise.allSettled([
          request(
            '/live/assets',
            z.object({ assets: z.array(liveAssetSchema) }).strict(),
            { signal: abort.signal },
          ),
          request('/live/invoices', liveInvoiceListSchema, {
            signal: abort.signal,
          }),
          request('/live/readiness', liveReadinessSchema, {
            signal: abort.signal,
          }),
          request('/live/consents', consentsSchema, { signal: abort.signal }),
          request('/live/balances', balanceSchema, { signal: abort.signal }),
          request('/live/activity', activitySchema, { signal: abort.signal }),
          request('/live/funding', fundingReviewSchema, {
            signal: abort.signal,
          }),
        ]);
        if (version !== generation.current) return;
        const [
          catalog,
          records,
          wallet,
          policies,
          balance,
          history,
          savedFunding,
        ] = settled.map((result) =>
          result.status === 'fulfilled' ? result.value : undefined,
        ) as [
          { assets: LiveAsset[] } | undefined,
          z.infer<typeof liveInvoiceListSchema> | undefined,
          Readiness | undefined,
          ConsentState | undefined,
          z.infer<typeof balanceSchema> | undefined,
          z.infer<typeof activitySchema> | undefined,
          z.infer<typeof fundingReviewSchema> | undefined,
        ];
        const failures = settled.flatMap((result) =>
          result.status === 'rejected' ? [result.reason as unknown] : [],
        );
        if (failures.some(isSessionEnded)) {
          endSession();
          return;
        }
        if (catalog) setAssets(catalog.assets);
        if (records) {
          setInvoices(records.invoices);
          setWithheld(records.withheld);
        }
        if (wallet) setReadiness(wallet);
        if (policies) setConsents(policies);
        if (balance) {
          setBalances(balance);
          setBalanceOutage(undefined);
        } else {
          const reason = (settled[4] as PromiseRejectedResult).reason;
          // A temporarily unavailable balance is shown as such and re-checked; it never blocks invoices.
          if (reason instanceof RequestFailure && reason.status === 503)
            setBalanceOutage({ error: reason, attempt: 0 });
        }
        if (history)
          setActivity((current) => {
            if (!current || !activityExpanded.current) return history;
            const recent = new Set(history.data.map((item) => item.payment_id));
            return {
              ...current,
              data: [
                ...history.data,
                ...current.data.filter((item) => !recent.has(item.payment_id)),
              ],
            };
          });
        if (savedFunding) {
          setRetiredFunding(savedFunding.retired);
          setWithheldFunding(savedFunding.withheld);
        }
        if (
          savedFunding?.review &&
          (!fundingEditingNew.current ||
            savedFunding.review.reference === fundingReference.current)
        ) {
          fundingReference.current = savedFunding.review.reference;
          fundingEditingNew.current = false;
          setFundingAsset(savedFunding.review.tokenId);
          setFundingAmount(savedFunding.review.amount);
          setFundingFrozen(true);
          setFundingResult(savedFunding.review.result ?? undefined);
        }

        const returnedPayment = new URLSearchParams(location.search).get(
          'payment',
        );
        if (records)
          setSelected((previous) =>
            records.invoices.some((invoice) => invoice.id === previous)
              ? previous
              : (records.invoices.find(
                  (invoice) => invoice.payment?.id === returnedPayment,
                )?.id ?? records.invoices[0]?.id),
          );
        if (catalog)
          setForm((previous) =>
            !previous.tokenDeploymentId && catalog.assets[0]
              ? { ...previous, tokenDeploymentId: catalog.assets[0].id }
              : previous,
          );
        // The balance outage has its own notice; any other failed read offers Refresh Existing State.
        const shown = settled.flatMap((result, index) =>
          result.status === 'rejected' &&
          !(
            index === 4 &&
            result.reason instanceof RequestFailure &&
            result.reason.status === 503
          )
            ? [result.reason as unknown]
            : [],
        );
        if (shown.length && !abort.signal.aborted)
          notifications.error(shown[0], 'sandbox-load');
      }
    } catch (error) {
      if (!abort.signal.aborted && version === generation.current) {
        // The session itself ended (a customer-OIDC session lasts only as long as the provider ID token).
        if (isSessionEnded(error)) endSession();
        else notifications.error(error, 'sandbox-load');
      }
    } finally {
      if (version === generation.current) setLoading(false);
    }
  }, [notifications.clear, notifications.error, notifications.notify]);
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
      controller.current?.abort();
    };
  }, [load]);
  useEffect(() => {
    const parameters = new URLSearchParams(location.search);
    if (parameters.has('auth') || parameters.has('action'))
      notifications.notify({
        kind: 'error',
        title: 'Authorization Needs Attention',
        message:
          parameters.get('auth') === 'recoverable'
            ? 'The staged sign-in can be recovered using Retry Sign-In.'
            : 'The ceremony did not establish a verified outcome. Refresh the existing invoice and use the recovery control.',
        key: 'auth-return',
      });
  }, [notifications.notify]);
  useEffect(() => {
    if (
      !session.signedIn ||
      !invoices.some(
        (invoice) =>
          // Retired records are never re-read, so they never need polling.
          invoice.connection === 'current' &&
          (invoice.phase === 'issuing' ||
            invoice.request?.state === 'pending' ||
            (!!invoice.payment &&
              !['confirmed', 'failed', 'cancelled', 'blocked'].includes(
                invoice.payment.status,
              ))),
      )
    )
      return;
    const deadline = Date.now() + 120000;
    const timer = setInterval(() => {
      if (Date.now() < deadline && !document.hidden && !mutating.current)
        void load();
    }, 5000);
    return () => clearInterval(timer);
  }, [
    session.signedIn,
    invoices
      .map(
        (invoice) =>
          `${invoice.id}:${invoice.phase}:${invoice.request?.state}:${invoice.payment?.status}`,
      )
      .join('|'),
    load,
  ]);

  // The chains this member can act on: the catalog assets and the saved invoices' reviewed assets.
  const actionChainRefs = [
    ...new Set([
      ...assets.map((asset) => asset.chainRef),
      ...invoices.map((invoice) => invoice.asset.chainRef),
    ]),
  ]
    .sort()
    .join(',');
  const waitingChains =
    session.signedIn && readiness
      ? actionChainRefs
          .split(',')
          .filter((ref) => ref && !isLiveChainReady(readiness, ref))
          .join(',')
      : '';
  useEffect(() => {
    // While an action chain's own readiness entry is not ready (for example monitoring of a new wallet
    // is still catching up), re-read on a bounded backoff so Issue, Approve and Funding enable without a
    // reload. Another chain's lag and the aggregate status are ignored; the server-side gate is unchanged.
    if (!waitingChains) return;
    const refs = waitingChains.split(',');
    const actor = identity.current;
    const watch = watchReadiness({
      check: (signal) =>
        request('/live/readiness', liveReadinessSchema, { signal }),
      isReady: (value) => refs.every((ref) => isLiveChainReady(value, ref)),
      onResult: (value) => {
        if (identity.current === actor) setReadiness(value);
      },
      paused: () => document.hidden || mutating.current,
    });
    const recheck = () => {
      if (!document.hidden) watch.checkNow();
    };
    addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
      watch.stop();
    };
  }, [waitingChains, session.signedIn && session.accountHolderId]);

  useEffect(() => {
    // Honor the platform's Retry-After with a bounded number of balance-only re-checks.
    if (!balanceOutage || !session.signedIn) return;
    const delay = unavailableRetryDelayMs(
      balanceOutage.error,
      balanceOutage.attempt,
    );
    if (delay === undefined) return;
    const actor = identity.current;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      request('/live/balances', balanceSchema, { signal: abort.signal }).then(
        (value) => {
          if (identity.current !== actor) return;
          setBalances(value);
          setBalanceOutage(undefined);
        },
        (error: unknown) => {
          if (identity.current !== actor || abort.signal.aborted) return;
          if (isSessionEnded(error)) endSession();
          else
            setBalanceOutage({
              error,
              attempt: balanceOutage.attempt + 1,
            });
        },
      );
    }, delay);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [balanceOutage, session.signedIn]);

  /**
   * Runs one mutation. When its response never arrives, `reconcile` re-reads the affected resource
   * and reports whether the operation took effect; the page then continues from that real state.
   */
  async function act<T>(
    work: () => Promise<T>,
    recovery?: {
      label: string;
      next?: string;
      reconcile: () => Promise<boolean>;
    },
  ): Promise<T | undefined> {
    if (mutating.current) return;
    mutating.current = true;
    setBusy(true);
    const actor = identity.current;
    notifications.dismiss('invoice-action-error');
    let result: T | undefined;
    const notice = notifications.notify({
      kind: 'pending',
      title: 'Request in Progress',
      message:
        'Wait for the current request. Acknowledgment does not confirm settlement.',
    });
    try {
      result = await work();
      if (identity.current !== actor) return;
      notifications.dismiss(notice);
    } catch (error) {
      notifications.dismiss(notice);
      if (identity.current !== actor) {
        /* Another identity is now active; say nothing about the previous one. */
      } else if (isSessionEnded(error)) endSession();
      else if (recovery && isInterruptedMutation(error)) {
        const applied = await recovery.reconcile().catch(() => false);
        if (identity.current === actor)
          notifications.notify(
            applied
              ? {
                  kind: 'info',
                  title: 'Request Completed',
                  message: `The ${recovery.label} was recorded even though the connection ended early. Its current state is shown below.${recovery.next ? ` ${recovery.next}` : ''}`,
                  key: 'invoice-action-error',
                }
              : {
                  kind: 'error',
                  title: 'Outcome Not Confirmed',
                  message: `The connection ended before the ${recovery.label} result arrived, and the current state does not show it yet. Refresh the existing state; retrying reuses the same retained operation and never creates a second one.`,
                  key: 'invoice-action-error',
                },
          );
      } else notifications.error(error, 'invoice-action-error');
    } finally {
      await load();
      mutating.current = false;
      setBusy(false);
    }
    return identity.current === actor ? result : undefined;
  }
  async function launch(provider: MemberProviderId) {
    await act(async () => {
      const start = await request(`/auth/${provider}/start`, launchSchema, {
        body: {},
      });
      location.assign(start.authorizationUrl);
    });
  }
  async function loadMoreActivity() {
    const actor = identity.current;
    const cursor = activity?.next_cursor;
    if (!actor || !cursor || mutating.current) return;
    mutating.current = true;
    setBusy(true);
    try {
      const page = await request(
        `/live/activity?cursor=${encodeURIComponent(cursor)}`,
        activitySchema,
      );
      if (identity.current !== actor) return;
      activityExpanded.current = true;
      setActivity((current) => {
        if (current?.next_cursor !== cursor) return current;
        const seen = new Set(current.data.map((item) => item.payment_id));
        return {
          ...page,
          data: [
            ...current.data,
            ...page.data.filter((item) => !seen.has(item.payment_id)),
          ],
        };
      });
    } catch (error) {
      if (identity.current === actor)
        notifications.error(error, 'activity-pagination');
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!session.signedIn) return;
    const existing = invoices.find((invoice) => invoice.id === editId);
    const result = await act(() =>
      request(
        existing ? `/live/invoices/${existing.id}/edit` : '/live/invoices',
        liveInvoiceSchema,
        {
          body: existing ? { ...form, revision: existing.revision } : form,
          csrf: session.csrf,
          key: draftKey.current,
        },
      ),
    );
    if (result) {
      setSelected(result.id);
      setEditId(undefined);
      setForm({ ...blank(), tokenDeploymentId: assets[0]?.id ?? '' });
      draftKey.current = crypto.randomUUID();
    }
  }
  async function decision(action: 'issue' | 'approve' | 'decline' | 'cancel') {
    if (!current || !session.signedIn) return;
    if ((action === 'issue' || action === 'approve') && !mutating.current) {
      // Re-check the gate when the member tries the action; the server enforces it independently.
      const actor = identity.current;
      const fresh = await request('/live/readiness', liveReadinessSchema).catch(
        () => undefined,
      );
      if (identity.current !== actor) return;
      if (fresh) setReadiness(fresh);
      if (fresh && !isLiveChainReady(fresh, current.asset.chainRef)) {
        notifications.notify({
          kind: 'error',
          title: 'Wallet Not Ready',
          message:
            'Your wallet on this invoice chain is still being prepared. This action becomes available when readiness shows that chain ready.',
          key: 'invoice-action-error',
        });
        return;
      }
    }
    const value = await act(
      () =>
        request(`/live/invoices/${current.id}/${action}`, liveInvoiceSchema, {
          body: action === 'issue' ? { revision: current.revision } : {},
          csrf: session.csrf,
        }),
      invoiceRecovery(current.id, action),
    );
    if (value) setSelected(value.id);
  }
  /** Re-reads exactly this invoice after an interrupted mutation; never submits another operation. */
  function invoiceRecovery(id: string, action: InvoiceAction) {
    const labels: Record<InvoiceAction, string> = {
      issue: 'issuance',
      approve: 'approval',
      decline: 'decline',
      cancel: 'cancellation',
      'cancel-payment': 'payment cancellation',
    };
    return {
      label: labels[action],
      ...(action === 'approve'
        ? {
            next: 'Continue with Authorize and Sign Exact Payment for this same payment.',
          }
        : {}),
      reconcile: async () =>
        invoiceActionApplied(
          action,
          await request(`/live/invoices/${id}`, liveInvoiceSchema),
        ),
    };
  }
  async function cancelPayment() {
    if (!current || !session.signedIn) return;
    const value = await act(
      () =>
        request(
          `/live/invoices/${current.id}/payment/cancel`,
          liveInvoiceSchema,
          { body: {}, csrf: session.csrf },
        ),
      invoiceRecovery(current.id, 'cancel-payment'),
    );
    if (value) setSelected(value.id);
  }
  async function sign() {
    if (!current || !session.signedIn) return;
    await act(async () => {
      const result = await request(
        `/live/invoices/${current.id}/signing/start`,
        launchSchema,
        { body: {}, csrf: session.csrf },
      );
      location.assign(result.authorizationUrl);
    });
  }
  function closeReceipt() {
    setReceipt(undefined);
    const opener = receiptOpener.current;
    requestAnimationFrame(() => {
      if (opener?.actor === identity.current && opener?.node.isConnected)
        opener.node.focus();
    });
  }
  async function openReceipt() {
    if (!current) return;
    const actor = identity.current;
    const value = await act(() =>
      request(`/live/invoices/${current.id}/receipt`, liveInvoiceSchema),
    );
    if (value && actor === identity.current) setReceipt(value);
  }
  const parameters = new URLSearchParams(location.search),
    recoveryProvider = memberProviderIdSchema.safeParse(
      parameters.get('provider'),
    ).data;
  const authRecoverable =
    parameters.get('auth') === 'recoverable' && recoveryProvider !== undefined;
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="preview-banner" role="region" aria-label="Sandbox mode">
        <strong>
          {runtime?.evidence === 'synthetic' ? 'SYNTHETIC SANDBOX' : 'SANDBOX'}
        </strong>{' '}
        {runtime?.evidence === 'synthetic'
          ? 'Local UI test doubles. No provider, signature or actual financial call.'
          : 'Real provider sessions with XKOVA sandbox test assets. Production use is not supported.'}
      </div>
      <div className="shell">
        <aside>
          <a className="brand" href="/">
            XKOVA<span>DEVELOPER STARTER</span>
          </a>
          <p className="rail-label">STABLECOIN INVOICING</p>
          <details
            className="live-purpose"
            open={purposeOpen}
            onToggle={(event) => setPurposeOpen(event.currentTarget.open)}
          >
            <summary>Purpose and Roles</summary>
            <h2>Request, Review, Then Sign</h2>
            <p>
              A member issues an application invoice to one known enrolled
              payer. The payer decides, then separately authorizes and signs the
              resulting payment.
            </p>
            <h3>Requester</h3>
            <p>
              Owns drafts and may cancel a pending request. This application
              role gives no institution staff or merchant grant.
            </p>
            <h3>Named Payer</h3>
            <p>
              Uses a separate browser context and their own canonical wallet.
              Email never links provider identities.
            </p>
            <h3>Authoritative Outcome</h3>
            <p>
              A redirect, approval, signing return or acknowledgment is not
              settlement. A receipt follows confirmed payment state.
            </p>
          </details>
          <div className="rail-footer">
            <span className="status-dot" />
            Sandbox Member BFF<p>Encrypted PostgreSQL recovery</p>
          </div>
        </aside>
        <div className="workspace">
          <header>
            <span className="breadcrumb">Stablecoin Invoicing</span>
            <span className="sandbox-pill">SANDBOX</span>
            {session.signedIn && (
              <button
                className="quiet"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await request(
                      '/live/logout',
                      z.object({ ok: z.literal(true) }),
                      { body: {}, csrf: session.csrf },
                    );
                    notifications.clear();
                  })
                }
              >
                Sign Out
              </button>
            )}
          </header>
          <main id="main" className="sandbox-main">
            <h1>Stablecoin Invoicing</h1>
            <p>
              Create a fixed-amount invoice, request payment from one enrolled
              member, and follow its separately authorized payment.
            </p>
            {loading ? (
              <p role="status">Loading Your Workspace…</p>
            ) : !session.signedIn ? (
              <section className="card" id="sandbox-login">
                <h2>Sign In With Your Provider</h2>
                <p>
                  Requester and payer use separate browser contexts. Use your
                  own registered provider identity.
                </p>
                <div className="actions">
                  {runtime?.providers.map((provider) => (
                    <button
                      key={provider}
                      disabled={busy}
                      onClick={() => void launch(provider)}
                    >
                      Continue With {providerName(provider)}
                    </button>
                  ))}
                </div>
                {authRecoverable && (
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void act(() =>
                        request(
                          `/auth/${recoveryProvider}/retry`,
                          z.object({ complete: z.boolean() }),
                          { body: {} },
                        ),
                      )
                    }
                  >
                    Retry Sign-In
                  </button>
                )}
              </section>
            ) : (
              <>
                <p className="live-identity">
                  Signed in with {providerName(session.provider)} · Account
                  Holder <code>{session.accountHolderId}</code>
                </p>
                {['failed', 'passkey-required'].includes(
                  parameters.get('action') ?? '',
                ) && (
                  <section className="card" role="status">
                    <h2>Fresh Authorization Not Completed</h2>
                    <p>
                      {parameters.get('action') === 'passkey-required'
                        ? 'Use your enrolled Auth0 passkey when authorizing this payment again.'
                        : 'Refresh the original payment and start fresh authorization if it is still eligible.'}
                    </p>
                  </section>
                )}
                {parameters.get('action') === 'recoverable' &&
                  parameters.get('flow') &&
                  recoveryProvider &&
                  runtime?.providers.includes(recoveryProvider) && (
                    <section className="card">
                      <h2>Recover the Existing Authorization</h2>
                      <p>
                        The original fresh-proof attempt is retained. Recovery
                        uses its same saved callback, original browser binding
                        and payer session; it never creates another payment.
                      </p>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            const launch = await request(
                              `/member-actions/${recoveryProvider}/retry`,
                              launchSchema,
                              {
                                body: { state: parameters.get('flow') },
                                csrf: session.csrf,
                              },
                            );
                            location.assign(launch.authorizationUrl);
                          })
                        }
                      >
                        Retry Saved Authorization
                      </button>
                    </section>
                  )}
                <div className="actions">
                  <button
                    id="live-refresh"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void load()}
                  >
                    Refresh Existing State
                  </button>
                  <button
                    className="quiet"
                    disabled={busy}
                    onClick={() =>
                      void act(() =>
                        request('/live/session/refresh', liveSessionSchema, {
                          body: {},
                          csrf: session.csrf,
                        }),
                      )
                    }
                  >
                    Refresh Session
                  </button>
                </div>
                <section className="card" id="live-wallet">
                  <h2>Wallet and Readiness</h2>
                  <p>
                    Canonical wallet:{' '}
                    <strong>{readiness?.wallet.status ?? 'unknown'}</strong>.
                    Fresh action:{' '}
                    <strong>
                      {readiness?.action.setup_status ?? 'unknown'}
                    </strong>
                    . Provider health remains not checked.
                  </p>
                  {!!waitingChains && (
                    <p role="status">
                      Your wallet is being checked on a chain you use. This page
                      updates by itself when that chain is ready.
                    </p>
                  )}
                  {balanceOutage && (
                    <p role="status">
                      {unavailableRetryDelayMs(
                        balanceOutage.error,
                        balanceOutage.attempt,
                      ) === undefined
                        ? 'Balance is temporarily unavailable. Use Refresh Existing State to check again. Invoices and other actions remain available.'
                        : 'Balance is temporarily unavailable and is checked again automatically. Invoices and other actions remain available.'}
                    </p>
                  )}
                  {readiness?.wallet.wallets.map((wallet) => (
                    <p className="live-identity" key={wallet.id}>
                      <code>{wallet.address}</code> · {wallet.state} ·
                      Monitoring {wallet.monitoringStatus}
                    </p>
                  ))}
                  {readiness?.wallet.chains.map((entry) => (
                    <p
                      className="live-identity"
                      key={`${entry.walletId}:${entry.chainRef}`}
                    >
                      {entry.chainName} ({entry.chainRef}):{' '}
                      <strong>{entry.ready ? 'Ready' : 'Not ready'}</strong> ·
                      Monitoring {entry.monitoringStatus}
                    </p>
                  ))}
                  <button
                    className="secondary"
                    disabled={
                      busy ||
                      readiness?.wallet.status === 'ready' ||
                      !!readiness?.wallet.wallets.length
                    }
                    onClick={() =>
                      void act(() =>
                        request(
                          '/live/wallets/provision',
                          z.object({ status: z.string() }),
                          { body: {}, csrf: session.csrf },
                        ),
                      )
                    }
                  >
                    Provision My Wallet
                  </button>
                  <details>
                    <summary>Current Balances</summary>
                    {balances?.balances.map((balance, index) => (
                      <p key={index}>
                        {balance.balance} Base Units (
                        {balance.decimals ?? 'unknown'} Decimals){' '}
                        {balance.token_symbol ?? 'token'}
                        {balance.token_id !== null &&
                          ` · ${balance.token_standard.toUpperCase()} #${balance.token_id}`}{' '}
                        · <code>{balance.wallet_address}</code>
                      </p>
                    ))}
                    <p>
                      Balance, fees and policy checks are authoritative at
                      approval/signing. Request acceptance never reserves or
                      confirms funds.
                    </p>
                  </details>
                </section>
                <section className="card" id="live-funding">
                  <h2>Sandbox Wallet Funding</h2>
                  <p>
                    Use the current member’s public sandbox banking context and
                    canonical owned wallet. Funding is limited to 100 USD per
                    request and supported certified dUSDC routes. No institution
                    bank identifier or wallet address can be entered.
                  </p>
                  <label>
                    Funding Asset
                    <select
                      disabled={fundingFrozen || busy}
                      value={fundingAsset}
                      onChange={(event) => setFundingAsset(event.target.value)}
                    >
                      <option value="">Select a dUSDC Asset</option>
                      {assets
                        .filter((asset) => asset.symbol === 'dUSDC')
                        .map((asset) => (
                          <option key={asset.id} value={asset.id}>
                            {asset.symbol} · {asset.chainRef}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    USD Amount
                    <input
                      disabled={fundingFrozen || busy}
                      inputMode="decimal"
                      value={fundingAmount}
                      aria-describedby="funding-amount-guidance"
                      aria-invalid={!!fundingValidation}
                      onChange={(event) => setFundingAmount(event.target.value)}
                    />
                  </label>
                  <p id="funding-amount-guidance">
                    {fundingValidation ??
                      'Use a positive USD amount with at most two decimal places, up to 100 USD.'}
                  </p>
                  {fundingFrozen && (
                    <p>
                      The reviewed funding identity and input are retained. A
                      lost response remains unresolved until this same operation
                      is reconciled.
                    </p>
                  )}
                  {fundingResult && (
                    <p role="status">
                      Funding {fundingResult.state}: {fundingResult.amount}{' '}
                      {fundingResult.currency} · <code>{fundingResult.id}</code>
                      . Only settled state establishes funding completion.
                      {fundingResult.transactionHash && (
                        <>
                          {' '}
                          Funding Transaction{' '}
                          <code>{fundingResult.transactionHash}</code>
                        </>
                      )}
                    </p>
                  )}
                  {retiredFunding.length > 0 && (
                    <div role="note" id="live-funding-retired">
                      <p>
                        Saved under an earlier member connection or API key.
                        These funding reviews are shown from saved state and
                        cannot be resumed or retried here, because their
                        retained operations belong to that earlier connection.
                        Their XKOVA funding requests are unchanged. Start a new
                        review under the current connection if funds are still
                        needed.
                      </p>
                      <ul>
                        {retiredFunding.map((item) => (
                          <li key={item.reference}>
                            {item.amount} USD ·{' '}
                            {item.result
                              ? `${item.result.state} (last saved)`
                              : item.attempted
                                ? 'outcome not saved'
                                : 'not sent'}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {withheldFunding > 0 && (
                    <p role="note" id="live-funding-withheld">
                      Not shown: {withheldFunding} saved funding{' '}
                      {withheldFunding === 1 ? 'review' : 'reviews'} from
                      another environment or with an unmatched checkpoint. Saved
                      records are kept unchanged; open them only under their
                      original configuration.
                    </p>
                  )}
                  <div className="actions">
                    <button
                      className="secondary"
                      disabled={
                        busy ||
                        !fundingAsset ||
                        !isLiveChainReady(
                          readiness,
                          assets.find((asset) => asset.id === fundingAsset)
                            ?.chainRef,
                        )
                      }
                      onClick={() => {
                        if (fundingValidation) {
                          notifications.error(
                            new Error(fundingValidation),
                            'funding-validation',
                          );
                          return;
                        }
                        setFundingFrozen(true);
                        void act(
                          () =>
                            request('/live/funding', fundingSchema, {
                              body: {
                                reference: fundingReference.current,
                                tokenId: fundingAsset,
                                amount: fundingAmount,
                              },
                              csrf: session.csrf,
                            }),
                          {
                            label: 'funding request',
                            // The retained review names this exact operation; its result proves acceptance.
                            reconcile: async () =>
                              !!(
                                await request(
                                  '/live/funding',
                                  fundingReviewSchema,
                                )
                              ).review?.result,
                          },
                        ).then((result) => {
                          if (result) setFundingResult(result);
                        });
                      }}
                    >
                      {fundingFrozen
                        ? 'Reconcile Same Funding'
                        : 'Request Sandbox Funding'}
                    </button>
                    {fundingResult &&
                      ['settled', 'failed'].includes(fundingResult.state) && (
                        <button
                          className="quiet"
                          disabled={busy}
                          onClick={() => {
                            fundingReference.current = crypto.randomUUID();
                            fundingEditingNew.current = true;
                            setFundingFrozen(false);
                            setFundingResult(undefined);
                          }}
                        >
                          Start a New Funding Review
                        </button>
                      )}
                  </div>
                </section>
                <section className="card" id="live-policies">
                  <h2>Current Policies</h2>
                  {consents?.current ? (
                    <p>Required policy versions are current.</p>
                  ) : (
                    <>
                      <p>
                        Read each document before selecting its current version.
                        No consent is selected automatically.
                      </p>
                      {consents?.policies.map((policy) => (
                        <label key={`${policy.type}:${policy.version}`}>
                          <input
                            type="checkbox"
                            checked={accepted.includes(
                              `${policy.type}:${policy.version}`,
                            )}
                            onChange={(event) =>
                              setAccepted((old) =>
                                event.target.checked
                                  ? [...old, `${policy.type}:${policy.version}`]
                                  : old.filter(
                                      (value) =>
                                        value !==
                                        `${policy.type}:${policy.version}`,
                                    ),
                              )
                            }
                          />
                          <a
                            href={policy.url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {policy.type === 'tos'
                              ? 'Terms of Service'
                              : policy.type === 'privacy'
                                ? 'Privacy Policy'
                                : 'Marketing Policy'}
                          </a>{' '}
                          · {policy.version}
                          {policy.required ? ' · Required' : ' · Optional'}
                        </label>
                      ))}
                      <button
                        disabled={busy || !accepted.length}
                        onClick={() =>
                          void act(() =>
                            request('/live/consents', consentsSchema, {
                              body: {
                                accepted: consents?.policies
                                  .filter((policy) =>
                                    accepted.includes(
                                      `${policy.type}:${policy.version}`,
                                    ),
                                  )
                                  .map((policy) => ({
                                    type: policy.type,
                                    version: policy.version,
                                  })),
                              },
                              csrf: session.csrf,
                            }),
                          )
                        }
                      >
                        Accept Selected Policies
                      </button>
                    </>
                  )}
                </section>
                <div className="live-grid">
                  <section className="card">
                    <h2>
                      {editId ? 'Edit Invoice Draft' : 'New Invoice Draft'}
                    </h2>
                    <form onSubmit={(event) => void save(event)}>
                      <label>
                        Reference
                        <input
                          id="live-reference"
                          required
                          maxLength={80}
                          value={form.reference}
                          onChange={(event) =>
                            setForm({ ...form, reference: event.target.value })
                          }
                        />
                      </label>
                      <label>
                        Description
                        <input
                          required
                          maxLength={300}
                          value={form.description}
                          onChange={(event) =>
                            setForm({
                              ...form,
                              description: event.target.value,
                            })
                          }
                        />
                      </label>
                      <label>
                        Named Payer Account Holder ID
                        <input
                          id="live-payer"
                          required
                          pattern="[A-Za-z0-9_-]{1,128}"
                          value={form.payerId}
                          onChange={(event) =>
                            setForm({ ...form, payerId: event.target.value })
                          }
                        />
                      </label>
                      <p className="live-muted">
                        Use an exact identifier shared by a normally enrolled
                        same-workspace member. No identity directory or email
                        auto-link is used.
                      </p>
                      <label>
                        Certified Asset and Network
                        <select
                          required
                          value={form.tokenDeploymentId}
                          onChange={(event) =>
                            setForm({
                              ...form,
                              tokenDeploymentId: event.target.value,
                            })
                          }
                        >
                          <option value="">Select an Asset</option>
                          {assets.map((asset) => (
                            <option key={asset.id} value={asset.id}>
                              {asset.symbol} · {asset.chainRef} ·{' '}
                              {asset.decimals} Decimals
                            </option>
                          ))}
                        </select>
                      </label>
                      {form.lines.map((line, index) => (
                        <fieldset key={index}>
                          <legend>Line {index + 1}</legend>
                          <label>
                            Line Description
                            <input
                              required
                              maxLength={160}
                              value={line.description}
                              onChange={(event) =>
                                setForm({
                                  ...form,
                                  lines: form.lines.map((old, i) =>
                                    i === index
                                      ? {
                                          ...old,
                                          description: event.target.value,
                                        }
                                      : old,
                                  ),
                                })
                              }
                            />
                          </label>
                          <label>
                            Quantity
                            <input
                              required
                              inputMode="decimal"
                              pattern="(0|[1-9][0-9]*)(\.[0-9]{1,6})?"
                              value={line.quantity}
                              onChange={(event) =>
                                setForm({
                                  ...form,
                                  lines: form.lines.map((old, i) =>
                                    i === index
                                      ? { ...old, quantity: event.target.value }
                                      : old,
                                  ),
                                })
                              }
                            />
                          </label>
                          <label>
                            Fixed Line Total
                            <input
                              required
                              inputMode="decimal"
                              pattern="(0|[1-9][0-9]*)(\.[0-9]{1,18})?"
                              value={line.lineTotal}
                              onChange={(event) =>
                                setForm({
                                  ...form,
                                  lines: form.lines.map((old, i) =>
                                    i === index
                                      ? {
                                          ...old,
                                          lineTotal: event.target.value,
                                        }
                                      : old,
                                  ),
                                })
                              }
                            />
                          </label>
                          <p>
                            This is the whole line total including quantity,
                            with no unit-price, tax or discount calculation.
                          </p>
                          {form.lines.length > 1 && (
                            <button
                              type="button"
                              className="quiet"
                              onClick={() =>
                                setForm({
                                  ...form,
                                  lines: form.lines.filter(
                                    (_, i) => i !== index,
                                  ),
                                })
                              }
                            >
                              Remove Line
                            </button>
                          )}
                        </fieldset>
                      ))}
                      <button
                        type="button"
                        className="quiet"
                        disabled={form.lines.length >= 20}
                        onClick={() =>
                          setForm({
                            ...form,
                            lines: [
                              ...form.lines,
                              { description: '', quantity: '1', lineTotal: '' },
                            ],
                          })
                        }
                      >
                        Add Line
                      </button>
                      <div className="actions">
                        <button disabled={busy || !assets.length}>
                          Save Draft
                        </button>
                        {editId && (
                          <button
                            type="button"
                            className="quiet"
                            onClick={() => {
                              setEditId(undefined);
                              setForm({
                                ...blank(),
                                tokenDeploymentId: assets[0]?.id ?? '',
                              });
                            }}
                          >
                            Cancel Editing
                          </button>
                        )}
                      </div>
                    </form>
                  </section>
                  <section className="card live-review" id="live-review">
                    <h2>Invoices and Requests</h2>
                    {invoices.length ? (
                      invoices.map((invoice) => (
                        <button
                          className="secondary live-record"
                          key={invoice.id}
                          aria-pressed={current?.id === invoice.id}
                          disabled={busy}
                          onClick={() => setSelected(invoice.id)}
                        >
                          {invoice.reference} · {invoice.amount}{' '}
                          {invoice.asset.symbol} ·{' '}
                          {invoice.payment?.status ??
                            invoice.request?.state ??
                            invoice.phase}
                          {invoice.connection === 'retired' &&
                            ' · Earlier Connection'}
                        </button>
                      ))
                    ) : (
                      <p>No invoices are visible to this member.</p>
                    )}
                    {withheld > 0 && (
                      <p role="note" id="live-withheld">
                        Not shown: {withheld} saved{' '}
                        {withheld === 1 ? 'invoice' : 'invoices'} from another
                        environment (a different XKOVA API, application address,
                        tenant or workspace). Saved records are kept unchanged;
                        open them only under their original configuration.
                      </p>
                    )}
                    {current && (
                      <>
                        <h3>{current.reference}</h3>
                        <p>{current.description}</p>
                        {retired && (
                          <p
                            className="live-status"
                            role="note"
                            id="live-retired"
                          >
                            Saved under an earlier member connection or API key.
                            This invoice is shown from saved state and cannot be
                            changed, approved, signed or cancelled here, because
                            its retained operations belong to that earlier
                            connection. Its XKOVA request and payment are
                            unchanged. Create a new invoice under the current
                            connection if payment is still needed.
                          </p>
                        )}
                        <dl>
                          <dt>Your Role</dt>
                          <dd>{requester ? 'Requester' : 'Named Payer'}</dd>
                          <dt>Requester</dt>
                          <dd>
                            <code>{current.requesterId}</code>
                          </dd>
                          <dt>Named Payer</dt>
                          <dd>
                            <code>{current.payerId}</code>
                          </dd>
                          <dt>Exact Total</dt>
                          <dd>
                            {current.amount} {current.asset.symbol}
                          </dd>
                          <dt>Asset Deployment</dt>
                          <dd>
                            <code>{current.asset.id}</code>
                          </dd>
                          <dt>Network</dt>
                          <dd>{current.asset.chainRef}</dd>
                          <dt>Receiving Wallet</dt>
                          <dd>
                            <code>
                              {current.receivingWallet?.address ??
                                'Frozen at issuance'}
                            </code>
                          </dd>
                          <dt>Revision</dt>
                          <dd>{current.revision}</dd>
                        </dl>
                        <table className="live-lines">
                          <thead>
                            <tr>
                              <th>Item</th>
                              <th>Quantity</th>
                              <th>Fixed Total</th>
                            </tr>
                          </thead>
                          <tbody>
                            {current.lines.map((line, index) => (
                              <tr key={index}>
                                <td>{line.description}</td>
                                <td>{line.quantity}</td>
                                <td>{line.lineTotal}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <p className="live-status" role="status">
                          {current.payment
                            ? `Payment ${current.payment.status}. ${current.payment.status === 'confirmed' ? 'Authoritative confirmation is available.' : 'This state is not a confirmed receipt.'}`
                            : current.request
                              ? `Request ${current.request.state}. Approval and payment signing are separate.`
                              : current.phase === 'draft'
                                ? 'Draft only. Issuance freezes this exact revision.'
                                : 'Issuance outcome is unresolved. Refresh this same invoice; do not create a replacement.'}
                        </p>
                        {current.payment?.failure && (
                          <p className="live-status" role="note">
                            Failure reported by XKOVA
                            {current.payment.failure.code && (
                              <>
                                {' '}
                                (<code>{current.payment.failure.code}</code>)
                              </>
                            )}
                            {current.payment.failure.detail
                              ? `: ${current.payment.failure.detail}`
                              : '.'}{' '}
                            Do not create a replacement payment; review the
                            invoice and the reported reason first.
                          </p>
                        )}
                        {current.payment && (
                          <>
                            <h3>Resulting Payment Review</h3>
                            <p>
                              <code>{current.payment.id}</code>
                            </p>
                            <p>
                              Sender Wallet:{' '}
                              <code>{current.payment.senderAddress}</code>
                            </p>
                            <p>
                              Receiving Wallet:{' '}
                              <code>{current.payment.receiverAddress}</code>
                            </p>
                            <p>
                              Gross: {current.payment.grossAmount}; Net:{' '}
                              {current.payment.netAmount} {current.asset.symbol}
                            </p>
                            {current.payment.recovery && (
                              <p role="status">
                                Payment Recovery:{' '}
                                {current.payment.recovery.state}. Signing
                                Deadline:{' '}
                                {current.payment.recovery.signingExpiresAt ??
                                  'Not available'}
                                . Cancellation preserves this invoice and
                                request history; it does not pay the invoice.
                              </p>
                            )}
                            {current.payment.fees.map((fee, index) => (
                              <p key={index}>
                                Fee: {fee.amount ?? 'unknown'} (
                                {fee.basis ?? 'unknown basis'})
                              </p>
                            ))}
                          </>
                        )}
                        <div className="actions">
                          {!retired &&
                            requester &&
                            (current.phase === 'draft' ||
                              (['issuing', 'unknown'].includes(current.phase) &&
                                !current.request)) && (
                              <>
                                <button
                                  id="live-issue"
                                  disabled={busy || !memberReady}
                                  onClick={() => void decision('issue')}
                                >
                                  {current.phase === 'draft'
                                    ? 'Issue This Revision'
                                    : 'Retry Same Issuance'}
                                </button>
                                {current.phase === 'draft' && (
                                  <button
                                    className="quiet"
                                    disabled={busy}
                                    onClick={() => {
                                      setEditId(current.id);
                                      setForm({
                                        reference: current.reference,
                                        description: current.description,
                                        payerId: current.payerId,
                                        tokenDeploymentId:
                                          current.tokenDeploymentId,
                                        lines: current.lines,
                                      });
                                    }}
                                  >
                                    Edit Draft
                                  </button>
                                )}
                              </>
                            )}
                          {!retired &&
                            current.request?.state === 'pending' &&
                            (requester ? (
                              <button
                                className="danger"
                                disabled={busy}
                                onClick={() => void decision('cancel')}
                              >
                                Cancel Pending Request
                              </button>
                            ) : (
                              <>
                                <button
                                  id="live-approve"
                                  disabled={busy || !memberReady}
                                  onClick={() => void decision('approve')}
                                >
                                  Approve Request
                                </button>
                                <button
                                  className="danger"
                                  disabled={busy}
                                  onClick={() => void decision('decline')}
                                >
                                  Decline Request
                                </button>
                              </>
                            ))}
                          {!retired &&
                            !requester &&
                            current.payment &&
                            ['pending_sign', 'pending_confirm'].includes(
                              current.payment.status,
                            ) && (
                              <button
                                id="live-sign"
                                disabled={
                                  busy ||
                                  !canContinueLivePayment(
                                    current.payment,
                                    Math.max(signingClock, Date.now()),
                                  ) ||
                                  !readiness?.action
                                    .action_authorization_enabled
                                }
                                onClick={() => void sign()}
                              >
                                Authorize and Sign Exact Payment
                              </button>
                            )}
                          {!retired &&
                            !requester &&
                            current.payment?.recovery?.canCancel && (
                              <button
                                className="danger"
                                disabled={busy}
                                onClick={() => void cancelPayment()}
                              >
                                Cancel Unsigned Payment
                              </button>
                            )}
                          {current.payment?.status === 'confirmed' && (
                            <button
                              id="live-receipt"
                              disabled={busy}
                              onClick={(event) => {
                                receiptOpener.current = {
                                  node: event.currentTarget,
                                  actor: identity.current,
                                };
                                void openReceipt();
                              }}
                            >
                              View Confirmed Receipt
                            </button>
                          )}
                        </div>
                        {!retired &&
                          requester &&
                          current.request?.state === 'pending' && (
                            <p>
                              Continue in the named payer’s separate browser
                              context. This requester session cannot approve or
                              sign for them.
                            </p>
                          )}
                      </>
                    )}
                  </section>
                </div>
                <section className="card">
                  <h2>My Payment Activity</h2>
                  {activity?.data.map((item) => (
                    <button
                      className="secondary live-record"
                      key={item.payment_id}
                      disabled={busy}
                      onClick={() => setDetails(item)}
                    >
                      {item.direction === 'sent' ? 'Sent' : 'Received'}{' '}
                      {item.gross_amount} {item.token_symbol} · {item.status}
                    </button>
                  ))}
                  {activity?.has_more && activity.next_cursor && (
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => void loadMoreActivity()}
                    >
                      Load More Activity
                    </button>
                  )}
                </section>
              </>
            )}
            <TourControls />
          </main>
        </div>
      </div>
      <InformationDialog
        open={!!receipt}
        title="Confirmed Payment Receipt"
        onClose={closeReceipt}
      >
        {receipt && (
          <article id="receipt">
            <h2>{receipt.reference}</h2>
            <p>{receipt.description}</p>
            <p>
              {receipt.amount} {receipt.asset.symbol} · {receipt.asset.chainRef}
            </p>
            <p>Requester: {receipt.requesterId}</p>
            <p>Payer: {receipt.payerId}</p>
            <p>Payment: {receipt.payment?.id}</p>
            <p>Confirmed: {receipt.payment?.finalizedAt}</p>
            <p>Transaction: {receipt.payment?.transaction ?? 'Not returned'}</p>
            <button className="secondary" onClick={() => window.print()}>
              Print Receipt
            </button>
          </article>
        )}
      </InformationDialog>
      <InformationDialog
        open={!!details}
        title="Payment Activity Details"
        onClose={() => setDetails(undefined)}
      >
        {details && (
          <>
            <p>
              {details.direction} · {details.gross_amount}{' '}
              {details.token_symbol}
            </p>
            <p>Status: {details.status}</p>
            <p>Payment: {details.payment_id}</p>
            <p>Transaction: {details.tx_ref ?? 'Not returned'}</p>
            <p>
              Only a confirmed authoritative payment state establishes
              completion.
            </p>
          </>
        )}
      </InformationDialog>
    </>
  );
}
