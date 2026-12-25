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
  // The click opens the menu in the page.
  await ctx.pages().find((p) => p.url() === url)!.waitForSelector('iris-panel', { state: 'attached' });
  return helper.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)!.id!, url);
}

/** A pill left by an older Iris: magenta, over the whole viewport, and it puts itself back when removed. */
async function addLeftoverPill(page: Page): Promise<void> {
  await page.evaluate(() => {
    const old = document.createElement('iris-resizer');
    old.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;background:#f0f';
    old.attachShadow({ mode: 'closed' }).innerHTML = '<b>Viewport size</b>';
    document.documentElement.appendChild(old);
    new MutationObserver(() => old.isConnected || document.documentElement.appendChild(old)).observe(document.documentElement, { childList: true });
  });
}

/** How many pixels of a capture's screenshot show that pill. */
function magentaPixels(page: Page, shot: { pngBase64: string }): Promise<number> {
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const g = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    g.drawImage(image, 0, 0);
    const px = g.getImageData(0, 0, image.width, image.height).data;
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] === 255 && px[i + 1] === 0 && px[i + 2] === 255) n++;
    return n;
  }, shot.pngBase64);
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

  it('menu: opens in the page as a rounded panel, closes, and captures without itself', async () => {
    const page = await shared.newPage();
    const url = `${base}/card.html?menu`;
    await page.goto(url);
    const helper = await extPage();
    await tabIdFor(helper, url);
    const panel = page.locator('iris-panel');
    await page.waitForTimeout(300);
    if (process.env.IRIS_SHOTS) await page.screenshot({ path: `${process.env.IRIS_SHOTS}/panel.png` });
    const box = (await panel.boundingBox())!;
    expect([box.x + box.width, box.y, box.width]).toEqual([await page.evaluate(() => document.documentElement.clientWidth - 8), 8, 320]);

    await page.keyboard.press('Escape');
    expect(await panel.count()).toBe(0);
    await tabIdFor(helper, url);
    await page.mouse.click(box.x + box.width - 28, box.y + 28); // the close button
    expect(await panel.count()).toBe(0);
    await tabIdFor(helper, url);
    await page.mouse.click(5, 700); // the page
    expect(await panel.count()).toBe(0);

    await tabIdFor(helper, url);
    await page.mouse.click(box.x + 160, box.y + 272); // Capture selection
    await page.waitForSelector('iris-picker', { state: 'attached' });
    expect(await panel.count()).toBe(0);
    await tabIdFor(helper, url); // the menu replaces the picker
    expect(await page.locator('iris-picker').count()).toBe(0);
    const lastPromise = shared.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await page.mouse.click(box.x + 160, box.y + 328); // Last capture
    await (await lastPromise).close();
    expect(await panel.count()).toBe(0);

    await tabIdFor(helper, url);
    const viewerPromise = shared.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await page.mouse.click(box.x + 160, box.y + 216); // Capture full page
    const viewer = await viewerPromise;
    await viewer.waitForSelector('header');
    const [dl] = await Promise.all([viewer.waitForEvent('download'), viewer.getByText('Download json').click()]);
    const json = await readFile((await dl.path())!, 'utf8');
    expect(JSON.parse(json).mode).toBe('full');
    expect(json).not.toMatch(/iris-panel|Capture selection/);
    expect(await panel.count()).toBe(0);
    await Promise.all([viewer.close(), helper.close(), page.close()]);
  });

  it('menu: opens as the panel on the result page too', async () => {
    const page = await shared.newPage();
    const url = `chrome-extension://${extId}/viewer.html?menu`;
    await page.goto(url);
    const helper = await extPage();
    const panel = page.locator('iris-panel');
    await tabIdFor(helper, url);
    expect(await helper.locator('iris-panel').count()).toBe(0); // only in the clicked tab
    const box = (await panel.boundingBox())!;
    const tabs = shared.pages().length;
    await page.mouse.click(box.x + 160, box.y + 216); // Capture full page: refused, and the last capture is kept
    await page.waitForTimeout(400);
    if (process.env.IRIS_SHOTS) await page.screenshot({ path: `${process.env.IRIS_SHOTS}/panel-viewer.png` });
    expect((await panel.boundingBox())!.height).toBeGreaterThan(box.height); // the message
    expect(shared.pages().length).toBe(tabs);
    await page.keyboard.press('Escape');
    expect(await panel.count()).toBe(0);

    await tabIdFor(helper, url);
    const opened = shared.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await page.mouse.click(box.x + 160, box.y + 328); // Last capture
    await (await opened).close();
    await expect.poll(() => panel.count()).toBe(0);
    await Promise.all([helper.close(), page.close()]);
  });

  it("menu: falls back to Chrome's popup where the panel cannot be used", async () => {
    const page = await shared.newPage();
    const sw = shared.serviceWorkers().find((s) => s.url().includes(extId))!;
    const popups = () => sw.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ['POPUP' as chrome.runtime.ContextType] })).length);
    for (const url of [`${base}/card.html?modal`, 'chrome://version/']) {
      await page.goto(url);
      if (url.startsWith(base)) await page.evaluate(() => document.body.appendChild(document.createElement('dialog')).showModal());
      await page.bringToFront();
      const cdp = await shared.browser()!.newBrowserCDPSession();
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
      await cdp.send('Extensions.triggerAction' as never, { id: extId, targetId: targetInfos.find((t) => t.url === url)!.targetId } as never);
      await cdp.detach();
      await expect.poll(popups, { timeout: 5000 }).toBe(1);
      expect(await page.locator('iris-panel').count()).toBe(0);
      await page.bringToFront();
      await page.mouse.click(5, 700);
    }
    await page.close();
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
    await addLeftoverPill(page);
    const viewerPromise = shared.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await page.keyboard.press('Enter');
    const viewer = await viewerPromise;
    await viewer.waitForSelector('header');
    expect(await viewer.locator('.right .muted').first().getAttribute('title')).toContain('selection');
    expect(await viewer.locator('.tree > ul > li > .row .n').first().innerText()).toBe('card');
    const [dl] = await Promise.all([viewer.waitForEvent('download'), viewer.getByText('Download json').click()]);
    const text = await readFile((await dl.path())!, 'utf8');
    expect(text).not.toMatch(/iris-(resizer|panel|picker)|Viewport size/);
    expect(await magentaPixels(viewer, JSON.parse(text).screenshot)).toBe(0);
    // Picker UI and root marker are gone from the page; the click did not navigate the link.
    expect(await page.locator('iris-picker').count()).toBe(0);
    expect(await page.locator('[data-iris-root]').count()).toBe(0);
    expect(page.url()).toBe(url);
    await Promise.all([viewer.close(), helper.close(), page.close()]);
  });

  it('viewport size pill: follows a window resize, takes a typed size, fades within 5 s and is never captured', async () => {
    // A real window: viewport emulation would hide window resizes from the page.
    const ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium', headless: true, viewport: null,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--enable-unsafe-extension-debugging', '--window-size=1100,800', '--screen-info={1600x1000}'],
    });
    if (!ctx.serviceWorkers().length) await ctx.waitForEvent('serviceworker');
    const page = await ctx.newPage();
    const url = `${base}/card.html`;
    await page.goto(url);
    const helper = await extPage(ctx);
    const tabId = await tabIdFor(helper, url, ctx);
    expect(await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'watch-resize', tabId: id }), tabId)).toEqual({ ok: true });
    const setWindow = (width: number) => helper.evaluate(async ([id, w]) => {
      await chrome.windows.update((await chrome.tabs.get(id)).windowId, { width: w });
    }, [tabId, width]);
    const pill = page.locator('iris-resizer');
    const size = () => page.evaluate(() => [innerWidth, innerHeight]);
    expect(await pill.count()).toBe(0);

    // The menu has the same fields, and shows the size instead of the pill.
    const panel = (await page.locator('iris-panel').boundingBox())!;
    if (process.env.IRIS_SHOTS) await page.screenshot({ path: `${process.env.IRIS_SHOTS}/panel-size.png` });
    const fieldY = panel.y + 428;
    const startHeight = (await size())[1];
    await page.mouse.click(panel.x + 40, fieldY);
    await page.keyboard.type('700');
    await page.keyboard.press('Escape'); // cancels typing, and keeps the menu
    expect(await page.locator('iris-panel').count()).toBe(1);
    await page.mouse.click(panel.x + 40, fieldY);
    await page.keyboard.type('900');
    await page.keyboard.press('Enter');
    await expect.poll(size, { timeout: 3000 }).toEqual([900, startHeight]);
    await page.waitForTimeout(600);
    const moved = (await page.locator('iris-panel').boundingBox())!;
    await page.mouse.click(moved.x + 288, fieldY); // the presets
    if (process.env.IRIS_SHOTS) await page.screenshot({ path: `${process.env.IRIS_SHOTS}/panel-presets.png` });
    await page.mouse.click(moved.x + 260, fieldY - 16 - 12 - 16 - 7 * 32); // MacBook Air
    await expect.poll(size, { timeout: 3000 }).toEqual([1280, 832]);
    await page.waitForTimeout(600);
    expect(await pill.count()).toBe(0);
    await page.keyboard.press('Escape');
    expect(await page.locator('iris-panel').count()).toBe(0);

    await page.evaluate(() => {
      const t = window as unknown as { last: number; gone: number };
      addEventListener('resize', () => (t.last = performance.now()));
      new MutationObserver((ms) => ms.some((m) => m.removedNodes.length) && (t.gone = performance.now())).observe(document.documentElement, { childList: true });
    });
    await setWindow(1000);
    await pill.waitFor({ state: 'attached', timeout: 2000 });
    await page.waitForTimeout(500);
    const gap = await pill.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return [document.documentElement.clientWidth - r.right, innerHeight - r.bottom, r.height];
    });
    expect(gap).toEqual([8, 8, 40]);
    if (process.env.IRIS_SHOTS) await page.screenshot({ path: `${process.env.IRIS_SHOTS}/pill.png` });
    await pill.waitFor({ state: 'detached', timeout: 7000 });
    const stayed = await page.evaluate(() => { const t = window as unknown as { last: number; gone: number }; return t.gone - t.last; });
    expect(stayed).toBeGreaterThan(4500);
    expect(stayed).toBeLessThanOrEqual(5000);

    // Still there after a reload. Type a width: the first field starts about 270px from the right end.
    await page.reload();
    await page.waitForTimeout(300);
    await setWindow(1050);
    await pill.waitFor({ state: 'attached', timeout: 2000 });
    const box = (await pill.boundingBox())!;
    const height = (await size())[1];
    await page.mouse.click(box.x + box.width - 250, box.y + 20);
    await page.keyboard.type('900');
    if (process.env.IRIS_SHOTS) await page.screenshot({ path: `${process.env.IRIS_SHOTS}/typing.png` });
    await page.keyboard.press('Enter');
    await expect.poll(size, { timeout: 3000 }).toEqual([900, height]);

    // Open the presets and pick MacBook Air, 1280 × 832.
    const open = (await pill.boundingBox())!;
    await page.mouse.click(open.x + open.width - 56, open.y + 20);
    if (process.env.IRIS_SHOTS) await page.screenshot({ path: `${process.env.IRIS_SHOTS}/presets.png` });
    await page.mouse.click(open.x + open.width - 40, open.y - 12 - 7 * 32 - 16);
    await expect.poll(size, { timeout: 3000 }).toEqual([1280, 832]);

    // Larger than the screen: the window stops at the screen's edges instead of failing.
    const again = (await pill.boundingBox())!;
    await page.mouse.click(again.x + again.width - 56, again.y + 20);
    await page.mouse.click(again.x + again.width - 40, again.y - 12 - 11 * 32 - 16);
    await expect.poll(() => page.evaluate(() => [outerWidth, outerHeight]), { timeout: 3000 }).toEqual([1600, 1000]);

    // Capture while it shows, next to one left by an older Iris that puts itself back when removed.
    expect(await pill.count()).toBe(1);
    await addLeftoverPill(page);
    const viewerPromise = ctx.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'capture-full', tabId: id }), tabId);
    const viewer = await viewerPromise;
    await viewer.waitForSelector('header');
    const [dl] = await Promise.all([viewer.waitForEvent('download'), viewer.getByText('Download json').click()]);
    const text = await readFile((await dl.path())!, 'utf8');
    expect(text).not.toMatch(/iris-resizer|Viewport size/);
    expect(await magentaPixels(viewer, JSON.parse(text).screenshot)).toBe(0);
    await ctx.close();
  }, 60_000);

  it('phone sizes: move the page to a small window and back, without a reload', async () => {
    const ctx = await chromium.launchPersistentContext('', {
      channel: 'chromium', headless: true, viewport: null,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--enable-unsafe-extension-debugging', '--window-size=1100,800', '--screen-info={1600x1000}'],
    });
    if (!ctx.serviceWorkers().length) await ctx.waitForEvent('serviceworker');
    const page = await ctx.newPage();
    const url = `${base}/card.html`;
    await page.goto(url);
    const helper = await extPage(ctx);
    const tabId = await tabIdFor(helper, url, ctx);
    await page.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
    const size = () => page.evaluate(() => [innerWidth, innerHeight]);
    const type = () => helper.evaluate(async (id) => (await chrome.windows.get((await chrome.tabs.get(id)).windowId)).type, tabId);
    const panel = page.locator('iris-panel');
    const pill = page.locator('iris-resizer');
    const preset = async (fromBottom: number) => {
      const box = (await panel.boundingBox())!;
      await page.mouse.click(box.x + 288, box.y + 428);
      await page.mouse.click(box.x + 260, box.y + 428 - 44 - fromBottom * 32);
    };
    const before = await size();
    await preset(1); // iPhone 16
    await page.waitForTimeout(500);
    if (process.env.IRIS_SHOTS) await page.screenshot({ path: `${process.env.IRIS_SHOTS}/confirm.png` });
    await page.keyboard.press('Escape'); // says no, and keeps the menu
    await page.waitForTimeout(300);
    expect([await panel.count(), await type(), await size()]).toEqual([1, 'normal', before]);
    await preset(1);
    await page.waitForTimeout(500);
    expect(await type()).toBe('normal');
    await page.keyboard.press('Enter'); // Continue has the focus
    await expect.poll(size, { timeout: 5000 }).toEqual([393, 852]);
    expect(await type()).toBe('popup');
    await page.waitForTimeout(600);

    // No toolbar here: the pill takes over when the menu closes, stays at any width, and opens the menu again.
    await page.keyboard.press('Escape');
    expect(await panel.count()).toBe(0);
    await page.waitForTimeout(5500);
    expect(await pill.count()).toBe(1);
    const setWindow = (width: number) => helper.evaluate(async ([id, w]) => {
      await chrome.windows.update((await chrome.tabs.get(id)).windowId, { width: w });
    }, [tabId, width]);
    await setWindow(700);
    await page.waitForTimeout(5500);
    expect(await pill.count()).toBe(1);
    await setWindow(409);
    await expect.poll(size, { timeout: 3000 }).toEqual([393, 852]);
    if (process.env.IRIS_SHOTS) await page.screenshot({ path: `${process.env.IRIS_SHOTS}/phone.png` });
    const box = (await pill.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    await page.mouse.click(box.x + 18, box.y + 20);
    await panel.waitFor({ state: 'attached', timeout: 2000 });
    expect(await pill.count()).toBe(0);
    if (process.env.IRIS_SHOTS) await page.screenshot({ path: `${process.env.IRIS_SHOTS}/phone-panel.png` });

    const viewerPromise = ctx.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    const open = (await panel.boundingBox())!;
    await page.mouse.click(open.x + 160, open.y + 216); // Capture full page
    const viewer = await viewerPromise;
    await viewer.waitForSelector('header');
    const [dl] = await Promise.all([viewer.waitForEvent('download'), viewer.getByText('Download json').click()]);
    const text = await readFile((await dl.path())!, 'utf8');
    expect(JSON.parse(text).viewport.width).toBe(393);
    expect(text).not.toMatch(/iris-resizer|Viewport size/);

    await pill.waitFor({ state: 'attached', timeout: 3000 }); // back after the capture
    const after = (await pill.boundingBox())!;
    await page.mouse.click(after.x + 18, after.y + 20);
    await panel.waitFor({ state: 'attached', timeout: 2000 });
    await preset(0); // iPhone 13 mini
    await expect.poll(size, { timeout: 5000 }).toEqual([375, 812]);
    await page.waitForTimeout(600);
    await preset(7); // MacBook Air
    await expect.poll(size, { timeout: 5000 }).toEqual([1280, 832]);
    expect(await type()).toBe('normal');
    expect(await page.evaluate(() => (window as unknown as { kept: boolean }).kept)).toBe(true);

    // The pill asks too.
    await page.keyboard.press('Escape');
    await setWindow(1200);
    await pill.waitFor({ state: 'attached', timeout: 2000 });
    await page.waitForTimeout(300);
    const wide = (await pill.boundingBox())!;
    const ask = async () => {
      await page.mouse.click(wide.x + wide.width - 56, wide.y + 20);
      await page.mouse.click(wide.x + wide.width - 40, wide.y - 12 - 16);
      await page.waitForTimeout(500);
    };
    await ask();
    await page.mouse.click(5, 5); // the overlay says no
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    expect(await type()).toBe('normal');
    await ask();
    if (process.env.IRIS_SHOTS) await page.screenshot({ path: `${process.env.IRIS_SHOTS}/pill-confirm.png` });
    expect(await type()).toBe('normal');
    await page.keyboard.press('Enter');
    await expect.poll(size, { timeout: 5000 }).toEqual([375, 812]);
    expect(await type()).toBe('popup');
    await ctx.close();
  }, 60_000);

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

  it('captures a zoomed tab at 100%, then restores its zoom', async () => {
    const page = await shared.newPage();
    const url = `${base}/boxes.html`;
    await page.goto(url);
    const helper = await extPage();
    const tabId = await tabIdFor(helper, url);
    await helper.evaluate((id) => chrome.tabs.setZoom(id, 1.5), tabId);
    const viewerPromise = shared.waitForEvent('page', (p) => p.url().endsWith('/viewer.html') && p !== helper);
    await helper.evaluate((id) => chrome.runtime.sendMessage({ type: 'capture-full', tabId: id }), tabId);
    const viewer = await viewerPromise;
    await viewer.waitForSelector('header, h1');
    expect(await viewer.locator('body').innerText()).not.toMatch(/capture failed/i);
    const after = await helper.evaluate(async (id) => [await chrome.tabs.getZoom(id), (await chrome.tabs.getZoomSettings(id)).scope], tabId);
    expect(after).toEqual([1.5, 'per-origin']);
    // Another tab of the same site keeps the site's zoom.
    const other = await shared.newPage();
    await other.goto(`${base}/responsive.html`);
    const otherId = await tabIdFor(helper, `${base}/responsive.html`);
    expect(await helper.evaluate((id) => chrome.tabs.getZoom(id), otherId)).toBe(1.5);
    await helper.evaluate((id) => chrome.tabs.setZoom(id, 1), tabId);
    await Promise.all([viewer.close(), helper.close(), page.close(), other.close()]);
  });
});
