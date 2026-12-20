// Build the MV3 extension into dist/. Usage: node build.mjs [--watch]
import { build, context } from 'esbuild';
import { cp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import Ajv from 'ajv';
import standaloneCode from 'ajv/dist/standalone/index.js';

import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('.', import.meta.url));
const dist = `${here}dist`;
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await mkdir(`${here}src/generated`, { recursive: true });

// Ajv standalone validator (no eval at runtime, MV3 CSP-safe).
const schema = JSON.parse(await readFile(`${here}../ir/schema/capture.schema.json`, 'utf8'));
const ajv = new Ajv({ code: { source: true, esm: true }, strict: false, allErrors: true });
await writeFile(`${here}src/generated/validate.js`, standaloneCode(ajv, ajv.compile(schema)));
await writeFile(`${here}src/generated/validate.d.ts`, 'declare const validate: (data: unknown) => boolean;\nexport default validate;\n');

const common = { bundle: true, target: 'chrome120', sourcemap: 'linked', logLevel: 'info', legalComments: 'none' };
const configs = [
  { ...common, entryPoints: [`${here}src/background.ts`], outfile: `${dist}/background.js`, format: 'esm' },
  { ...common, entryPoints: [`${here}src/popup.ts`], outfile: `${dist}/popup.js`, format: 'esm' },
  { ...common, entryPoints: [`${here}src/viewer.ts`], outfile: `${dist}/viewer.js`, format: 'esm' },
  { ...common, entryPoints: [`${here}src/picker.ts`], outfile: `${dist}/picker.js`, format: 'iife' },
];
await cp(`${here}static`, dist, { recursive: true });
if (process.argv.includes('--watch')) {
  for (const c of configs) await (await context(c)).watch();
  console.log('watching…');
} else {
  await Promise.all(configs.map((c) => build(c)));
  console.log(`built ${dist}`);
}
