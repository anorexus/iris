// Build the Figma plugin into dist/: code.js (sandbox) and a single ui.html with JS and CSS inlined.
import { build } from 'esbuild';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const dist = `${here}dist`;
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

// The Figma sandbox runs plain JS: bundle as an IIFE with a conservative target.
await build({ entryPoints: [`${here}src/main.ts`], bundle: true, outfile: `${dist}/code.js`, format: 'iife', target: 'es2017', logLevel: 'info', legalComments: 'none' });

const ui = await build({ entryPoints: [`${here}src/ui.ts`], bundle: true, write: false, format: 'iife', target: 'es2020', minify: true, legalComments: 'none' });
const js = ui.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = await readFile(`${here}src/ui.css`, 'utf8');
const html = (await readFile(`${here}src/ui.html`, 'utf8')).replace('/*CSS*/', () => css).replace('/*JS*/', () => js);
await writeFile(`${dist}/ui.html`, html);
console.log(`built ${dist} (ui.html ${(html.length / 1024).toFixed(1)} KB)`);
