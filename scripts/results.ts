/** Print a markdown table of capture results for every fixture (used for tests/results.md). */
import { launch, captureFixture } from '../tests/browser';
import { validateCapture } from '../packages/ir/src';
const F = ['boxes', 'typography', 'fonts-webfont', 'card', 'flex', 'svg-icons', 'pseudo-elements', 'landing', 'table-email', 'broken-input'];
const b = await launch();
console.log(`Browser: ${b.version()}\n`);
console.log('| Fixture | Schema | Nodes | Frames | Text | Lines | Images | SVG | Warnings (err/warn/info) | ms |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const f of F) {
  const { page, result: c } = await captureFixture(b, f);
  await page.close();
  let lines = 0;
  const walk = (n: any) => { if (n.type === 'text') lines += n.lines.length; (n.children || []).forEach(walk); };
  walk(c.root);
  const w = (s: string) => c.warnings.filter((x) => x.severity === s).length;
  const s = c.stats;
  console.log(`| ${f} | ${validateCapture(JSON.parse(JSON.stringify(c))).ok ? 'valid' : 'INVALID'} | ${s.nodes} | ${s.frames} | ${s.texts} | ${lines} | ${s.images} | ${s.svgs} | ${w('error')}/${w('warning')}/${w('info')} | ${s.durationMs} |`);
}
await b.close();
