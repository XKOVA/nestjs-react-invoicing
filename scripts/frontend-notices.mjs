import { readFile, mkdir, writeFile } from 'node:fs/promises';
const notices = [
  'Third-party licenses for the generated XKOVA starter browser bundle.\n',
];
for (const name of [
  'react',
  'react-dom',
  'scheduler',
  'sonner',
  'zod',
  'vite',
  '@tourkit/react',
  '@tourkit/core',
  '@floating-ui/dom',
  '@floating-ui/core',
  '@floating-ui/utils',
]) {
  const root = `node_modules/${name}`;
  const pkg = JSON.parse(await readFile(`${root}/package.json`, 'utf8'));
  let text;
  for (const file of ['LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
    try {
      text = await readFile(`${root}/${file}`, 'utf8');
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (!text) throw new Error(`Missing browser dependency license: ${name}`);
  notices.push(`\n--- ${name}@${pkg.version} ---\n${text}`);
}
await mkdir('apps/web/public', { recursive: true });
await writeFile('apps/web/public/THIRD_PARTY_NOTICES.txt', notices.join('\n'));
