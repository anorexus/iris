/** Dev helper: npx tsx-free run via vitest is awkward, so this is executed with esbuild-bundled node. */
import { writeFile, mkdir } from 'node:fs/promises';
import { launch, captureFixture } from '../tests/browser';
const [name = 'typography', selector] = process.argv.slice(2);
const b = await launch();
try {
  const { result } = await captureFixture(b, name, { selector });
  await mkdir('test-output', { recursive: true });
  await writeFile(`test-output/${name}.json`, JSON.stringify(result, null, 1));
  const { pngBase64, ...shot } = result.screenshot;
  console.log(JSON.stringify({ stats: result.stats, shot, fonts: result.fonts, warnings: result.warnings }, null, 1));
} finally {
  await b.close();
}
