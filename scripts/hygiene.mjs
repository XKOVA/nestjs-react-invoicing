import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const ignored = new Set([
  'node_modules',
  '.git',
  '.local',
  'test-results',
  'playwright-report',
  'coverage',
]);
const failures = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (ignored.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(path);
      continue;
    }
    if (entry.name.startsWith('.env') && entry.name !== '.env.example') {
      failures.push('Real environment file found in distributable tree');
      continue;
    }
    if (/\.(pem|key|p12)$/.test(path)) {
      failures.push('Private key artifact in distributable tree');
      continue;
    }
    if (!/\.(ts|tsx|js|mjs|json|md|html|css|yaml|yml|sql)$/.test(path))
      continue;
    const text = await readFile(path, 'utf8');
    if (
      /-----BEGIN (RSA |EC )?PRIVATE KEY-----/.test(text) ||
      /xkv_(test|live)_[A-Za-z0-9]{32,}/.test(text)
    )
      failures.push(`${path}: possible credential`);
    if (
      path.includes('apps/web') &&
      /@xkova\/sdk|VITE_.*SECRET|VITE_.*API_KEY/.test(text)
    )
      failures.push(`${path}: server boundary violation`);
    if (path.includes('apps/web/dist') && text.includes('SPS_SECRET_SENTINEL'))
      failures.push(`${path}: secret sentinel exposed`);
    if (path.endsWith('.md')) {
      for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) {
        if (!target || /^(https?:|mailto:|#)/.test(target)) continue;
        const { dirname, resolve } = await import('node:path');
        const { access } = await import('node:fs/promises');
        try {
          await access(resolve(dirname(path), target.split('#')[0]));
        } catch {
          failures.push(`${path}: broken link ${target}`);
        }
      }
    }
  }
}
await walk('.');
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else
  console.log(
    'Public source, bundle boundary and documentation-link checks passed. This is not a complete publication review.',
  );
