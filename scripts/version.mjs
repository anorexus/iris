/**
 * The version that both the extension and the plugin are built with, so the two always match.
 * - IRIS_VERSION when set (the release workflows set it).
 * - On an unchanged release commit: that release's version.
 * - Anywhere else: the last release plus "-dev". Without tags, the version in the extension's source manifest.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function describeHead(line) {
  try {
    return execFileSync('git', ['describe', '--tags', '--dirty', '--match', `v${line}.*`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return ''; // no git, or no release in this major.minor yet
  }
}

/** `number` is what Chrome accepts in a manifest (digits and dots). `label` is what people see. */
export function irisVersion({ env = process.env, describe = describeHead } = {}) {
  const set = env.IRIS_VERSION;
  if (set) {
    if (!/^\d+\.\d+\.\d+$/.test(set)) throw new Error(`IRIS_VERSION must look like 1.2.3, not "${set}"`);
    return { number: set, label: set };
  }
  const { version } = JSON.parse(readFileSync(`${root}packages/extension/static/manifest.json`, 'utf8'));
  const [, number, rest] = /^v(\d+\.\d+\.\d+)(.*)$/.exec(describe(version.split('.').slice(0, 2).join('.'))) || [null, version, '-'];
  return { number, label: rest ? `${number}-dev` : number };
}
