import { XKOVAApiError } from '@xkova/sdk';
import type { XKOVAMemberResources } from '@xkova/sdk/member-bff';

/** Preflight refusal when the selected wallet's entry for the reviewed chain is not ready yet. */
export const WALLET_CHAIN_NOT_READY_MESSAGE =
  'Your wallet on this chain is still being prepared. Wait until wallet readiness shows this chain ready, then retry.';

/** The member wallet-readiness read exactly as the published SDK returns it. */
export type MemberWalletReadiness = Awaited<
  ReturnType<XKOVAMemberResources['self']['walletReadiness']>
>;

/**
 * True only when the readiness read reports the exact wallet as ready on the exact chain.
 *
 * The aggregate `status` reads `provisioning` whenever monitoring of any one of the member's chains
 * lags, so it must not gate an action on a single chain. Each action here runs on one reviewed chain
 * (the sandbox dUSDC asset is on Avalanche Fuji, chain ref `43113`) and uses that chain's own entry in
 * `chains`. A lagging entry for another chain never blocks it, and an aggregate `provisioning` with a
 * ready entry proceeds.
 *
 * Fails closed: a missing or malformed `chains` array, a different wallet or a different chain is not
 * ready. A ready entry is a point-in-time read, not authorization; the action itself re-checks the
 * wallet and can still refuse with `wallet_monitoring_not_ready` (see {@link isWalletMonitoringNotReady}).
 *
 * @param readiness Result of `resources.self.walletReadiness()` for the current member session.
 * @param walletId The owned canonical wallet selected for this action.
 * @param chainRef The reviewed chain reference, for example `'43113'`.
 */
export function isWalletReadyOnChain(
  readiness: Pick<MemberWalletReadiness, 'chains'>,
  walletId: string,
  chainRef: string,
): boolean {
  const chains: unknown = readiness.chains;
  return (
    Array.isArray(chains) &&
    (chains as MemberWalletReadiness['chains']).some(
      (entry) =>
        entry?.wallet_id === walletId &&
        entry.chain?.ref === chainRef &&
        entry.ready === true,
    )
  );
}

/**
 * Safe browser projection of per-chain readiness, limited to wallets already verified as owned by the
 * current member. Entries for any other wallet ID are dropped; they can never gate an action.
 */
export function projectChainReadiness(
  readiness: Pick<MemberWalletReadiness, 'chains'>,
  ownedWalletIds: ReadonlySet<string>,
) {
  const chains: unknown = readiness.chains;
  if (!Array.isArray(chains)) return [];
  return (chains as MemberWalletReadiness['chains'])
    .filter((entry) => ownedWalletIds.has(entry?.wallet_id))
    .map((entry) => ({
      walletId: entry.wallet_id,
      chainRef: String(entry.chain.ref),
      chainName: String(entry.chain.name),
      ready: entry.ready === true,
      monitoringStatus: String(entry.monitoring_status),
    }));
}

/**
 * XKOVA refused an action because the wallet's monitoring on that chain fell behind
 * (`wallet_monitoring_not_ready`, HTTP 503 with `Retry-After`). This is a refusal before the action
 * ran, not an ambiguous outcome. The BFF never retries the mutation itself; it reports the wait and the
 * member explicitly retries the same retained operation once readiness shows the chain ready.
 */
export function isWalletMonitoringNotReady(error: unknown): boolean {
  return (
    error instanceof XKOVAApiError &&
    error.status === 503 &&
    error.code === 'wallet_monitoring_not_ready'
  );
}
