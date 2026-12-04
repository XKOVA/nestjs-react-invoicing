import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { loadSandboxSettings } from './config.js';
import { createSandboxApp } from './app.js';

/** Explicit sandbox entry point. It never constructs the preview service or loads a .env implicitly. */
async function start() {
  const parsed = z
    .object({
      APP_MODE: z.literal('sandbox'),
      APP_ORIGIN: z.url(),
      PORT: z.coerce.number().int().min(1024).max(65535),
      TLS_KEY_FILE: z.string().min(1),
      TLS_CERT_FILE: z.string().min(1),
    })
    .safeParse(process.env);
  if (!parsed.success)
    throw new Error('Incomplete sandbox hosting configuration');
  const host = parsed.data;
  const url = new URL(host.APP_ORIGIN);
  if (
    url.protocol !== 'https:' ||
    url.origin !== host.APP_ORIGIN ||
    Number(url.port || 443) !== host.PORT
  )
    throw new Error('Sandbox origin and listener must match exactly');
  const settings = await loadSandboxSettings(
    process.env,
    host.APP_ORIGIN,
    'invoicing',
  );
  const app = await createSandboxApp(settings, {
    key: await readFile(host.TLS_KEY_FILE),
    cert: await readFile(host.TLS_CERT_FILE),
  });
  try {
    await app.listen(host.PORT, '127.0.0.1');
    process.stdout.write(
      `Invoicing sandbox member BFF: ${host.APP_ORIGIN}. Provider/session checks are separate from financial acceptance.\n`,
    );
  } catch {
    await app.close();
    throw new Error(
      'Sandbox listener unavailable; existing applications were not changed',
    );
  }
}
start().catch(() => {
  process.stderr.write(
    'Sandbox startup failed. Check the private configuration, exact registrations, migrations and unused listener. No preview fallback was started.\n',
  );
  process.exitCode = 1;
});
