/** Write a capture .json for every fixture to test-output/captures/ (for importing into Figma by hand). */
import { mkdir, writeFile } from 'node:fs/promises';
import { launch, captureFixture } from '../tests/browser';
const F = process.argv.slice(2).length ? process.argv.slice(2) : ['boxes', 'typography', 'fonts-webfont', 'card', 'flex', 'svg-icons', 'pseudo-elements', 'landing', 'table-email', 'broken-input'];
const b = await launch();
await mkdir('test-output/captures', { recursive: true });
for (const f of F) {
  const { page, result } = await captureFixture(b, f);
  await page.close();
  await writeFile(`test-output/captures/${f}.json`, JSON.stringify(result));
  console.log(`test-output/captures/${f}.json  ${result.stats.nodes} layers`);
}
await b.close();
