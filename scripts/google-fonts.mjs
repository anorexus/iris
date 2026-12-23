// Refresh the Google Fonts family list bundled in the plugin (it has no network access): node scripts/google-fonts.mjs
import { writeFile } from 'node:fs/promises';

const res = await fetch('https://fonts.google.com/metadata/fonts');
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const text = await res.text();
const names = JSON.parse(text.slice(text.indexOf('{'))).familyMetadataList.map((f) => f.family).sort();
await writeFile(new URL('../packages/plugin/src/google-fonts.json', import.meta.url), `${JSON.stringify(names)}\n`);
console.log(`${names.length} families`);
