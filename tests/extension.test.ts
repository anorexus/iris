/**
 * End-to-end: load the built MV3 extension in Playwright's Chromium, capture through the real
 * service worker + chrome.debugger, then check the debug viewer and the .json download.
 * Requires `npm run build` and `npx playwright install chromium` (skipped otherwise).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { validateCapture } from '../packages/ir/src';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST = path.join(ROOT, 'packages/extension/dist');
const FIX = path.join(ROOT, 'fixtures');
const FOREIGN = path.join(FIX, 'foreign-extension');
const hasBuild = existsSync(path.join(DIST, 'manifest.json'));

let server: Server;
let base = '';
let ctx: BrowserContext;
let extId = '';

const TYPES: Record<string, string> = { '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

beforeAll(async () => {
  if (!hasBuild) return;
  server = createServer(async (req, res) => {
    const p = path.join(FIX, decodeURIComponent(new URL(req.url || '/', 'http://x').pathname));
    try {
      const body = await readFile(p);
      res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1024, height: 768 },
    acceptDownloads: true,
    args: [`--disable-extensions-except=${DIST},${FOREIGN}`, `--load-extension=${DIST},${FOREIGN}`],
  });
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  extId = new URL(sw.url()).host;
}, 60_000);

afterAll(async () => {
  await ctx?.close();
  server?.close();
});

async function extPage(): Promise<Page> {
  const p = await ctx.newPage();
  await p.goto(`chrome-extension://${extId}/viewer.html`);
  return p;
}

async function tabIdFor(helper: Page, url: string): Promise<number> {
  return helper.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)!.id!, url);
}

describe.skipIf(!hasBuild)('extension (built dist/)', () => {
  it('full page: captures through the service worker and opens the viewer', async () => {
    const page = await ctx.newPage();
    const url = `${base}/svg-icons.html`;
    await page.goto(url);
    const helper = await extPage();
    const tabId = await tabIdFor(helper, url);
    const viewerPromise = ctx.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    const reply = await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'capture-full', tabId: id }), tabId);
    expect(reply).toEqual({ ok: true });
    const viewer = await viewerPromise;
    await viewer.waitForSelector('header');
    const summary = await viewer.locator('.summary').innerText();
    expect(summary).not.toContain('Schema check failed');
    expect(summary).toContain('svg-icons');
    // The SVG file was fetched by the extension (http), so it is an svg node, not a placeholder.
    expect(await viewer.locator('.tree .row', { hasText: 'Logo file' }).locator('.t').innerText()).toBe('svg');
    const [dl] = await Promise.all([viewer.waitForEvent('download'), viewer.getByText('Download json').click()]);
    expect(dl.suggestedFilename()).toMatch(/^iris-127\.0\.0\.1-full-.*\.json$/);
    const json = JSON.parse(await readFile((await dl.path())!, 'utf8'));
    const v = validateCapture(json);
    expect(v.ok, v.ok ? '' : v.errors.join('\n')).toBe(true);
    expect(json.mode).toBe('full');
    await Promise.all([viewer.close(), helper.close(), page.close()]);
  });

  it('selection: picker selects, moves to parent with ↑, captures with Enter', async () => {
    const page = await ctx.newPage();
    const url = `${base}/card.html`;
    await page.goto(url);
    const helper = await extPage();
    const tabId = await tabIdFor(helper, url);
    expect(await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'start-picker', tabId: id }), tabId)).toEqual({ ok: true });
    await page.waitForSelector('iris-picker', { state: 'attached' });
    const title = await page.locator('.card__title').boundingBox();
    await page.mouse.move(title!.x + 5, title!.y + 5);
    await page.mouse.click(title!.x + 5, title!.y + 5); // locks .card__title
    await page.keyboard.press('ArrowUp'); // .card__body
    await page.keyboard.press('ArrowUp'); // .card
    const viewerPromise = ctx.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await page.keyboard.press('Enter');
    const viewer = await viewerPromise;
    await viewer.waitForSelector('header');
    expect(await viewer.locator('.right .muted').first().getAttribute('title')).toContain('selection');
    expect(await viewer.locator('.tree > ul > li > .row .n').first().innerText()).toBe('card');
    // Picker UI and root marker are gone from the page; the click did not navigate the link.
    expect(await page.locator('iris-picker').count()).toBe(0);
    expect(await page.locator('[data-iris-root]').count()).toBe(0);
    expect(page.url()).toBe(url);
    await Promise.all([viewer.close(), helper.close(), page.close()]);
  });

  it.each(['plain', 're-added', 'script-url', 'slow-unload'])("captures a page holding another extension's frame (%s)", async (variant) => {
    const page = await ctx.newPage();
    const url = `${base}/card.html?foreign=${variant}`;
    const foreign = () => page.frames().some((f) => f.url().startsWith('chrome-extension://'));
    await page.goto(url);
    await expect.poll(foreign).toBe(true);
    const helper = await extPage();
    const tabId = await tabIdFor(helper, url);
    const viewerPromise = ctx.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'capture-full', tabId: id }), tabId);
    const viewer = await viewerPromise;
    await viewer.waitForSelector('header');
    expect(await viewer.locator('body').innerText()).not.toMatch(/iframe/i);
    if (variant !== 'script-url') await expect.poll(foreign).toBe(true); // reloaded afterwards
    await Promise.all([viewer.close(), helper.close(), page.close()]);
  });

  it('refuses a zoomed tab with a clear error', async () => {
    const page = await ctx.newPage();
    const url = `${base}/boxes.html`;
    await page.goto(url);
    const helper = await extPage();
    const tabId = await tabIdFor(helper, url);
    await helper.evaluate((id) => chrome.tabs.setZoom(id, 1.5), tabId);
    const viewerPromise = ctx.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'capture-full', tabId: id }), tabId);
    const viewer = await viewerPromise;
    await viewer.waitForSelector('h1');
    expect(await viewer.locator('body').innerText()).toMatch(/zoom is 150%/i);
    await helper.evaluate((id) => chrome.tabs.setZoom(id, 1), tabId);
    await Promise.all([viewer.close(), helper.close(), page.close()]);
  });
});
