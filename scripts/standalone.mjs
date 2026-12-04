import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { spawn } from 'node:child_process';

const target = await mkdtemp(join(tmpdir(), 'xkova-invoicing-standalone-'));
const ignored = new Set([
  'node_modules',
  '.git',
  '.local',
  'dist',
  'coverage',
  'test-results',
  'playwright-report',
]);
async function run(args) {
  const code = await new Promise((resolve) => {
    const child = spawn('npm', args, { cwd: target, stdio: 'inherit' });
    child.on('exit', (code) => resolve(code));
  });
  if (code !== 0) throw new Error(`Standalone npm ${args[0]} failed`);
}
try {
  await cp('.', target, {
    recursive: true,
    filter: (path) =>
      !ignored.has(basename(path)) &&
      (!basename(path).startsWith('.env') || basename(path) === '.env.example'),
  });
  await run(['ci', '--ignore-scripts']);
  await run(['run', 'check']);
  await run(['test']);
  console.log(
    'Independent copied-folder install, checks, build and deterministic tests passed.',
  );
} finally {
  await rm(target, { recursive: true, force: true });
}
