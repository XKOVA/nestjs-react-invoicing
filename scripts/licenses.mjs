import { readFile } from 'node:fs/promises';
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
const reviewed = new Set([
  'MIT',
  'Apache-2.0',
  'ISC',
  'BSD-3-Clause',
  '0BSD',
  'MPL-2.0',
  'PSF-2.0',
]);
let checked = 0;
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path || entry.link) continue;
  let license = entry.license;
  // These legacy packages omit license metadata but distribute an MIT LICENSE file.
  if (!license && /node_modules\/(busboy|streamsearch)$/.test(path)) {
    const text = await readFile(`${path}/LICENSE`, 'utf8');
    if (
      text.includes('Permission is hereby granted, free of charge') &&
      text.includes('THE SOFTWARE IS PROVIDED "AS IS"')
    )
      license = 'MIT';
  }
  if (!reviewed.has(license))
    throw new Error(`Review missing or changed license: ${path}`);
  checked++;
}
console.log(
  `License metadata/text checked for ${checked} locked entries. Publication notice review remains a release gate.`,
);
