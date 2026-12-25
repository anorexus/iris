// Build the MV3 extension into dist/. Usage: node build.mjs [--watch]
import { build, context } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { irisVersion } from '../../scripts/version.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const dist = `${here}dist`;
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });


const common = { bundle: true, target: 'chrome120', sourcemap: 'linked', logLevel: 'info', legalComments: 'none' };
const configs = [
  { ...common, entryPoints: [`${here}src/background.ts`], outfile: `${dist}/background.js`, format: 'esm' },
  { ...common, entryPoints: [`${here}src/popup.ts`], outfile: `${dist}/popup.js`, format: 'esm' },
  { ...common, entryPoints: [`${here}src/viewer.ts`], outfile: `${dist}/viewer.js`, format: 'esm' },
  ...['panel', 'picker', 'resizer'].map((name) => ({ ...common, entryPoints: [`${here}src/${name}.ts`], outfile: `${dist}/${name}.js`, format: 'iife', loader: { '.svg': 'text', '.html': 'text', '.css': 'text', '.woff2': 'binary' } })),
];
await cp(`${here}static`, dist, { recursive: true });
const { number, label } = irisVersion();
const manifest = JSON.parse(await readFile(`${here}static/manifest.json`, 'utf8'));
await writeFile(`${dist}/manifest.json`, JSON.stringify({ ...manifest, version: number, ...(label !== number && { version_name: label }) }, null, 2) + '\n');
// Icons live in the repo-level assets folder; the extension pages load them from icons/.
await cp(`${here}../../assets`, `${dist}/icons`, { recursive: true });
// Manrope is bundled: the popup loads nothing from the network.
const require = createRequire(import.meta.url);
for (const weight of [400, 500, 600]) {
  await cp(require.resolve(`@fontsource/manrope/files/manrope-latin-${weight}-normal.woff2`), `${dist}/fonts/manrope-${weight}.woff2`);
}
if (process.argv.includes('--watch')) {
  for (const c of configs) await (await context(c)).watch();
  console.log('watching…');
} else {
  await Promise.all(configs.map((c) => build(c)));
  console.log(`built ${dist} (${label})`);
}
