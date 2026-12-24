/** The Chrome Web Store submission script, against a fake store. */
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS script without types
import { publish } from '../scripts/publish-chrome.mjs';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = {
  CHROME_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'ci@example.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }),
  CHROME_PUBLISHER_ID: 'pub', CHROME_EXTENSION_ID: 'ext', IRIS_VERSION: '0.1.9',
};
const revision = (state: string, crxVersion: string) => ({ state, distributionChannels: [{ deployPercentage: 100, crxVersion }] });
const live = { publishedItemRevisionStatus: revision('PUBLISHED', '0.1.7') };

async function run(statuses: object[], { changed = true, format = '1', upload = 'SUCCEEDED', publishStatus = 200 } = {}) {
  const calls: string[] = [];
  const tags: string[] = [];
  let jwt = '';
  const fetch = async (url: string, init: { body?: unknown; headers?: Record<string, string> }) => {
    const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
    if (url === 'https://oauth2.googleapis.com/token') {
      jwt = (init.body as URLSearchParams).get('assertion')!;
      return reply({ access_token: 'token' });
    }
    expect(init.headers!.authorization).toBe('Bearer token');
    calls.push(url.replace('https://chromewebstore.googleapis.com', ''));
    if (url.endsWith(':fetchStatus')) return reply(statuses.length > 1 ? statuses.shift()! : statuses[0]);
    if (url.endsWith(':upload')) return reply({ uploadState: upload });
    return reply({ state: 'PENDING_REVIEW' }, publishStatus);
  };
  const git = { changedSince: (t: string) => (tags.push(t), changed), captureFormat: (ref: string) => (ref === 'HEAD' ? format : '1') };
  const out = await publish({ env, zip: Buffer.from('zip'), fetch, git, wait: async () => undefined }).catch((e: Error) => ({ result: 'error', reason: e.message }));
  return { ...out, writes: calls.filter((c) => !c.endsWith(':fetchStatus')), tags, jwt };
}

describe('publish-chrome', () => {
  it('uploads, then publishes, a changed extension', async () => {
    const r = await run([live]);
    expect(r.result).toBe('submitted');
    expect(r.writes).toEqual(['/upload/v2/publishers/pub/items/ext:upload', '/v2/publishers/pub/items/ext:publish']);
    expect(r.tags).toEqual(['v0.1.7']);
    const [head, claims, signature] = r.jwt.split('.');
    expect(createVerify('RSA-SHA256').update(`${head}.${claims}`).verify(publicKey, signature, 'base64url')).toBe(true);
  });

  it('waits for a slow upload', async () => {
    const r = await run([live, { ...live, lastAsyncUploadState: 'IN_PROGRESS' }, { ...live, lastAsyncUploadState: 'SUCCEEDED' }], { upload: 'IN_PROGRESS' });
    expect(r.result).toBe('submitted');
  });

  it.each([
    ['before the first approval', { submittedItemRevisionStatus: revision('PENDING_REVIEW', '0.1.7') }, {}],
    ['while a review is pending', { ...live, submittedItemRevisionStatus: revision('PENDING_REVIEW', '0.1.8') }, {}],
    ['when nothing in the package changed', live, { changed: false }],
    ['when this version is already live', { publishedItemRevisionStatus: revision('PUBLISHED', '0.1.9') }, {}],
  ])('sends nothing %s', async (_, status, opts) => {
    const r = await run([status], opts);
    expect(r).toMatchObject({ result: 'skipped', writes: [] });
  });

  it('compares with the rejected version after a rejection', async () => {
    const r = await run([{ ...live, submittedItemRevisionStatus: revision('REJECTED', '0.1.8') }]);
    expect(r.tags).toEqual(['v0.1.8']);
    expect(r.result).toBe('submitted');
  });

  it.each([
    ['a policy warning', { ...live, warned: true }, {}],
    ['a new capture format, which the live plugin cannot read', live, { format: '2' }],
  ])('stops with an error on %s', async (_, status, opts) => {
    const r = await run([status], opts);
    expect(r).toMatchObject({ result: 'error', writes: [] });
  });

  it('never publishes after a failed upload, and reports a refused publish', async () => {
    const failed = await run([live], { upload: 'FAILED' });
    expect(failed.result).toBe('error');
    expect(failed.writes).toHaveLength(1);
    expect((await run([live], { publishStatus: 400 })).reason).toContain('Publish failed (400)');
  });
});
