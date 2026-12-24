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
let shared: BrowserContext;
let extId = '';

const TYPES: Record<string, string> = { '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

beforeAll(async () => {
  if (!hasBuild) return;
  server = createServer(async (req, res) => {
    if (req.url === '/grid') {
      // Each 100px cell has its own colour, and the page is taller than the window.
      const rows = Array.from({ length: 16 }, (_, y) => `<div style="display:flex">${Array.from({ length: 9 }, (_, x) => `<i style="width:100px;height:100px;background:rgb(${x * 25},${y * 15},100)"></i>`).join('')}</div>`);
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><title>grid</title><body style="margin:0">${rows.join('')}`);
      return;
    }
    if (req.url === '/cross-site') {
      // "localhost" is another site than 127.0.0.1, and this server sends no CORS headers.
      const other = `http://localhost:${req.socket.localPort}/assets`;
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<title>cross-site</title><img src="${other}/logo.svg" alt="Other logo" width="48" height="48"><img src="${other}/photo.png" alt="Other photo" width="60" height="40">`);
      return;
    }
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
  shared = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1024, height: 768 },
    acceptDownloads: true,
    args: [`--disable-extensions-except=${DIST},${FOREIGN}`, `--load-extension=${DIST},${FOREIGN}`, '--enable-unsafe-extension-debugging'],
  });
  const sw = shared.serviceWorkers()[0] || (await shared.waitForEvent('serviceworker'));
  extId = new URL(sw.url()).host;
}, 60_000);

afterAll(async () => {
  await shared?.close();
  server?.close();
});

async function extPage(ctx = shared): Promise<Page> {
  const p = await ctx.newPage();
  await p.goto(`chrome-extension://${extId}/viewer.html`);
  return p;
}

/** Click the toolbar icon on the tab, which is what grants activeTab. Without it Iris cannot even see the tab's URL. */
async function tabIdFor(helper: Page, url: string, ctx = shared): Promise<number> {
  await ctx.pages().find((p) => p.url() === url)!.bringToFront();
  const cdp = await ctx.browser()!.newBrowserCDPSession();
  const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const target = targetInfos.find((t) => t.url === url)!;
  await cdp.send('Extensions.triggerAction' as never, { id: extId, targetId: target.targetId } as never);
  await cdp.detach();
  return helper.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)!.id!, url);
}

describe.skipIf(!hasBuild)('extension (built dist/)', () => {
  it('full page: captures through the service worker and opens the viewer', async () => {
    const page = await shared.newPage();
    const url = `${base}/svg-icons.html`;
    await page.goto(url);
    const helper = await extPage();
    const tabId = await tabIdFor(helper, url);
    const viewerPromise = shared.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    const reply = await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'capture-full', tabId: id }), tabId);
    expect(reply).toEqual({ ok: true });
    const viewer = await viewerPromise;
    await viewer.waitForSelector('header');
    const summary = await viewer.locator('.summary').innerText();
    expect(summary).not.toContain('Schema check failed');
    expect(summary).toContain('svg-icons');
    // The SVG file was read from the page's loaded resources, so it is an svg node, not a placeholder.
    expect(await viewer.locator('.tree .row', { hasText: 'Logo file' }).locator('.t').innerText()).toBe('svg');
    const [dl] = await Promise.all([viewer.waitForEvent('download'), viewer.getByText('Download json').click()]);
    expect(dl.suggestedFilename()).toMatch(/^iris-127\.0\.0\.1-full-.*\.json$/);
    const json = JSON.parse(await readFile((await dl.path())!, 'utf8'));
    const v = validateCapture(json);
    expect(v.ok, v.ok ? '' : v.errors.join('\n')).toBe(true);
    expect(json.mode).toBe('full');
    await Promise.all([viewer.close(), helper.close(), page.close()]);
  });

  it('asks for no access beyond the clicked tab', async () => {
    const manifest = JSON.parse(await readFile(path.join(DIST, 'manifest.json'), 'utf8'));
    expect(manifest.permissions).toEqual(['debugger', 'activeTab', 'scripting']);
    expect(manifest.host_permissions).toBeUndefined();
  });

  it('waits for the debugging bar, so the screenshot shows the whole page once', async () => {
    // A real window without viewport emulation: there the bar resizes the page during the capture.
    const ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium', headless: true, viewport: null,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--enable-unsafe-extension-debugging', '--window-size=1100,800'],
    });
    if (!ctx.serviceWorkers().length) await ctx.waitForEvent('serviceworker');
    const page = await ctx.newPage();
    const url = `${base}/grid`;
    await page.goto(url);
    const helper = await extPage(ctx);
    const tabId = await tabIdFor(helper, url, ctx);
    const before = await page.evaluate(() => innerHeight);
    const viewerPromise = ctx.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'capture-full', tabId: id }), tabId);
    const viewer = await viewerPromise;
    await viewer.waitForSelector('.shot img');
    const wrong = await viewer.evaluate(async () => {
      const img = document.querySelector<HTMLImageElement>('.shot img')!;
      await img.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight });
      const g = canvas.getContext('2d')!;
      g.drawImage(img, 0, 0);
      let n = 0;
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 9; x++) {
          const [r, green] = g.getImageData(x * 100 + 50, y * 100 + 50, 1, 1).data;
          if (Math.abs(r - x * 25) > 3 || Math.abs(green - y * 15) > 3) n++;
        }
      }
      return n;
    });
    expect(wrong).toBe(0);
    // Timing decides whether a screenshot breaks, so also check that the capture began after the bar took its space.
    const [dl] = await Promise.all([viewer.waitForEvent('download'), viewer.getByText('Download json').click()]);
    const json = JSON.parse(await readFile((await dl.path())!, 'utf8'));
    expect(json.viewport.height).toBeLessThan(before);
    await ctx.close();
  });

  it("captures another site's SVG and image files without host access", async () => {
    const page = await shared.newPage();
    const url = `${base}/cross-site`;
    await page.goto(url);
    const helper = await extPage();
    const tabId = await tabIdFor(helper, url);
    const viewerPromise = shared.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'capture-full', tabId: id }), tabId);
    const viewer = await viewerPromise;
    await viewer.waitForSelector('header');
    expect(await viewer.locator('.tree .row', { hasText: 'Other logo' }).locator('.t').innerText()).toBe('svg');
    const [dl] = await Promise.all([viewer.waitForEvent('download'), viewer.getByText('Download json').click()]);
    const json = JSON.parse(await readFile((await dl.path())!, 'utf8'));
    expect(Object.keys(json.assets).some((k) => k.endsWith('/photo.png'))).toBe(true);
    await Promise.all([viewer.close(), helper.close(), page.close()]);
  });

  it('selection: picker selects, moves to parent with ↑, captures with Enter', async () => {
    const page = await shared.newPage();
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
    const viewerPromise = shared.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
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
    const page = await shared.newPage();
    const url = `${base}/card.html?foreign=${variant}`;
    const foreign = () => page.frames().some((f) => f.url().startsWith('chrome-extension://'));
    await page.goto(url);
    await expect.poll(foreign).toBe(true);
    const helper = await extPage();
    const tabId = await tabIdFor(helper, url);
    const viewerPromise = shared.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'capture-full', tabId: id }), tabId);
    const viewer = await viewerPromise;
    await viewer.waitForSelector('header');
    expect(await viewer.locator('body').innerText()).not.toMatch(/iframe/i);
    if (variant !== 'script-url') await expect.poll(foreign).toBe(true); // reloaded afterwards
    await Promise.all([viewer.close(), helper.close(), page.close()]);
  });

  it('refuses a zoomed tab with a clear error', async () => {
    const page = await shared.newPage();
    const url = `${base}/boxes.html`;
    await page.goto(url);
    const helper = await extPage();
    const tabId = await tabIdFor(helper, url);
    await helper.evaluate((id) => chrome.tabs.setZoom(id, 1.5), tabId);
    const viewerPromise = shared.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'capture-full', tabId: id }), tabId);
    const viewer = await viewerPromise;
    await viewer.waitForSelector('h1');
    expect(await viewer.locator('body').innerText()).toMatch(/zoom is 150%/i);
    await helper.evaluate((id) => chrome.tabs.setZoom(id, 1), tabId);
    await Promise.all([viewer.close(), helper.close(), page.close()]);
  });
});
