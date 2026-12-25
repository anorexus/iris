// Build the Figma plugin into dist/: code.js (sandbox) and a single ui.html with JS and CSS inlined.
import { build } from 'esbuild';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { irisVersion } from '../../scripts/version.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const dist = `${here}dist`;
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

// The Figma sandbox runs plain JS: bundle as an IIFE with a conservative target.
await build({ entryPoints: [`${here}src/main.ts`], bundle: true, outfile: `${dist}/code.js`, format: 'iife', target: 'es2017', logLevel: 'info', legalComments: 'none' });

const ui = await build({ entryPoints: [`${here}src/ui.ts`], bundle: true, write: false, format: 'iife', target: 'es2020', loader: { '.svg': 'text' }, minify: true, legalComments: 'none' });
const js = ui.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
// Manrope is inlined: the plugin has no network access.
const require = createRequire(import.meta.url);
const fonts = await Promise.all(
  [400, 500, 600].flatMap((weight) =>
    ['latin', 'latin-ext'].map(async (subset) => {
      const file = require.resolve(`@fontsource/manrope/files/manrope-${subset}-${weight}-normal.woff2`);
      const range = subset === 'latin' ? 'U+0000-00FF,U+2000-206F,U+2190-21FF' : 'U+0100-024F,U+1E00-1EFF';
      return `@font-face{font-family:Manrope;font-weight:${weight};unicode-range:${range};src:url(data:font/woff2;base64,${(await readFile(file)).toString('base64')}) format('woff2')}`;
    }),
  ),
);
const css = (await Promise.all(['freya/tokens.css', 'freya/components.css', 'ui.css'].map((f) => readFile(`${here}src/${f}`, 'utf8')))).join('\n');
// Figma Community ships only code.js and ui.html, so the font and icon licences travel inside ui.html.
const notices = (await readFile(`${here}../../THIRD_PARTY_NOTICES.md`, 'utf8')).replace(/-->/g, '');
const { label } = irisVersion();
const html = (await readFile(`${here}src/ui.html`, 'utf8')).replace('</body>', () => `<!--\n${notices}\n-->\n</body>`).replace('{{VERSION}}', label).replace('/*CSS*/', () => `${fonts.join('\n')}\n${css}`).replace('/*JS*/', () => js);
await writeFile(`${dist}/ui.html`, html);
console.log(`built ${dist} (${label}, ui.html ${(html.length / 1024).toFixed(1)} KB)`);
