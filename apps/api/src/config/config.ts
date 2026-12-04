import { z } from 'zod';

const schema = z.object({
  APP_MODE: z.enum(['preview', 'sandbox']).default('preview'),
  APP_ORIGIN: z.url().default('https://localhost:3444'),
  PORT: z.coerce.number().int().min(1024).max(65535).default(3444),
});
/** Validates public hosting settings; preview refuses every live credential. */
export function loadConfig(env: NodeJS.ProcessEnv) {
  const config = schema.parse(env);
  const origin = new URL(config.APP_ORIGIN);
  if (origin.protocol !== 'https:' || origin.origin !== config.APP_ORIGIN)
    throw new Error('APP_ORIGIN must be an exact HTTPS origin');
  if (
    config.APP_MODE === 'preview' &&
    Object.entries(env).some(
      ([key, value]) => value && /^(XKOVA_|AUTH0_|COGNITO_|OIDC_)/.test(key),
    )
  ) {
    throw new Error(
      'Preview refuses live provider/XKOVA configuration. Use a clean environment.',
    );
  }
  if (
    env.XKOVA_API_URL &&
    ![
      'https://sandbox-api.xkova.com',
      'https://sandbox-api.xkova.com/v1',
    ].includes(env.XKOVA_API_URL)
  )
    throw new Error('Only the XKOVA sandbox URL is permitted');
  if (env.XKOVA_API_KEY && !env.XKOVA_API_KEY.startsWith('xkv_test_'))
    throw new Error('Only sandbox API keys are permitted');
  if (config.APP_MODE === 'sandbox')
    throw new Error(
      'Live startup uses the explicit npm run start:sandbox entry point and validated server-only configuration. See docs/live-integration.md. No fixture fallback is permitted.',
    );
  return {
    mode: config.APP_MODE,
    origin: config.APP_ORIGIN,
    port: config.PORT,
  } as const;
}
