import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { memberProviderIdSchema } from '@starter/contracts';
import {
  parseAllowedApiOrigins,
  resolveApiOrigin,
  resolveSigningOrigin,
} from './xkova-origins.js';

const httpsUrl = z
  .url()
  .refine((value) => new URL(value).protocol === 'https:');
const providerSchema = z
  .object({
    /** `auth0`, `cognito`, or `oidc` for any other OpenID Connect provider. */
    id: memberProviderIdSchema,
    issuer: httpsUrl,
    providerNamespace: z.string().min(1).max(512),
    clientId: z.string().min(1),
    clientSecret: z.string().min(1),
    jwksUri: httpsUrl,
    applicationId: z.uuid(),
    publishableKey: z.string().min(20),
    apiKey: z.string().startsWith('xkv_test_'),
    apiKeyId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    applicationConfigVersion: z.number().int().positive(),
    actionConnection: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .optional(),
  })
  .strict()
  .refine((provider) => provider.id === 'auth0' || !provider.actionConnection);
const providersSchema = z
  .array(providerSchema)
  .min(1)
  .max(3)
  .refine(
    (providers) =>
      new Set(providers.map((provider) => provider.id)).size ===
      providers.length,
    'Provider IDs must be unique',
  );
const environmentSchema = z.object({
  DATABASE_URL: z.string().min(1),
  OIDC_CONFIG_FILE: z.string().min(1),
  RECORD_ENCRYPTION_KEY: z.string().regex(/^[a-f0-9]{64}$/),
  CSRF_SECRET: z.string().regex(/^[a-f0-9]{64}$/),
  XKOVA_API_URL: z.string().min(1),
  XKOVA_ALLOWED_API_ORIGINS: z.string().optional(),
  XKOVA_WORKSPACE_ID: z.uuid(),
  XKOVA_WEBHOOK_OBSERVER_API_KEY: z.string().startsWith('xkv_test_').optional(),
  XKOVA_WEBHOOK_TENANT_ID: z.uuid().optional(),
  XKOVA_WEBHOOK_SECRET: z.string().min(20).max(512).optional(),
  XKOVA_TENANT_ID: z.uuid(),
  XKOVA_SIGNING_ORIGIN: z.string().optional(),
});
export type SandboxProvider = z.infer<typeof providerSchema>;
export interface SandboxSettings {
  origin: string;
  starter: string;
  databaseUrl: string;
  encryptionKey: Buffer;
  csrfSecret: Buffer;
  /** Exact XKOVA API origin: the built-in sandbox origin or one listed in `XKOVA_ALLOWED_API_ORIGINS`. */
  apiUrl: string;
  workspaceId: string;
  tenantId: string;
  /** Exact hosted signing page origin; defaults to https://sign.xkova.com. */
  signingOrigin: string;
  providers: SandboxProvider[];
  webhookSecret?: string;
  webhookObserverApiKey?: string;
  webhookTenantId?: string;
}

/**
 * Loads confidential server-only configuration, rejecting production endpoints,
 * unlisted XKOVA API origins and unvalidated provider selectors.
 */
export async function loadSandboxSettings(
  env: NodeJS.ProcessEnv,
  origin: string,
  starter: string,
): Promise<SandboxSettings> {
  const applicationOrigin = new URL(origin);
  if (
    applicationOrigin.protocol !== 'https:' ||
    applicationOrigin.origin !== origin ||
    !/^[a-z][a-z0-9-]{0,80}$/.test(starter)
  )
    throw new Error('Invalid sandbox application origin or namespace');
  const config = environmentSchema.safeParse(env);
  if (!config.success)
    throw new Error(
      'Incomplete sandbox backend configuration; see docs/live-integration.md',
    );
  const apiUrl = resolveApiOrigin(
    config.data.XKOVA_API_URL,
    parseAllowedApiOrigins(config.data.XKOVA_ALLOWED_API_ORIGINS),
  );
  const signingOrigin = resolveSigningOrigin(config.data.XKOVA_SIGNING_ORIGIN);
  let providers: SandboxProvider[];
  try {
    providers = providersSchema.parse(
      JSON.parse(await readFile(config.data.OIDC_CONFIG_FILE, 'utf8')),
    );
  } catch {
    throw new Error('Invalid private provider configuration file');
  }
  if (
    config.data.XKOVA_WEBHOOK_TENANT_ID &&
    config.data.XKOVA_WEBHOOK_TENANT_ID !== config.data.XKOVA_TENANT_ID
  )
    throw new Error('Webhook tenant must equal application tenant');
  if (
    Boolean(config.data.XKOVA_WEBHOOK_SECRET) !==
      Boolean(config.data.XKOVA_WEBHOOK_OBSERVER_API_KEY) ||
    Boolean(config.data.XKOVA_WEBHOOK_SECRET) !==
      Boolean(config.data.XKOVA_WEBHOOK_TENANT_ID)
  )
    throw new Error(
      'Webhook secret, separate observer key and exact tenant must be configured together',
    );
  return {
    origin,
    starter,
    databaseUrl: config.data.DATABASE_URL,
    apiUrl,
    workspaceId: config.data.XKOVA_WORKSPACE_ID,
    webhookSecret: config.data.XKOVA_WEBHOOK_SECRET,
    webhookObserverApiKey: config.data.XKOVA_WEBHOOK_OBSERVER_API_KEY,
    webhookTenantId: config.data.XKOVA_WEBHOOK_TENANT_ID,
    tenantId: config.data.XKOVA_TENANT_ID,
    signingOrigin,
    encryptionKey: Buffer.from(config.data.RECORD_ENCRYPTION_KEY, 'hex'),
    csrfSecret: Buffer.from(config.data.CSRF_SECRET, 'hex'),
    providers,
  };
}
