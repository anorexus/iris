import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-ignore: plain JS build script
import { irisVersion } from '../scripts/version.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MANIFEST = path.join(ROOT, 'packages/extension/dist/manifest.json');
const UI = path.join(ROOT, 'packages/plugin/dist/ui.html');
const at = (tag: string) => irisVersion({ env: {}, describe: () => tag });

describe('version', () => {
  it('uses IRIS_VERSION in the release workflows', () => {
    expect(irisVersion({ env: { IRIS_VERSION: '0.1.9' } })).toEqual({ number: '0.1.9', label: '0.1.9' });
    expect(() => irisVersion({ env: { IRIS_VERSION: 'v0.1.9' } })).toThrow('must look like');
  });

  it('uses the release version only on the unchanged release commit', () => {
    expect(at('v0.1.8')).toEqual({ number: '0.1.8', label: '0.1.8' });
    expect(at('v0.1.8-2-g8f146f2')).toEqual({ number: '0.1.8', label: '0.1.8-dev' });
    expect(at('v0.1.8-dirty')).toEqual({ number: '0.1.8', label: '0.1.8-dev' });
  });

  it('falls back to the source manifest without tags', async () => {
    const { version } = JSON.parse(await readFile(path.join(ROOT, 'packages/extension/static/manifest.json'), 'utf8'));
    expect(at('')).toEqual({ number: version, label: `${version}-dev` });
  });

  it.skipIf(!existsSync(MANIFEST) || !existsSync(UI))('builds the extension and the plugin with the same version', async () => {
    const manifest = JSON.parse(await readFile(MANIFEST, 'utf8'));
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(await readFile(UI, 'utf8')).toContain(`Version ${manifest.version_name ?? manifest.version}<`);
  });
});
