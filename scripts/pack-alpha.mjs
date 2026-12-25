// Pack the built extension and plugin into release/iris-alpha.zip, and the extension alone, with its manifest
// at the top level, into release/iris-chrome-store.zip for the Chrome Web Store. Usage: npm run pack (builds first)
// The version comes from the build (scripts/version.mjs).
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { crc32, deflateRawSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(await readFile(path.join(root, 'packages/extension/dist/manifest.json'), 'utf8'));
const version = manifest.version_name ?? manifest.version;
if (!(await readFile(path.join(root, 'packages/plugin/dist/ui.html'), 'utf8')).includes(`Version ${version}<`)) throw new Error(`The plugin was not built as ${version}. Run npm run build.`);
const files = [];
const store = [];
async function add(from, to, list = files) {
  for (const e of await readdir(path.join(root, from), { withFileTypes: true, recursive: true })) {
    if (!e.isFile() || e.name.endsWith('.map')) continue;
    const abs = path.join(e.parentPath, e.name);
    let data = await readFile(abs);
    // The source maps are left out, so drop the comments that point to them.
    if (e.name.endsWith('.js')) data = Buffer.from(data.toString('utf8').replace(/\n\/\/# sourceMappingURL=.*\s*$/, '\n'));
    list.push([`${to}${path.relative(path.join(root, from), abs).split(path.sep).join('/')}`, data]);
  }
}
await add('packages/extension/dist', 'iris/extension/');
await add('packages/plugin/dist', 'iris/plugin/dist/');
await add('packages/extension/dist', '', store);
files.push(['iris/plugin/manifest.json', await readFile(path.join(root, 'packages/plugin/manifest.json'))]);
files.push(['iris/README.txt', Buffer.from(`Iris ${version} (alpha)\r\n\r\nKeep this folder in a permanent place. Chrome and Figma load Iris from it.\r\n\r\nChrome: chrome://extensions > Developer mode on > Load unpacked > select "extension"\r\nFigma desktop: Plugins > Development > Import plugin from manifest > plugin/manifest.json\r\n`)]);
for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  const data = await readFile(path.join(root, f));
  files.push([`iris/${f}`, data]);
  store.push([f, data]);
}

const now = new Date();
const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
function zipOf(entries) {
  entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const body = [], central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const n = Buffer.from(name), z = deflateRawSync(data, { level: 9 });
    // Fields shared by the local and central headers: version, flags (UTF-8 names), method, time, date, crc, sizes, name length, extra length.
    const h = Buffer.alloc(26);
    h.writeUInt16LE(20, 0); h.writeUInt16LE(0x800, 2); h.writeUInt16LE(8, 4); h.writeUInt16LE(time, 6); h.writeUInt16LE(date, 8);
    h.writeUInt32LE(crc32(data), 10); h.writeUInt32LE(z.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(n.length, 22);
    body.push(Buffer.from('PK\x03\x04'), h, n, z);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), h, tail, n);
    offset += 30 + n.length + z.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(entries.length, 4); end.writeUInt16LE(entries.length, 6); end.writeUInt32LE(dir.length, 8); end.writeUInt32LE(offset, 12);
  return Buffer.concat([...body, dir, Buffer.from('PK\x05\x06'), end]);
}
await mkdir(path.join(root, 'release'), { recursive: true });
for (const [name, entries] of [['iris-alpha.zip', files], ['iris-chrome-store.zip', store]]) {
  const zip = zipOf(entries);
  await writeFile(path.join(root, 'release', name), zip);
  console.log(`release/${name}: v${version}, ${entries.length} files, ${(zip.length / 1024).toFixed(0)} KB`);
}
