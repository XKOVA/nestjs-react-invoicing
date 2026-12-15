import { createHash } from 'node:crypto';
import type { MemberProviderId } from '@starter/contracts';
import type { SandboxProvider, SandboxSettings } from './config.js';

/** Financial fences have no automatic expiry. Archive requires a separate reviewed reconciliation procedure. */
export const FINANCIAL_RETENTION_UNTIL = Date.parse('9999-12-31T23:59:59.000Z');
/** Conservative recovery bound inside the published SDK alpha.11 API24h idempotency window. Expiry never deletes a fence. */
export const FINANCIAL_REPLAY_MS = 60 * 60 * 1000;
export interface FinancialEnvironment {
  apiOrigin: string;
  applicationOrigin: string;
  tenantId: string;
  workspaceId: string;
}
/** Encrypted server-only authority/attempt scope. Credential rotation cannot silently move an old attempt to another principal. */
export interface FinancialContext extends FinancialEnvironment {
  providerId: MemberProviderId;
  issuer: string;
  audience: string;
  providerNamespace: string;
  applicationId: string;
  applicationConfigVersion: number;
  publishableKey: string;
  apiKeyId: string;
  credentialFingerprint: string;
}
/** Freezes deployment scope before an application-owned financial attempt is recorded. */
export function financialEnvironment(
  settings: SandboxSettings,
): FinancialEnvironment {
  return {
    apiOrigin: settings.apiUrl,
    applicationOrigin: settings.origin,
    tenantId: settings.tenantId,
    workspaceId: settings.workspaceId,
  };
}
/** Binds retained work to a reviewed registration and exact credential without retaining another plaintext secret. */
export function financialContext(
  settings: SandboxSettings,
  provider: SandboxProvider,
): FinancialContext {
  return {
    ...financialEnvironment(settings),
    providerId: provider.id,
    issuer: provider.issuer,
    audience: provider.clientId,
    providerNamespace: provider.providerNamespace,
    applicationId: provider.applicationId,
    applicationConfigVersion: provider.applicationConfigVersion,
    publishableKey: provider.publishableKey,
    apiKeyId: provider.apiKeyId,
    credentialFingerprint: createHash('sha256')
      .update(provider.apiKey)
      .digest('hex'),
  };
}
/** Old/unbound records fail closed; identity equivalence is never inferred from email or matching public form fields. */
export function sameFinancialBinding(
  left: FinancialContext | undefined,
  right: FinancialContext,
) {
  return !!left && JSON.stringify(left) === JSON.stringify(right);
}
/**
 * How a stored binding relates to the current one, after the caller has matched the member.
 * `current`: identical. `retired`: an earlier registration or key in the same API origin, application
 * origin, tenant and workspace (after a key or connection replacement). `foreign`: anything else,
 * including a missing binding. Equivalence is never inferred, and nothing is re-pointed.
 */
export type BindingStanding = 'current' | 'retired' | 'foreign';
export function bindingStanding(
  stored: FinancialContext | undefined,
  current: FinancialContext,
): BindingStanding {
  if (!stored) return 'foreign';
  if (sameFinancialBinding(stored, current)) return 'current';
  const environment = (value: FinancialEnvironment): FinancialEnvironment => ({
    apiOrigin: value.apiOrigin,
    applicationOrigin: value.applicationOrigin,
    tenantId: value.tenantId,
    workspaceId: value.workspaceId,
  });
  return sameFinancialEnvironment(environment(stored), environment(current))
    ? 'retired'
    : 'foreign';
}
/** Rejects tenant/workspace/origin changes before any retained-resource read or retry. */
export function sameFinancialEnvironment(
  left: FinancialEnvironment | undefined,
  right: FinancialEnvironment,
) {
  return !!left && JSON.stringify(left) === JSON.stringify(right);
}
