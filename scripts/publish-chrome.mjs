/**
 * Submit release/iris-chrome-store.zip to the Chrome Web Store, if the extension changed since the version there.
 * Run by .github/workflows/chrome-store.yml. Does nothing while a review is pending: the daily run catches up.
 * Needs CHROME_SERVICE_ACCOUNT (JSON key), CHROME_PUBLISHER_ID, CHROME_EXTENSION_ID and IRIS_VERSION.
 */
import { execFileSync } from 'node:child_process';
import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const API = 'https://chromewebstore.googleapis.com';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
/** Everything that ends up in the store zip. */
export const PACKAGED = ['packages/extension', 'packages/ir', 'assets', 'package-lock.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'scripts/pack-alpha.mjs', 'scripts/version.mjs'];

const realGit = {
  /** True when a packaged file differs between the tag and the checkout. Throws if the tag does not exist. */
  changedSince(tag) {
    return execFileSync('git', ['diff', '--name-only', tag, 'HEAD', '--', ...PACKAGED], { encoding: 'utf8' }).trim() !== '';
  },
  captureFormat(ref) {
    const types = execFileSync('git', ['show', `${ref}:packages/ir/src/types.ts`], { encoding: 'utf8' });
    const version = /IR_VERSION = (\d+)/.exec(types)?.[1];
    if (!version) throw new Error(`No IR_VERSION in ${ref}`);
    return version;
  },
};

function signedJwt({ client_email, private_key }) {
  const now = Math.floor(Date.now() / 1000);
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: client_email, scope: 'https://www.googleapis.com/auth/chromewebstore', aud: TOKEN_URL, iat: now, exp: now + 600 })}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(private_key, 'base64url')}`;
}

const crxVersion = (revision) => revision?.distributionChannels?.[0]?.crxVersion;

/** Returns what happened: { result: 'submitted' | 'skipped', reason }. Throws when something needs fixing. */
export async function publish({ env, zip, fetch = globalThis.fetch, git = realGit, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  for (const k of ['CHROME_SERVICE_ACCOUNT', 'CHROME_PUBLISHER_ID', 'CHROME_EXTENSION_ID', 'IRIS_VERSION']) if (!env[k]) throw new Error(`${k} is not set`);
  const call = async (what, url, init) => {
    const res = await fetch(url, init);
    const text = await res.text();
    if (!res.ok) throw new Error(`${what} failed (${res.status}): ${text.slice(0, 1000)}`);
    return JSON.parse(text || '{}');
  };
  const { access_token } = await call('Sign-in', TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signedJwt(JSON.parse(env.CHROME_SERVICE_ACCOUNT)) }),
  });
  const headers = { authorization: `Bearer ${access_token}` };
  const item = `publishers/${env.CHROME_PUBLISHER_ID}/items/${env.CHROME_EXTENSION_ID}`;
  const status = () => call('Status check', `${API}/v2/${item}:fetchStatus`, { headers });
  const skipped = (reason) => ({ result: 'skipped', reason });

  const now = await status();
  if (now.takenDown || now.warned) throw new Error('The store has flagged Iris. Open the developer dashboard before publishing again.');
  const live = crxVersion(now.publishedItemRevisionStatus);
  if (!live) return skipped('Iris is not live in the store yet. The first version must be approved first.');
  const submitted = now.submittedItemRevisionStatus;
  if (submitted?.state === 'PENDING_REVIEW' || submitted?.state === 'STAGED') return skipped(`Version ${crxVersion(submitted)} is still waiting in the store.`);
  // After a rejection, only submit again once something has changed since the rejected version.
  const last = (submitted?.state === 'REJECTED' && crxVersion(submitted)) || live;
  if (last === env.IRIS_VERSION || !git.changedSince(`v${last}`)) return skipped(`The extension has not changed since ${last}.`);
  if (git.captureFormat(`v${live}`) !== git.captureFormat('HEAD')) {
    throw new Error('The capture format changed. Publish the Figma plugin first, then upload this version in the Chrome dashboard by hand.');
  }

  let { uploadState } = await call('Upload', `${API}/upload/v2/${item}:upload`, { method: 'POST', headers: { ...headers, 'content-type': 'application/zip' }, body: zip });
  for (let i = 0; uploadState === 'IN_PROGRESS' && i < 60; i++) {
    await wait(5000);
    uploadState = (await status()).lastAsyncUploadState;
  }
  if (uploadState !== 'SUCCEEDED') throw new Error(`Upload ended as ${uploadState}`);
  const done = await call('Publish', `${API}/v2/${item}:publish`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' });
  const warnings = (done.warningInfo?.warnings || []).map((w) => ` Warning: ${w.description || w.reason}`).join('');
  return { result: 'submitted', reason: `Version ${env.IRIS_VERSION} is submitted (${done.state}).${warnings}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { result, reason } = await publish({ env: process.env, zip: await readFile('release/iris-chrome-store.zip') });
    console.log(`::notice title=Chrome Web Store: ${result}::${reason}`);
  } catch (e) {
    console.log(`::error title=Chrome Web Store::${e.message.replace(/\r?\n/g, ' ')}`);
    process.exitCode = 1;
  }
}
