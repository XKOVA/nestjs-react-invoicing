import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import AxeBuilder from './support/axe.js';
import type { LiveInvoice } from '@starter/contracts';
import { captureStep, captureFailures } from './support/capture.js';

captureFailures();
const asset = {
  id: '710040e0-7062-4e08-9e7a-7e431b86d864',
  symbol: 'dUSDC',
  decimals: 6,
  chainId: '02fe2b4d-c9ef-4d16-a85a-fb72ba6596b6',
  chainRef: 'eip155:1337',
  contract: '0x' + 'a'.repeat(40),
};
const ownerId = '36870418-c6e6-47ad-baa3-fd0f242dd336',
  payerId = '76483c16-fabf-4b69-b5c3-1216f77c4b48';
type Provider = 'auth0' | 'cognito';
interface State {
  fundingReferences?: string[];
  failFunding?: boolean;
  fundingReview?: {
    reference: string;
    tokenId: string;
    amount: string;
    attempted: boolean;
    result: {
      id: string;
      state: string;
      amount: string;
      currency: string;
      transactionHash: string | null;
    } | null;
  };
  invoice?: LiveInvoice;
  mutations: string[];
  saveKeys: string[];
  failSave: boolean;
  /** Models platform readiness briefly reporting provisioning for an active wallet. */
  walletStatus?: 'provisioning' | 'ready';
  /** Overrides the action chain's own readiness entry; models another chain lagging behind. */
  chainReady?: boolean;
  readinessReads?: number;
  approveDelayMs?: number;
  dropApprove?: boolean;
  balanceFailures?: number;
  balanceRows?: unknown[];
  sessionEndsOnBalance?: boolean;
  /** The session read itself reports the end (the provider ID token bound passed). */
  sessionEndsOnSession?: boolean;
}
/** Browser-only UI fixture. HTTP/PG tests independently exercise actual BFF callbacks; these pages never contact an IdP/XKOVA. */
async function fixture(
  context: BrowserContext,
  origin: string,
  state: State,
  role: 'requester' | 'payer',
  provider: Provider,
) {
  let signedIn = false;
  const member = role === 'requester' ? ownerId : payerId;
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      await route.abort();
      throw new Error('Sandbox UI fixture attempted an external request');
    }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace('/api', ''),
      method = route.request().method();
    if (method === 'POST') state.mutations.push(`${role}:${path}`);
    const json = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
        headers: { 'Cache-Control': 'no-store' },
      });
    if (path === '/runtime')
      return json({
        mode: 'sandbox',
        evidence: 'synthetic',
        starter: 'invoicing',
        providers: ['auth0', 'cognito'],
        identity: 'member',
        apiOrigin: 'https://sandbox-api.example.test',
        workspaceId: '6d3ccf90-9862-45aa-8186-1dddb22c4efe',
        requesterRole: 'current-member-only',
        realSigning: 'controlled-member-action',
      });
    if (path === `/auth/${provider}/start`) {
      signedIn = true;
      return json({ authorizationUrl: origin + '/sandbox.html' });
    }
    if (
      (path === '/live/session' || path === '/live/session/refresh') &&
      signedIn &&
      state.sessionEndsOnSession
    ) {
      signedIn = false;
      return json(
        {
          code: 'SESSION_ENDED',
          message: 'Your session ended. Sign in again.',
          requestId: crypto.randomUUID(),
        },
        401,
      );
    }
    if (path === '/live/session' || path === '/live/session/refresh')
      return json(
        signedIn
          ? {
              signedIn: true,
              provider,
              accountHolderId: member,
              expiresAt: new Date(Date.now() + 3600000).toISOString(),
              csrf: 'synthetic-csrf-only',
              authority: 'member',
            }
          : { signedIn: false },
      );
    if (path === '/live/logout') {
      signedIn = false;
      return json({ ok: true });
    }
    if (!signedIn)
      return json(
        {
          code: 'HTTP_401',
          message: 'Sign in to continue',
          requestId: crypto.randomUUID(),
        },
        401,
      );
    if (path === '/live/assets') return json({ assets: [asset] });
    if (path === '/live/readiness') {
      state.readinessReads = (state.readinessReads ?? 0) + 1;
      return json({
        wallet: {
          status: state.walletStatus ?? 'ready',
          wallets: [
            {
              id: role + '-wallet',
              address: '0x' + (role === 'requester' ? '1' : '2').repeat(40),
              chainId: asset.chainId,
              state: 'active',
              monitoringStatus: 'ready',
            },
          ],
          chains: [
            {
              walletId: role + '-wallet',
              chainRef: asset.chainRef,
              chainName: 'Avalanche Fuji',
              ready:
                state.chainReady ?? (state.walletStatus ?? 'ready') === 'ready',
              monitoringStatus:
                (state.chainReady ??
                (state.walletStatus ?? 'ready') === 'ready')
                  ? 'ready'
                  : 'catching_up',
            },
          ],
        },
        action: {
          authorization_method: 'external_oidc',
          setup_status: 'externally_managed',
          action_authorization_enabled: true,
          requires_fresh_proof: true,
          provider_status: 'not_checked',
        },
      });
    }
    if (path === '/live/consents')
      return json({ current: true, policies: [], missing: [] });
    if (path === '/live/balances' && state.sessionEndsOnBalance) {
      signedIn = false;
      return json(
        {
          code: 'SESSION_ENDED',
          message: 'Your session ended. Sign in again.',
          requestId: crypto.randomUUID(),
        },
        401,
      );
    }
    if (path === '/live/balances' && (state.balanceFailures ?? 0) > 0) {
      state.balanceFailures!--;
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store', 'Retry-After': '1' },
        body: JSON.stringify({
          code: 'service_unavailable',
          message:
            'Your wallet balance is not ready yet. Wait before refreshing.',
          requestId: crypto.randomUUID(),
        }),
      });
    }
    if (path === '/live/balances')
      return json({
        balances: state.balanceRows ?? [],
        data_freshness: [],
      });
    if (path === '/live/activity')
      return json({
        data: state.invoice?.payment
          ? [
              {
                payment_id: state.invoice.payment.id,
                status: state.invoice.payment.status,
                direction: role === 'payer' ? 'sent' : 'received',
                gross_amount: state.invoice.amount,
                token_symbol: 'dUSDC',
                tx_ref: state.invoice.payment.transaction,
              },
            ]
          : [],
        next_cursor: null,
        has_more: false,
      });
    if (path === '/live/invoices' && method === 'GET')
      return json({
        invoices: state.invoice ? [state.invoice] : [],
        withheld: 0,
      });
    if (path === '/live/invoices' && method === 'POST') {
      state.saveKeys.push(route.request().headers()['idempotency-key']!);
      if (state.failSave) {
        state.failSave = false;
        return json(
          {
            code: 'HTTP_503',
            message: 'Synthetic response loss; input retained',
            requestId: crypto.randomUUID(),
          },
          503,
        );
      }
      const input = route.request().postDataJSON();
      state.invoice = {
        ...input,
        id: 'synthetic-invoice',
        requesterId: ownerId,
        revision: 1,
        amount: '25.000001',
        units: '25000001',
        asset,
        receivingWallet: null,
        phase: 'draft',
        request: null,
        payment: null,
        updatedAt: new Date().toISOString(),
        connection: 'current',
      };
      return json(state.invoice, 201);
    }
    if (path === '/live/funding' && method === 'GET')
      return json({
        review: state.fundingReview ?? null,
        retired: [],
        withheld: 0,
      });
    if (path === '/live/funding') {
      const input = route.request().postDataJSON();
      state.fundingReferences = [
        ...(state.fundingReferences ?? []),
        input.reference,
      ];
      if (!/^(0|[1-9]\d{0,2})(\.\d{1,2})?$/.test(input.amount))
        return json(
          {
            code: 'HTTP_400',
            message: 'Synthetic invalid funding amount',
            requestId: crypto.randomUUID(),
          },
          400,
        );
      state.fundingReview = {
        reference: input.reference,
        tokenId: input.tokenId,
        amount: input.amount,
        attempted: true,
        result: null,
      };
      if (state.failFunding) {
        state.failFunding = false;
        return json(
          {
            code: 'HTTP_503',
            message: 'Synthetic funding outcome unresolved',
            requestId: crypto.randomUUID(),
          },
          503,
        );
      }
      const result = {
        id: 'synthetic-funding',
        state: 'pending_issuance',
        amount: input.amount,
        currency: 'USD',
        transactionHash: null,
      };
      state.fundingReview.result = result;
      return json(result);
    }
    if (path === `/live/invoices/${state.invoice?.id}/issue`) {
      state.invoice!.receivingWallet = {
        id: 'requester-wallet',
        address: '0x' + '1'.repeat(40),
      };
      state.invoice!.phase = 'issued';
      state.invoice!.request = {
        id: 'synthetic-request',
        state: 'pending',
        paymentId: null,
      };
      return json(state.invoice, 201);
    }
    if (path === `/live/invoices/${state.invoice?.id}` && method === 'GET')
      return json(state.invoice);
    if (path === `/live/invoices/${state.invoice?.id}/approve`) {
      if (state.approveDelayMs)
        await new Promise((resolve) =>
          setTimeout(resolve, state.approveDelayMs),
        );
      state.invoice!.request!.state = 'approved';
      state.invoice!.request!.paymentId = 'synthetic-payment';
      state.invoice!.payment = {
        id: 'synthetic-payment',
        status: 'pending_sign',
        senderWalletId: 'payer-wallet',
        senderAddress: '0x' + '2'.repeat(40),
        receiverAddress: '0x' + '1'.repeat(40),
        grossAmount: '25.000001',
        netAmount: '25.000001',
        fees: [],
        transaction: null,
        finalizedAt: null,
        // The BFF attaches the platform recovery read to every resulting payment
        // (invoices.ts withRecovery); without it the payer cannot continue to signing.
        recovery: {
          state: 'awaiting_approval',
          canContinue: true,
          canCancel: true,
          signingExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
          cancellationPending: false,
        },
      };
      // The approval is accepted, then the connection drops before the response.
      if (state.dropApprove) return route.abort('connectionreset');
      return json(state.invoice, 201);
    }
    if (path === `/live/invoices/${state.invoice?.id}/signing/start`)
      return json({
        authorizationUrl: origin + '/sandbox.html?payment=synthetic-payment',
      });
    if (
      path === `/live/invoices/${state.invoice?.id}/receipt` &&
      state.invoice?.payment?.status === 'confirmed'
    )
      return json(state.invoice);
    return json(
      {
        code: 'HTTP_404',
        message: 'Unexpected synthetic fixture route',
        requestId: crypto.randomUUID(),
      },
      404,
    );
  });
}
async function login(page: Page, provider: Provider) {
  await page.goto('/sandbox.html');
  await page
    .getByRole('button', {
      name: `Continue With ${provider === 'auth0' ? 'Auth0' : 'Cognito'}`,
      exact: true,
    })
    .click();
  await expect(
    page.getByRole('button', { name: 'Sign Out', exact: true }),
  ).toBeVisible();
}
async function fill(page: Page) {
  await page.getByLabel('Reference', { exact: true }).fill('INV-UI');
  await page
    .getByLabel('Description', { exact: true })
    .fill('Synthetic integration workshop');
  await page.getByLabel('Named Payer Account Holder ID').fill(payerId);
  await page
    .getByLabel('Line Description', { exact: true })
    .fill('Two seats, fixed total');
  await page.getByLabel('Quantity', { exact: true }).fill('2');
  await page.getByLabel('Fixed Line Total', { exact: true }).fill('25.000001');
}

for (const [requesterProvider, payerProvider] of [
  ['auth0', 'auth0'],
  ['auth0', 'cognito'],
  ['cognito', 'auth0'],
  ['cognito', 'cognito'],
] as [Provider, Provider][]) {
  test(`IN-L06 synthetic sandbox UI ${requesterProvider}/${payerProvider}: separate contexts, exact review, no tour mutations and confirmation-only receipt`, async ({
    browser,
    baseURL,
  }) => {
    const ownerContext = await browser.newContext({ ignoreHTTPSErrors: true }),
      payerContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const owner = await ownerContext.newPage(),
      payer = await payerContext.newPage();
    const state: State = { mutations: [], saveKeys: [], failSave: false };
    await fixture(
      ownerContext,
      baseURL!,
      state,
      'requester',
      requesterProvider,
    );
    await fixture(payerContext, baseURL!, state, 'payer', payerProvider);
    try {
      await login(owner, requesterProvider);
      await fill(owner);
      await owner
        .getByRole('button', { name: 'Start Guided Tour', exact: true })
        .click();
      await expect(owner.locator('.demo-tour-card')).toHaveAttribute(
        'data-demo-tour-index',
        '0',
      );
      const before = state.mutations.length;
      const next = owner.getByRole('button', { name: 'Next', exact: true });
      if (await next.isVisible()) await next.click();
      await expect(
        owner.getByRole('button', { name: 'Try This Step', exact: true }),
      ).toBeVisible();
      await owner
        .getByRole('button', { name: 'Try This Step', exact: true })
        .click();
      expect(state.mutations.length).toBe(before);
      await owner
        .getByRole('button', { name: 'Save Draft', exact: true })
        .click();
      await expect(
        owner
          .locator('#live-review')
          .getByRole('heading', { name: 'INV-UI', exact: true }),
      ).toBeVisible();
      await owner.keyboard.press('Escape');
      await owner
        .getByRole('button', { name: 'End Tour', exact: true })
        .click();
      await expect(owner.locator('#live-review')).toContainText('25.000001');
      await captureStep(
        owner,
        `sandbox-${requesterProvider}-${payerProvider}-01-requester-review`,
      );
      await owner
        .getByRole('button', { name: 'Issue This Revision', exact: true })
        .click();
      await expect(
        owner.getByText(
          'Request pending. Approval and payment signing are separate.',
          { exact: true },
        ),
      ).toBeVisible();
      await expect(
        owner.getByRole('button', { name: 'Approve Request', exact: true }),
      ).toHaveCount(0);
      await login(payer, payerProvider);
      await expect(
        payer.getByRole('button', { name: 'Approve Request', exact: true }),
      ).toBeVisible();
      await payer
        .getByRole('button', { name: 'Approve Request', exact: true })
        .click();
      await expect(
        payer.getByRole('button', {
          name: 'Authorize and Sign Exact Payment',
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        payer.getByRole('button', {
          name: 'View Confirmed Receipt',
          exact: true,
        }),
      ).toHaveCount(0);
      await captureStep(
        payer,
        `sandbox-${requesterProvider}-${payerProvider}-02-payer-exact-payment`,
      );
      await payer
        .getByRole('button', {
          name: 'Authorize and Sign Exact Payment',
          exact: true,
        })
        .click();
      await expect(payer).toHaveURL(/payment=synthetic-payment/);
      await expect(
        payer.getByRole('button', {
          name: 'View Confirmed Receipt',
          exact: true,
        }),
      ).toHaveCount(0);
      state.invoice!.payment!.status = 'submission_unknown';
      await payer
        .getByRole('button', { name: 'Refresh Existing State', exact: true })
        .click();
      await expect(payer.locator('#live-review')).toContainText(
        'submission_unknown',
      );
      state.invoice!.payment!.status = 'confirmed';
      state.invoice!.payment!.transaction = 'synthetic-chain-transaction';
      state.invoice!.payment!.finalizedAt = new Date().toISOString();
      await payer
        .getByRole('button', { name: 'Refresh Existing State', exact: true })
        .click();
      await payer
        .getByRole('button', { name: 'View Confirmed Receipt', exact: true })
        .click();
      const receipt = payer.getByRole('dialog', {
        name: 'Confirmed Payment Receipt',
      });
      await expect(receipt).toBeVisible();
      await expect(receipt).toContainText('synthetic-chain-transaction');
      await captureStep(
        payer,
        `sandbox-${requesterProvider}-${payerProvider}-03-confirmed-receipt`,
      );
      await payer.keyboard.press('Escape');
      await expect(receipt).not.toBeVisible();
      await expect(
        payer.getByRole('button', {
          name: 'View Confirmed Receipt',
          exact: true,
        }),
      ).toBeFocused();
      await owner
        .getByRole('button', { name: 'Refresh Existing State', exact: true })
        .click();
      await owner
        .getByRole('button', { name: 'View Confirmed Receipt', exact: true })
        .click();
      await expect(
        owner.getByRole('dialog', { name: 'Confirmed Payment Receipt' }),
      ).toBeVisible();
      expect(
        state.mutations.filter((path) => path.endsWith('/approve')),
      ).toHaveLength(1);
      expect(
        state.mutations.filter((path) => path.endsWith('/signing/start')),
      ).toEqual(['payer:/live/invoices/synthetic-invoice/signing/start']);
      expect(
        (await new AxeBuilder({ page: owner }).analyze()).violations,
      ).toEqual([]);
    } finally {
      await ownerContext.close();
      await payerContext.close();
    }
  });
}

test('IN-L06 synthetic mobile errors preserve input and retry identity, stay visible in modal layers, and keep receipts read-only', async ({
  page,
  context,
  baseURL,
}) => {
  const state: State = { mutations: [], saveKeys: [], failSave: true };
  await fixture(context, baseURL!, state, 'requester', 'auth0');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await login(page, 'auth0');
  await fill(page);
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Synthetic response loss' }),
  ).toBeVisible();
  await expect(page.getByLabel('Reference', { exact: true })).toHaveValue(
    'INV-UI',
  );
  await expect(
    page.getByLabel('Fixed Line Total', { exact: true }),
  ).toHaveValue('25.000001');
  await page
    .getByRole('button', { name: 'View Details', exact: true })
    .first()
    .click();
  const error = page.getByRole('dialog', {
    name: 'Action Needs Attention',
  });
  await expect(error).toBeVisible();
  await captureStep(page, 'sandbox-mobile-error-details');
  await error.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await expect(
    page
      .locator('#live-review')
      .getByRole('heading', { name: 'INV-UI', exact: true }),
  ).toBeVisible();
  expect(new Set(state.saveKeys).size).toBe(1);
  await page
    .getByRole('button', { name: 'Start Guided Tour', exact: true })
    .click();
  await expect(page.locator('.demo-tour-card')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.tourkit-root')).toHaveCount(0);
  await page.getByRole('button', { name: 'End Tour', exact: true }).click();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  state.failFunding = true;
  await page
    .getByRole('combobox', { name: 'Funding Asset', exact: true })
    .selectOption(asset.id);
  await page
    .getByRole('button', { name: 'Request Sandbox Funding', exact: true })
    .click();
  await expect(
    page.getByRole('button', { name: 'Reconcile Same Funding', exact: true }),
  ).toBeVisible();
  const beforeReload = state.mutations.length;
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Reconcile Same Funding', exact: true }),
  ).toBeVisible();
  expect(state.mutations.length).toBe(beforeReload);
  await page
    .getByRole('button', { name: 'Reconcile Same Funding', exact: true })
    .click();
  await expect(page.getByText(/Funding pending_issuance:/)).toBeVisible();
  expect(new Set(state.fundingReferences).size).toBe(1);
  state.fundingReview!.result = {
    id: 'synthetic-funding',
    state: 'settled',
    amount: '25.00',
    currency: 'USD',
    transactionHash: `0x${'d'.repeat(64)}`,
  };
  await page
    .getByRole('button', { name: 'Refresh Existing State', exact: true })
    .click();
  await expect(
    page.getByText(`0x${'d'.repeat(64)}`, { exact: true }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Start a New Funding Review', exact: true })
    .click();
  await page.getByLabel('USD Amount', { exact: true }).fill('invalid');
  await page
    .getByRole('button', { name: 'Request Sandbox Funding', exact: true })
    .click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Enter a positive number' }),
  ).toBeVisible();
  await expect(page.getByLabel('USD Amount', { exact: true })).toHaveValue(
    'invalid',
  );
  await expect(page.getByLabel('USD Amount', { exact: true })).toBeEnabled();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('IN-L06 synthetic readiness re-check enables Issue without a reload once readiness reports ready', async ({
  page,
  context,
  baseURL,
}) => {
  const state: State = {
    mutations: [],
    saveKeys: [],
    failSave: false,
    walletStatus: 'provisioning',
  };
  await fixture(context, baseURL!, state, 'requester', 'auth0');
  await login(page, 'auth0');
  await fill(page);
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  const issue = page.getByRole('button', {
    name: 'Issue This Revision',
    exact: true,
  });
  await expect(issue).toBeDisabled();
  const reads = state.readinessReads ?? 0;
  state.walletStatus = 'ready';
  await expect(issue).toBeEnabled({ timeout: 15000 });
  expect(state.readinessReads ?? 0).toBeGreaterThan(reads);
  expect(state.mutations.filter((path) => path.endsWith('/issue'))).toEqual([]);
  await issue.click();
  await expect(
    page.getByText(
      'Request pending. Approval and payment signing are separate.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByText('Your wallet is being checked', { exact: false }),
  ).toHaveCount(0);
});

test('IN-L06b an aggregate provisioning status with a ready action-chain entry does not block Issue', async ({
  page,
  context,
  baseURL,
}) => {
  const state: State = {
    mutations: [],
    saveKeys: [],
    failSave: false,
    walletStatus: 'provisioning',
    chainReady: true,
  };
  await fixture(context, baseURL!, state, 'requester', 'auth0');
  await login(page, 'auth0');
  await fill(page);
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Issue This Revision', exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByText('Your wallet is being checked', { exact: false }),
  ).toHaveCount(0);
});

/** Issues as requester in one context, then returns a signed-in payer page with the pending request. */
async function pendingRequestForPayer(
  browser: import('@playwright/test').Browser,
  baseURL: string,
  state: State,
) {
  const ownerContext = await browser.newContext({ ignoreHTTPSErrors: true }),
    payerContext = await browser.newContext({ ignoreHTTPSErrors: true });
  await fixture(ownerContext, baseURL, state, 'requester', 'auth0');
  await fixture(payerContext, baseURL, state, 'payer', 'cognito');
  const owner = await ownerContext.newPage();
  await login(owner, 'auth0');
  await fill(owner);
  await owner.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await owner
    .getByRole('button', { name: 'Issue This Revision', exact: true })
    .click();
  await expect(
    owner.getByText(
      'Request pending. Approval and payment signing are separate.',
      { exact: true },
    ),
  ).toBeVisible();
  const payer = await payerContext.newPage();
  await login(payer, 'cognito');
  return {
    payer,
    close: async () => {
      await ownerContext.close();
      await payerContext.close();
    },
  };
}

test('IN-L06 synthetic slow approval within the mutation budget continues to the resulting payment', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const state: State = { mutations: [], saveKeys: [], failSave: false };
  const { payer, close } = await pendingRequestForPayer(
    browser,
    baseURL!,
    state,
  );
  try {
    state.approveDelayMs = 11_500;
    await payer
      .getByRole('button', { name: 'Approve Request', exact: true })
      .click();
    await expect(
      payer.getByRole('heading', {
        name: 'Resulting Payment Review',
        exact: true,
      }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      payer.getByRole('button', {
        name: 'Authorize and Sign Exact Payment',
        exact: true,
      }),
    ).toBeVisible();
    await expect(payer.getByText('Action Needs Attention')).toHaveCount(0);
    expect(
      state.mutations.filter((path) => path.endsWith('/approve')),
    ).toHaveLength(1);
  } finally {
    await close();
  }
});

test('IN-L06 synthetic dropped approval connection re-reads the invoice and continues from its real state', async ({
  browser,
  baseURL,
}) => {
  const state: State = { mutations: [], saveKeys: [], failSave: false };
  const { payer, close } = await pendingRequestForPayer(
    browser,
    baseURL!,
    state,
  );
  try {
    state.dropApprove = true;
    await payer
      .getByRole('button', { name: 'Approve Request', exact: true })
      .click();
    await expect(
      payer.getByRole('button', {
        name: 'Authorize and Sign Exact Payment',
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      payer.getByText(/the approval was recorded/i).first(),
    ).toBeVisible();
    await expect(payer.getByText('Action Needs Attention')).toHaveCount(0);
    expect(
      state.mutations.filter((path) => path.endsWith('/approve')),
    ).toHaveLength(1);
  } finally {
    await close();
  }
});

test('IN-L06 synthetic balance outage keeps invoices usable and re-checks after Retry-After', async ({
  page,
  context,
  baseURL,
}) => {
  const state: State = {
    mutations: [],
    saveKeys: [],
    failSave: false,
    balanceFailures: 100,
  };
  await fixture(context, baseURL!, state, 'requester', 'auth0');
  await login(page, 'auth0');
  await expect(
    page.getByText('Balance is temporarily unavailable', { exact: false }),
  ).toBeVisible();
  await fill(page);
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  await expect(
    page
      .locator('#live-review')
      .getByRole('heading', { name: 'INV-UI', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Issue This Revision', exact: true }),
  ).toBeEnabled();
  state.balanceFailures = 0;
  state.balanceRows = [
    {
      wallet_id: 'requester-wallet',
      wallet_address: '0x' + '1'.repeat(40),
      chain_id: 43113,
      token_symbol: 'dUSDC',
      balance: '424242',
      decimals: 6,
      token_address: '0x' + 'a'.repeat(40),
      last_updated_block: '1',
      token_standard: 'external_erc20',
      token_id: null,
    },
  ];
  await expect(
    page.getByText('Balance is temporarily unavailable', { exact: false }),
  ).toHaveCount(0, { timeout: 15_000 });
  await page.getByText('Current Balances', { exact: true }).click();
  await expect(page.getByText(/424242 Base Units/)).toBeVisible();
});

test('IN-L06 synthetic ended session returns the member to sign-in instead of an empty workspace', async ({
  page,
  context,
  baseURL,
}) => {
  const state: State = {
    mutations: [],
    saveKeys: [],
    failSave: false,
  };
  await fixture(context, baseURL!, state, 'requester', 'auth0');
  await login(page, 'auth0');
  // The platform revokes the session while the member is using the page.
  state.sessionEndsOnBalance = true;
  await page
    .getByRole('button', { name: 'Refresh Existing State', exact: true })
    .click();
  await expect(
    page.getByRole('heading', {
      name: 'Sign In With Your Provider',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText('Your session ended. Sign in again.').first(),
  ).toBeVisible();
});

test('IN-L06 synthetic session end reported by the session read returns the member to provider sign-in', async ({
  page,
  context,
  baseURL,
}) => {
  const state: State = {
    mutations: [],
    saveKeys: [],
    failSave: false,
  };
  await fixture(context, baseURL!, state, 'requester', 'cognito');
  await login(page, 'cognito');
  // The customer-OIDC session reached its provider ID token bound; the BFF answers 401 SESSION_ENDED.
  state.sessionEndsOnSession = true;
  await page
    .getByRole('button', { name: 'Refresh Existing State', exact: true })
    .click();
  await expect(
    page.getByRole('heading', {
      name: 'Sign In With Your Provider',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText('Your session ended. Sign in again.').first(),
  ).toBeVisible();
  await expect(page.getByText('Action Needs Attention')).toHaveCount(0);
});

test('IN-L06 synthetic provisioning readiness explains that the page updates by itself', async ({
  page,
  context,
  baseURL,
}) => {
  const state: State = {
    mutations: [],
    saveKeys: [],
    failSave: false,
    walletStatus: 'provisioning',
  };
  await fixture(context, baseURL!, state, 'requester', 'auth0');
  await login(page, 'auth0');
  await expect(
    page.getByText(
      'Your wallet is being checked on a chain you use. This page updates by itself when that chain is ready.',
      { exact: true },
    ),
  ).toBeVisible();
});
