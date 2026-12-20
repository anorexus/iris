// Bundle a TS script with esbuild and run it: node scripts/run.mjs scripts/capture-fixture.ts args...
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
const [entry, ...args] = process.argv.slice(2);
const out = 'test-output/.run.mjs';
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: out, external: ['playwright', 'playwright-core', 'ajv'], logLevel: 'error' });
const r = spawnSync(process.execPath, [out, ...args], { stdio: 'inherit' });
process.exit(r.status ?? 1);
