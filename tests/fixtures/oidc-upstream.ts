import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from 'node:crypto';
import { expect } from 'vitest';
import type { MemberProviderId } from '@starter/contracts';
import type { XKOVAMemberResources } from '@xkova/sdk/member-bff';
type PaymentRequest = Awaited<
  ReturnType<XKOVAMemberResources['paymentRequests']['retrieve']>
>;
type FundingResponse = Awaited<
  ReturnType<XKOVAMemberResources['ramps']['getFunding']>
>;
type Payment = Awaited<
  ReturnType<XKOVAMemberResources['payments']['retrieve']>
>;
import type { SandboxSettings } from '../../apps/api/src/sandbox/config.js';

/** Versioned synthetic IdP/customer-API double. No network fallback or real provider identity is permitted. */
export function oidcUpstream(
  databaseUrl: string,
  providerIds: MemberProviderId[] = ['auth0', 'cognito'],
) {
  const workspaceId = randomUUID(),
    tenantId = randomUUID();
  const settings: SandboxSettings = {
    origin: 'https://localhost:5444',
    starter: `test-${randomUUID()}`,
    databaseUrl,
    encryptionKey: randomBytes(32),
    csrfSecret: randomBytes(32),
    apiUrl: 'https://sandbox-api.xkova.com',
    workspaceId,
    tenantId,
    signingOrigin: 'https://signing.example.test',
    providers: providerIds.map((id, index) => ({
      id,
      issuer: `https://${id}.example.test/`,
      providerNamespace: `oidc:https://${id}.example.test/`,
      clientId: `fixture-${id}`,
      clientSecret: `fixture-only-${id}-secret`,
      jwksUri: `https://${id}.example.test/jwks`,
      applicationId: randomUUID(),
      apiKeyId: randomUUID(),
      publishableKey: `xkova_pk_sandbox_${String(index).repeat(24)}`,
      apiKey: `xkv_test_fixture_${id}`,
      applicationConfigVersion: 3,
    })),
  };
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = {
    ...keys.publicKey.export({ format: 'jwk' }),
    kid: 'fixture-key',
    alg: 'RS256',
    use: 'sig',
  };
  const holders = new Map<string, string>(
    [...providerIds, ...providerIds.map((id) => `${id}-payer`)].map((id) => [
      id,
      randomUUID(),
    ]),
  );
  const walletAddress = (holder: string) =>
    '0x' + String([...holders.values()].indexOf(holder) + 1).repeat(40);
  const walletIds = new Map(
    [...providerIds, ...providerIds.map((id) => `${id}-payer`)].map((id) => [
      id,
      randomUUID(),
    ]),
  );
  const sessions = new Map<
    string,
    {
      holder: string;
      subject: string;
      provider: string;
      revoked: boolean;
      /** Provider-proof bound (customer OIDC): refresh never moves it, and the session ends there. */
      endsAt?: number;
    }
  >();
  const codes = new Map<
    string,
    {
      nonce: string;
      challenge: string;
      provider: string;
      subject: string;
      redirect: string;
    }
  >();
  const attempts = new Map<string, string>();
  const controls = {
    enrollmentUnavailable: false,
    enrollmentCreated: true,
    providerResponseLost: false,
    wrongWalletOwner: false,
    wrongWorkspace: false,
    proofNonceWrong: false,
    wrongSessionHolder: false,
    requestResponseLost: false,
    approvalResponseLost: false,
    completionUnavailable: false,
    wrongPaymentPayer: false,
    wrongPaymentAmount: false,
    wrongPaymentWallet: false,
    wrongSigningOrigin: false,
    wrongFreshAssurance: false,
    fundingResponseLost: false,
    fundingListEmpty: false,
    wrongFundingHolder: false,
    walletChainRef: undefined as string | undefined,
    /** Aggregate wallet-readiness status; `provisioning` models another chain lagging. */
    aggregateWalletStatus: undefined as
      'not_registered' | 'provisioning' | 'ready' | undefined,
    /** Readiness of the member wallet's own chain entry (default ready). */
    walletChainReady: undefined as boolean | undefined,
    /** Delays the XKOVA session status endpoint to model a slow upstream validation. */
    sessionDelayMs: 0,
    /** Delays an accepted payment-request approval to model slow platform latency. */
    approveDelayMs: 0,
    activityFailure: undefined as
      { status: number; code: string; retryAfter?: string } | undefined,
    balanceFailure: undefined as
      { status: number; code: string; retryAfter?: string } | undefined,
    /**
     * Models the platform's customer-OIDC bound: a new session ends this many ms after the proof exchange,
     * refresh returns 200 without moving it (expires_in floors to 0 in the final second), and after it every
     * session, refresh and resource call is 401 member_auth_session_revoked.
     */
    sessionLifetimeMs: undefined as number | undefined,
    /** Forces the next refresh responses' expires_in (0 models the final second before the proof bound). */
    refreshExpiresIn: undefined as number | undefined,
    /** Makes refresh fail with this upstream error. */
    refreshFailure: undefined as { status: number; code: string } | undefined,
    /** Delays the balance read, to let a browser abandon the request first. */
    balanceDelayMs: 0,
  };
  const observed = {
    providerExchanges: 0,
    fundingKeys: [] as string[],
    requestLists: 0,
    requestKeys: [] as string[],
    approvalKeys: [] as string[],
    actionPayments: [] as string[],
    actionCompletions: 0,
    activityReads: [] as Array<{ holder: string; cursor: string | null }>,
    enrollments: [] as string[],
    proofExchanges: [] as string[],
    provisioningKeys: [] as string[],
    refreshes: 0,
    logouts: [] as string[],
    sessionChecks: 0,
  };
  const chainId = randomUUID(),
    tokenId = randomUUID();
  const chain = {
    ref: '43113',
    kind: 'evm' as const,
    name: 'Synthetic Chain',
    is_testnet: true,
    native_symbol: 'TEST',
  };
  const funding = new Map<string, FundingResponse>();
  const requests = new Map<string, PaymentRequest>();
  const payments = new Map<string, Payment>();
  const requestAttempts = new Map<string, string>();
  const actions = new Map<string, { sessionId: string; paymentId: string }>();
  const asset = {
    token_deployment_id: tokenId,
    token_symbol: 'dUSDC',
    token_name: 'Synthetic Dollar',
    token_issuer: 'Synthetic',
    asset_kind: 'xkova_demo',
    contract_ref: '0x' + 'a'.repeat(40),
    decimals: 6,
    chain_id: chainId,
    chain_ref: chain.ref,
    source: 'external',
    asset_standard: 'fungible',
    rails_eligible: true,
    sandbox_ramp_available: true,
    sandbox_faucet_contract_ref: '0x' + 'b'.repeat(40),
    permit_strategy: 'eip2612',
    certification: { direct_send: 'certified', escrow: 'certified' },
  };
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  function material(id: string, rotation = 0) {
    const session = sessions.get(id)!;
    return {
      session_id: id,
      // The platform rotates the refresh credential on every refresh; the exchange value stays stable.
      refresh_token: `fixture-refresh-${id}${rotation ? `-${rotation}` : ''}`,
      expires_in:
        session.endsAt === undefined
          ? 3600
          : Math.max(0, Math.floor((session.endsAt - Date.now()) / 1000)),
      member: {
        account_holder_id: controls.wrongSessionHolder
          ? randomUUID()
          : session.holder,
        provider_subject: session.subject,
      },
    };
  }
  const fetchImpl: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    const provider = settings.providers.find(
      (item) => new URL(item.issuer).origin === url.origin,
    );
    if (provider) {
      if (url.pathname.endsWith('/.well-known/openid-configuration'))
        return Response.json({
          issuer: provider.issuer,
          authorization_endpoint: `${provider.issuer}authorize`,
          token_endpoint: `${provider.issuer}token`,
          jwks_uri: provider.jwksUri,
          response_types_supported: ['code'],
          id_token_signing_alg_values_supported: ['RS256'],
          subject_types_supported: ['public'],
          token_endpoint_auth_methods_supported: ['client_secret_post'],
        });
      if (url.pathname === '/jwks') return Response.json({ keys: [jwk] });
      if (url.pathname === '/token') {
        observed.providerExchanges++;
        const body = new URLSearchParams(String(options?.body));
        const code = codes.get(body.get('code') ?? '');
        if (!code)
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        expect(code.provider).toBe(provider.id);
        expect(body.get('client_secret')).toBe(provider.clientSecret);
        expect(body.get('redirect_uri')).toBe(code.redirect);
        expect(
          createHash('sha256')
            .update(body.get('code_verifier') ?? '')
            .digest('base64url'),
        ).toBe(code.challenge);
        codes.delete(body.get('code')!);
        if (controls.providerResponseLost)
          throw new TypeError(
            'Controlled provider response loss after code consumption',
          );
        const now = Math.floor(Date.now() / 1000);
        const data = `${encode({ alg: 'RS256', kid: jwk.kid })}.${encode({ iss: provider.issuer, aud: provider.clientId, sub: code.subject, nonce: controls.proofNonceWrong ? 'wrong-nonce' : code.nonce, iat: now, auth_time: now, exp: now + 300, token_use: 'id', acr: controls.wrongFreshAssurance ? 'weak' : 'fixture:strong', amr: ['pwd', 'mfa'] })}`;
        return Response.json({
          access_token: 'fixture-access-only',
          token_type: 'Bearer',
          expires_in: 300,
          id_token: `${data}.${sign('RSA-SHA256', Buffer.from(data), keys.privateKey).toString('base64url')}`,
        });
      }
      throw new Error('Unexpected synthetic provider request');
    }
    if (url.origin !== settings.apiUrl)
      throw new Error('Unexpected upstream origin; no network fallback');
    const headers = new Headers(options?.headers);
    const path = url.pathname.replace(/^\/v1/, '');
    if (path === '/tenant')
      return Response.json({ id: tenantId, status: 'active' });
    if (path === `/workspaces/${settings.workspaceId}`)
      return Response.json({
        id: workspaceId,
        tenant_id: tenantId,
        type: 'sandbox',
        status: 'active',
      });
    if (path === '/tenant/member-auth/applications')
      return Response.json({
        data: settings.providers.map((p) => ({
          id: p.applicationId,
          api_key_id: p.apiKeyId,
          api_key_prefix: p.apiKey.slice(0, 8),
          workspace_id: controls.wrongWorkspace ? randomUUID() : workspaceId,
          status: 'active',
          provider_kind: 'oidc',
          publishable_key: p.publishableKey,
          issuer: p.issuer,
          provider_namespace: p.providerNamespace,
          audience: p.clientId,
          jwks_uri: p.jwksUri,
          config_version: p.applicationConfigVersion,
          proof_binding_mode: 'authorization_nonce',
          allowed_jwt_algorithms: ['RS256'],
        })),
      });
    if (path.endsWith('/allowed-origins'))
      return Response.json({ data: [{ origin: settings.origin }] });
    if (path.endsWith('/redirect-urls'))
      return Response.json({
        data: settings.providers.flatMap((p) => [
          {
            url: `${settings.origin}/api/auth/${p.id}/callback`,
            purpose: 'authorization_result',
          },
          {
            url: `${settings.origin}/api/member-actions/${p.id}/callback`,
            purpose: 'authorization_result',
          },
        ]),
      });
    const selected = settings.providers.find(
      (p) => p.publishableKey === headers.get('x-xkova-publishable-key'),
    );
    const body = options?.body ? JSON.parse(String(options.body)) : {};
    if (path === '/workspace-tokens') return Response.json({ data: [asset] });
    if (path === '/member-auth/proof/challenges') {
      expect(body.origin).toBe(settings.origin);
      return Response.json({
        nonce: randomBytes(32).toString('base64url'),
        expires_at: new Date(Date.now() + 300_000).toISOString(),
      });
    }
    if (path === '/member-auth/enrollments') {
      observed.enrollments.push(headers.get('idempotency-key')!);
      if (controls.enrollmentUnavailable)
        throw new TypeError('Controlled enrollment transport loss');
      expect(['same-subject', 'payer-subject']).toContain(body.external_sub);
      expect(body.application_config_version).toBe(
        selected!.applicationConfigVersion,
      );
      return Response.json({
        application_id: selected!.applicationId,
        publishable_key: selected!.publishableKey,
        application_config_version: selected!.applicationConfigVersion,
        provider_namespace: `oidc:${selected!.issuer}`,
        account_holder_id: holders.get(
          body.external_sub === 'same-subject'
            ? selected!.id
            : selected!.id + '-payer',
        ),
        created: controls.enrollmentCreated,
      });
    }
    if (path === '/member-auth/proof/exchange') {
      observed.proofExchanges.push(body.attempt_id);
      const claims = JSON.parse(
        Buffer.from(body.proof_token.split('.')[1], 'base64url').toString(),
      );
      expect(claims.iss).toBe(selected!.issuer);
      const id = attempts.get(body.attempt_id) ?? randomUUID();
      attempts.set(body.attempt_id, id);
      sessions.set(id, {
        holder: holders.get(
          claims.sub === 'same-subject'
            ? selected!.id
            : selected!.id + '-payer',
        )!,
        provider: selected!.id,
        subject: `oidc:${selected!.issuer}:${claims.sub}`,
        revoked: false,
        ...(sessions.get(id)?.endsAt !== undefined
          ? { endsAt: sessions.get(id)!.endsAt }
          : controls.sessionLifetimeMs !== undefined
            ? { endsAt: Date.now() + controls.sessionLifetimeMs }
            : {}),
      });
      return Response.json(material(id));
    }
    const ended = (session?: { endsAt?: number }) =>
      session?.endsAt !== undefined && session.endsAt <= Date.now();
    if (path === '/member-auth/refresh') {
      observed.refreshes++;
      const prefix = 'fixture-refresh-';
      const id = body.refresh_token.slice(prefix.length, prefix.length + 36);
      if (sessions.get(id)?.revoked || ended(sessions.get(id)))
        return Response.json(
          {
            code: 'member_auth_session_revoked',
            message: 'Fixture revoked',
            correlation_id: randomUUID(),
          },
          { status: 401 },
        );
      if (controls.refreshFailure)
        return Response.json(
          {
            code: controls.refreshFailure.code,
            message: 'session expired',
            correlation_id: randomUUID(),
          },
          { status: controls.refreshFailure.status },
        );
      const refreshed = material(id, observed.refreshes);
      return Response.json(
        controls.refreshExpiresIn === undefined
          ? refreshed
          : { ...refreshed, expires_in: controls.refreshExpiresIn },
      );
    }
    const sessionId = headers.get('x-member-session-id')!;
    const session = sessions.get(sessionId);
    if (!session || session.revoked || ended(session))
      return Response.json(
        {
          code: 'member_auth_session_revoked',
          message: 'Fixture revoked',
          correlation_id: randomUUID(),
        },
        { status: 401 },
      );
    if (path === '/member-auth/session') observed.sessionChecks++;
    if (path === '/member-auth/session' && controls.sessionDelayMs)
      await new Promise((resolve) =>
        setTimeout(resolve, controls.sessionDelayMs),
      );
    if (path === '/member-auth/session')
      return Response.json({
        session_id: sessionId,
        account_holder_id: session.holder,
        provider_subject: session.subject,
        expires_at: new Date(
          session.endsAt ?? Date.now() + 3600_000,
        ).toISOString(),
        action_readiness: {
          authorization_method: 'external_oidc',
          setup_status: 'externally_managed',
          action_authorization_enabled: true,
          requires_fresh_proof: true,
          provider_status: 'not_checked',
        },
      });
    if (path === '/member-auth/sign-out') {
      session.revoked = true;
      observed.logouts.push(sessionId);
      return new Response(null, { status: 204 });
    }
    if (path === '/account-holders/self')
      return Response.json({
        id: session.holder,
        state: 'active',
        merchant_role_state: 'none',
      });
    const wallet = {
      id: walletIds.get(
        [...holders.entries()].find(([, id]) => id === session.holder)![0],
      ),
      tenant_id: tenantId,
      account_holder_id: controls.wrongWalletOwner
        ? randomUUID()
        : session.holder,
      address: walletAddress(session.holder),
      chain_id: chainId,
      chain: { ...chain, ref: controls.walletChainRef ?? chain.ref },
      state: 'active',
      monitoring_status: 'ready',
    };
    if (path === '/account-holders/self/wallets')
      return Response.json({ data: [wallet] });
    if (path === '/account-holders/self/wallet-readiness')
      return Response.json({
        status: controls.aggregateWalletStatus ?? 'ready',
        wallets: [wallet],
        chains: [
          {
            wallet_id: wallet.id,
            chain: wallet.chain,
            ready: controls.walletChainReady ?? true,
            monitoring_status:
              (controls.walletChainReady ?? true) ? 'ready' : 'catching_up',
          },
        ],
      });
    if (path === '/account-holders/self/wallet-provision') {
      observed.provisioningKeys.push(headers.get('idempotency-key')!);
      return Response.json({ status: 'processing' });
    }
    if (path === '/account-holders/self/balance' && controls.balanceDelayMs)
      await new Promise((resolve) =>
        setTimeout(resolve, controls.balanceDelayMs),
      );
    if (path === '/account-holders/self/balance' && controls.balanceFailure) {
      const failure = controls.balanceFailure;
      return Response.json(
        {
          code: failure.code,
          message: 'Synthetic upstream private detail',
          correlation_id: 'fixture-balance-pending',
          details: { internal: 'fixture-private' },
        },
        {
          status: failure.status,
          headers: failure.retryAfter
            ? { 'Retry-After': failure.retryAfter }
            : {},
        },
      );
    }
    if (path === '/account-holders/self/balance')
      return Response.json({ balances: [], data_freshness: [] });
    if (
      path === '/account-holders/self/transactions' &&
      controls.activityFailure
    ) {
      const failure = controls.activityFailure;
      return Response.json(
        {
          code: failure.code,
          message: 'Synthetic upstream private detail',
          correlation_id: 'fixture-activity-pending',
        },
        {
          status: failure.status,
          headers: failure.retryAfter
            ? { 'Retry-After': failure.retryAfter }
            : {},
        },
      );
    }
    if (path === '/account-holders/self/transactions') {
      observed.activityReads.push({
        holder: session.holder,
        cursor: url.searchParams.get('cursor'),
      });
      return Response.json({ data: [], next_cursor: null, has_more: false });
    }
    if (path === '/account-holders/self/consents')
      return Response.json({
        account_holder_id: session.holder,
        consents_current: true,
        current_policies: [],
        missing_consents: [],
        accepted: [],
        first_use_completed: true,
      });
    if (path === '/account-holders/self/sandbox-banking-context')
      return Response.json({
        account_holder_id: session.holder,
        savings_bank_account_id: `savings-${session.holder}`,
        checking_bank_account_id: `checking-${session.holder}`,
        pool_bank_account_id: `pool-${session.holder}`,
        settlement_bank_account_id: `settlement-${session.holder}`,
        destination_account: {},
      });
    if (path === '/funding-requests' && options?.method === 'POST') {
      const key = headers.get('idempotency-key')!;
      observed.fundingKeys.push(key);
      expect(body.account_holder_id).toBe(session.holder);
      expect(body.destination_address).toBe(wallet.address);
      expect(body.source_bank_account_id).toBe(`savings-${session.holder}`);
      expect(body.pool_bank_account_id).toBe(`pool-${session.holder}`);
      expect(body.chain).toEqual({ kind: 'evm', chain_id: 43113 });
      expect(body.stablecoin).toBe('dUSDC');
      let result = [...funding.values()].find(
        (item) => item.idempotency_key === key,
      );
      if (!result) {
        result = {
          id: randomUUID(),
          tenant_id: tenantId,
          workspace_id: workspaceId,
          account_holder_id: session.holder,
          chain,
          amount: body.fiat_amount,
          currency: 'USD',
          state: 'pending_issuance',
          failure_reason_code: null,
          x_partner_reference: null,
          quote_id: null,
          quote_rate: null,
          quote_stablecoin_amount: null,
          quote_partner_fee_fiat: null,
          bank_debit_transfer_id: null,
          partner_status: null,
          last_event_at: null,
          metadata: null,
          settlement_order: 'hold_first',
          idempotency_key: key,
          correlation_id: randomUUID(),
          ramp_profile: 'sandbox',
          transaction_hash: null,
          hosted_redirect_url: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          settled_at: null,
        };
        funding.set(result.id, result);
      }
      if (controls.fundingResponseLost)
        throw new TypeError('Synthetic funding response loss after acceptance');
      return Response.json(result);
    }
    if (path === '/funding-requests')
      return Response.json({
        data: controls.fundingListEmpty
          ? []
          : [...funding.values()].filter(
              (item) => item.account_holder_id === session.holder,
            ),
        next_cursor: null,
        has_more: false,
      });
    const fundingMatch = /^\/funding-requests\/([^/]+)$/.exec(path);
    if (fundingMatch) {
      const result = funding.get(fundingMatch[1]!)!;
      return Response.json({
        ...result,
        ...(controls.wrongFundingHolder
          ? { account_holder_id: randomUUID() }
          : {}),
      });
    }
    if (path === '/payment-requests' && options?.method === 'POST') {
      const key = headers.get('idempotency-key')!;
      observed.requestKeys.push(key);
      expect(Object.keys(body.payer)).toEqual(['account_holder_id']);
      expect(body.require_member_payer).toBe(true);
      expect(body.notify_recipient).toBe(false);
      expect(body.token_deployment_id).toBe(tokenId);
      const id = requestAttempts.get(key) ?? randomUUID();
      requestAttempts.set(key, id);
      if (!requests.has(id))
        requests.set(id, {
          id,
          requester_id: session.holder,
          payer_id: body.payer.account_holder_id,
          amount: body.amount,
          token_deployment_id: tokenId,
          memo: body.memo,
          state: 'pending',
          spawned_txn_id: null,
        });
      if (controls.requestResponseLost)
        throw new TypeError('Synthetic accepted request response loss');
      return Response.json(requests.get(id));
    }
    if (path === '/payment-requests') {
      observed.requestLists++;
      return Response.json({
        data: [...requests.values()].filter((item) =>
          [item.requester_id, item.payer_id].includes(session.holder),
        ),
        has_more: false,
        next_cursor: null,
      });
    }
    const requestMatch =
      /^\/payment-requests\/([^/]+)(?:\/(approve|cancel|decline))?$/.exec(path);
    if (requestMatch) {
      const item = requests.get(requestMatch[1]!);
      if (!item || ![item.requester_id, item.payer_id].includes(session.holder))
        return Response.json(
          {
            code: 'not_found',
            message: 'Synthetic absent',
            request_id: randomUUID(),
          },
          { status: 404 },
        );
      const action = requestMatch[2];
      if (!action) return Response.json(item);
      if (action === 'approve') {
        expect(item.payer_id).toBe(session.holder);
        expect(headers.get('x-account-holder-id')).toBe(session.holder);
        expect(headers.get('x-sender-wallet-id')).toBe(wallet.id);
        const key = headers.get('idempotency-key')!;
        observed.approvalKeys.push(key);
        const id = item.spawned_txn_id ?? randomUUID();
        item.state = 'approved';
        item.spawned_txn_id = id;
        if (!payments.has(id))
          payments.set(id, {
            id,
            tenant_id: tenantId,
            channel: 'member',
            chain_id: chainId,
            chain,
            tx_ref: null,
            from_wallet_id: wallet.id!,
            from_wallet_address: wallet.address,
            to_account_holder_id: item.requester_id!,
            open_compliance_case_id: null,
            from_account_holder_id: item.payer_id!,
            to_address: walletAddress(item.requester_id!),
            to_wallet_id: walletIds.get(
              [...holders.entries()].find(
                ([, id]) => id === item.requester_id,
              )![0],
            )!,
            token_deployment_id: tokenId,
            token_symbol: 'dUSDC',
            gross_amount: item.amount!,
            net_amount: item.amount!,
            fee_snapshot: [],
            fee_schedule_ref: {},
            memo: item.memo!,
            display_type: 'p2p_send',
            status: 'pending_sign',
            status_canonical: 'pending',
            failure_reason_code: null,
            failure_reason_detail: null,
            is_retryable: null,
            idempotency_key: key,
            correlation_id: randomUUID(),
            signing_expires_at: new Date(Date.now() + 300000).toISOString(),
            created_at: new Date().toISOString(),
            finalized_at: null,
          });
        if (controls.approveDelayMs)
          // Honors the caller's deadline like a real transport; the approval is already accepted.
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, controls.approveDelayMs);
            options?.signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(options.signal!.reason);
            });
          });
        if (controls.approvalResponseLost)
          throw new TypeError(
            'Synthetic approval response loss after acceptance',
          );
        return Response.json(payments.get(id));
      }
      if (action === 'cancel') expect(item.requester_id).toBe(session.holder);
      else expect(item.payer_id).toBe(session.holder);
      item.state = action === 'cancel' ? 'cancelled' : 'declined';
      return Response.json(item);
    }
    const recoveryMatch =
      /^\/account-holders\/self\/payments\/([^/]+)\/(recovery|cancel)$/.exec(
        path,
      );
    if (recoveryMatch) {
      const payment = payments.get(recoveryMatch[1]!);
      if (
        !payment ||
        ![
          payment.from_account_holder_id,
          payment.to_account_holder_id,
        ].includes(session.holder)
      )
        return Response.json(
          {
            code: 'not_found',
            message: 'Synthetic absent',
            request_id: randomUUID(),
          },
          { status: 404 },
        );
      const sender = payment.from_account_holder_id === session.holder;
      if (recoveryMatch[2] === 'cancel') {
        expect(options?.method).toBe('POST');
        expect(headers.get('idempotency-key')).toBeTruthy();
        if (!sender)
          return Response.json(
            {
              code: 'not_found',
              message: 'Synthetic absent',
              request_id: randomUUID(),
            },
            { status: 404 },
          );
        if (
          payment.status !== 'cancelled' &&
          (payment.status !== 'pending_sign' || payment.tx_ref)
        )
          return Response.json(
            {
              code: 'invalid_state',
              message: 'Synthetic post-sign refusal',
              request_id: randomUUID(),
            },
            { status: 422 },
          );
        payment.status = 'cancelled';
        payment.status_canonical = 'failed';
        payment.finalized_at = new Date().toISOString();
      }
      const pending = payment.status === 'pending_sign' && !payment.tx_ref;
      const expired = Date.parse(payment.signing_expires_at!) <= Date.now();
      return Response.json({
        payment,
        state:
          payment.status === 'cancelled'
            ? 'cancelled'
            : payment.status === 'confirmed'
              ? 'completed'
              : pending
                ? expired
                  ? 'approval_expired'
                  : 'awaiting_approval'
                : 'processing',
        can_continue: sender && pending && !expired,
        can_cancel: sender && pending,
      });
    }
    const paymentMatch = /^\/payments\/([^/]+)$/.exec(path);
    if (paymentMatch) {
      const payment = payments.get(paymentMatch[1]!);
      if (
        !payment ||
        ![
          payment.from_account_holder_id,
          payment.to_account_holder_id,
        ].includes(session.holder)
      )
        return Response.json(
          {
            code: 'not_found',
            message: 'Synthetic absent',
            request_id: randomUUID(),
          },
          { status: 404 },
        );
      return Response.json({
        ...payment,
        ...(controls.wrongPaymentPayer
          ? { from_account_holder_id: randomUUID() }
          : {}),
        ...(controls.wrongPaymentAmount ? { gross_amount: '999' } : {}),
        ...(controls.wrongPaymentWallet
          ? { from_wallet_id: randomUUID() }
          : {}),
      });
    }
    if (path === '/member-actions') {
      const payment = payments.get(body.resource_id)!;
      expect(payment.from_account_holder_id).toBe(session.holder);
      expect(body.resource_type).toBe('payment');
      expect(body.action).toBe('sign');
      observed.actionPayments.push(payment.id);
      const token = randomUUID();
      actions.set(token, { sessionId, paymentId: payment.id });
      const p = settings.providers.find((p) => p.id === session.provider)!;
      return Response.json({
        authorization_method: 'external_oidc',
        action_token: token,
        nonce: randomUUID(),
        issuer: p.issuer,
        audience: p.clientId,
        max_auth_age_seconds: 120,
        required_acr_values: ['fixture:strong'],
        required_amr_values: ['mfa'],
        expires_at: new Date(Date.now() + 300000).toISOString(),
      });
    }
    if (path === '/member-actions/external/complete') {
      observed.actionCompletions++;
      const action = actions.get(body.action_token)!;
      expect(action.sessionId).toBe(sessionId);
      if (controls.completionUnavailable)
        throw new TypeError('Synthetic fresh proof response loss');
      return Response.json({
        signing_exchange_code: 'fixture-one-use-' + action.paymentId,
        signing_url: controls.wrongSigningOrigin
          ? 'https://evil.example.test/sign'
          : settings.signingOrigin + '/sign',
        expires_at: new Date(Date.now() + 60000).toISOString(),
      });
    }
    throw new Error('Unexpected customer API operation in controlled test');
  };
  return {
    settings,
    fetchImpl,
    controls,
    observed,
    holders,
    walletIds,
    asset,
    requests,
    payments,
    funding,
    /** Produces only a synthetic authorization code; the actual BFF must perform genuine PKCE/JWT checks. */
    callback(authorizationUrl: string, subject = 'same-subject') {
      const url = new URL(authorizationUrl),
        code = randomUUID();
      const p = settings.providers.find(
        (item) => new URL(item.issuer).origin === url.origin,
      )!;
      codes.set(code, {
        nonce: url.searchParams.get('nonce')!,
        challenge: url.searchParams.get('code_challenge')!,
        provider: p.id,
        subject,
        redirect: url.searchParams.get('redirect_uri')!,
      });
      const callback = new URL(url.searchParams.get('redirect_uri')!);
      return `${callback.pathname}?state=${url.searchParams.get('state')}&code=${code}`;
    },
  };
}
