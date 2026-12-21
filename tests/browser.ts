/** Shared Playwright helpers: launch Chromium (installed Chrome first) and run capture() over CDP. */
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { capture, ROOT_ATTR, type CaptureOptions } from '../packages/extension/src/capture';

export const FIXTURES = path.resolve(fileURLToPath(new URL('../fixtures', import.meta.url)));
export const fixtureUrl = (name: string) => pathToFileURL(path.join(FIXTURES, `${name}.html`)).href;

export async function launch(): Promise<Browser> {
  try {
    return await chromium.launch({ channel: 'chrome' });
  } catch {
    return await chromium.launch();
  }
}

/** Disk-backed fetch for file:// SVGs (pages cannot fetch file:// themselves). */
export async function fetchText(url: string): Promise<string | null> {
  if (url.startsWith('file:')) return readFile(fileURLToPath(url), 'utf8').catch(() => null);
  const r = await fetch(url).catch(() => null);
  return r && r.ok ? r.text() : null;
}

/** Disk-backed fallback for file:// images. */
export async function fetchImage(url: string): Promise<string | null> {
  if (!url.startsWith('file:')) return null;
  const data = await readFile(fileURLToPath(url)).catch(() => null);
  const ext = path.extname(url).slice(1).toLowerCase();
  return data && `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${data.toString('base64')}`;
}

export async function captureFixture(browser: Browser, name: string, opts: Partial<CaptureOptions> & { selector?: string; width?: number } = {}) {
  const page: Page = await browser.newPage({ viewport: { width: opts.width ?? 1024, height: 768 } });
  await page.goto(fixtureUrl(name));
  if (opts.selector) await page.locator(opts.selector).first().evaluate((el, a) => el.setAttribute(a, ''), ROOT_ATTR);
  const cdp = await page.context().newCDPSession(page);
  const send = (method: string, params?: Record<string, unknown>) => cdp.send(method as never, params as never);
  const result = await capture(send, { mode: opts.selector ? 'selection' : 'full', fetchText, fetchImage, ...opts });
  return { page, result };
}
