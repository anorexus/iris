/**
 * Regenerate the landing page's screenshots and demo data, and the plugin's sample capture, from the built extension and plugin.
 * Usage: npm run build && node scripts/run.mjs scripts/site-assets.ts
 */
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import type { Capture, IRNode } from '../packages/ir/src/types';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'packages/extension/dist');
const SITE = path.join(ROOT, 'site');
const IMG = path.join(SITE, 'img');
const TYPES: Record<string, string> = { '.html': 'text/html', '.woff2': 'font/woff2' };

/** 2x screenshot. The context stays at 1x: Playwright's emulated scale factor disturbs the capture's own screenshot. */
async function shot(page: Page, name: string, box?: { x: number; y: number; width: number; height: number }): Promise<void> {
  const { x, y, width, height } = box ?? { x: 0, y: 0, ...page.viewportSize()! };
  const cdp = await page.context().newCDPSession(page);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x, y, width, height, scale: 2 } });
  await writeFile(path.join(IMG, `${name}.png`), Buffer.from(data, 'base64'));
  await cdp.detach();
}

await mkdir(IMG, { recursive: true });
await mkdir(path.join(SITE, 'fonts'), { recursive: true });
await mkdir(path.join(IMG, 'icons'), { recursive: true });
for (const i of ['arrow-right', 'checkmark-stroke', 'copy', 'download']) await copyFile(path.join(ROOT, `assets/${i}.svg`), path.join(IMG, `icons/${i}.svg`));
for (const w of [400, 500, 600]) await copyFile(path.join(DIST, `fonts/manrope-${w}.woff2`), path.join(SITE, `fonts/manrope-${w}.woff2`));
// Space Grotesk is a dev dependency only: the landing page and its demo use it.
for (const w of [300, 500]) await copyFile(path.join(ROOT, `node_modules/@fontsource/space-grotesk/files/space-grotesk-latin-${w}-normal.woff2`), path.join(SITE, `fonts/space-grotesk-${w}.woff2`));
await copyFile(path.join(ROOT, 'assets/logomark-small.svg'), path.join(IMG, 'logo.svg'));
await copyFile(path.join(ROOT, 'assets/icon-32.png'), path.join(IMG, 'icon-32.png'));

const server = createServer(async (req, res) => {
  const name = decodeURIComponent(new URL(req.url || '/', 'http://x').pathname);
  // The demo is served at /, so its ../fonts/ resolves to /fonts/.
  const p = path.join(SITE, name === '/' ? 'demo/index.html' : name);
  try {
    const body = await readFile(p);
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const addr = server.address();
const port = typeof addr === 'object' && addr ? addr.port : 0;
const url = 'http://freya.example/'; // mapped to the local server below

const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true, viewport: { width: 960, height: 638 }, colorScheme: 'dark',
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--enable-unsafe-extension-debugging', `--host-resolver-rules=MAP freya.example:80 127.0.0.1:${port}`],
});
try {
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const ext = `chrome-extension://${new URL(sw.url()).host}`;
  const page = await ctx.newPage();
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);

  // Only sends messages to the worker. The menu's screenshot is of the in-page panel below.
  const popup = await ctx.newPage();
  await popup.goto(`${ext}/popup.html`);

  const cdp = await ctx.browser()!.newBrowserCDPSession();
  /** Click the toolbar icon on the sample page: Iris can only touch a tab after that. */
  const openMenu = async () => {
    await page.bringToFront();
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
    await cdp.send('Extensions.triggerAction' as never, { id: new URL(ext).host, targetId: targetInfos.find((t) => t.url === url)!.targetId } as never);
    await page.waitForSelector('iris-panel', { state: 'attached' }); // the click opens the menu
  };
  const run = async (type: 'capture-full' | 'start-picker') => {
    await openMenu();
    return popup.evaluate(async ([t, u]) => {
      const tab = (await chrome.tabs.query({})).find((x) => x.url === u)!;
      return chrome.runtime.sendMessage({ type: t, tabId: tab.id });
    }, [type, url]);
  };

  const opened = ctx.waitForEvent('page', (p) => p.url().endsWith('/viewer.html'));
  await run('capture-full');
  const viewer = await opened;
  await viewer.setViewportSize({ width: 1200, height: 720 });
  await viewer.waitForSelector('header');
  await viewer.waitForTimeout(300);
  await shot(viewer, 'viewer');
  const [dl] = await Promise.all([viewer.waitForEvent('download'), viewer.getByText('Download json').click()]);
  const file = (await dl.path())!;
  const capture = JSON.parse(await readFile(file, 'utf8')) as Capture;

  // The plugin's "Try sample" button imports this.
  await writeFile(path.join(ROOT, 'packages/plugin/src/sample.json'), JSON.stringify(capture));

  // Captures and shot() disturb the page's emulated size.
  const refit = async () => {
    await page.bringToFront();
    await page.setViewportSize({ width: 961, height: 638 });
    await page.setViewportSize({ width: 960, height: 638 });
    await page.waitForFunction(() => innerWidth === 960 && innerHeight === 638);
  };
  await refit();
  // After the capture: shot() disturbs the page's viewport size.
  await shot(page, 'demo');
  await refit();
  await run('start-picker');
  await page.waitForSelector('iris-picker', { state: 'attached' });
  const box = (await page.locator('.category').boundingBox())!;
  // The card's 4px side padding, so the click selects the whole card.
  await page.mouse.move(box.x + 2, box.y + 120);
  await page.mouse.click(box.x + 2, box.y + 120);
  await page.waitForTimeout(300);
  await shot(page, 'picker');
  await page.keyboard.press('Escape');

  // The menu on its own, with see-through corners.
  await refit();
  await openMenu();
  const hide = await page.addStyleTag({ content: 'html,body{background:none!important}body{visibility:hidden!important}body *{visibility:hidden!important}' });
  const bg = await ctx.newCDPSession(page);
  await bg.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await shot(page, 'popup', (await page.locator('iris-panel').boundingBox())!);
  await bg.send('Emulation.setDefaultBackgroundColorOverride');
  await hide.evaluate((el) => (el as Element).remove());
  await page.keyboard.press('Escape');

  // Layer list shown beside the demo page in the hero: the real layers of the real capture.
  const layers: unknown[] = [];
  const walk = (n: IRNode, depth: number) => {
    layers.push([depth, n.type, n.name, n.box.x, n.box.y, n.box.width, n.box.height]);
    if ('children' in n) for (const c of n.children) walk(c, depth + 1);
  };
  walk(capture.root, 0);
  await writeFile(path.join(SITE, 'layers.js'), `// Generated by scripts/site-assets.ts\nconst LAYERS = ${JSON.stringify(layers)};\n`);

  const plugin = await ctx.newPage();
  await plugin.setViewportSize({ width: 400, height: 600 });
  await plugin.setContent(await readFile(path.join(ROOT, 'packages/plugin/dist/ui.html'), 'utf8'));
  await plugin.evaluate(() => document.fonts.ready);
  await shot(plugin, 'plugin');

  const chromePage = await ctx.newPage();
  await chromePage.setViewportSize({ width: 1000, height: 420 });
  await chromePage.goto('chrome://extensions');
  await chromePage.locator('#devMode').click();
  await chromePage.waitForTimeout(600);
  await shot(chromePage, 'extensions');
  console.log(`${layers.length} layers, ${capture.warnings.length} warnings`);
} finally {
  await ctx.close();
  server.close();
}
