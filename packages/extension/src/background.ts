/** Service worker: attaches chrome.debugger, runs capture(), stores the result, opens the viewer. */
import { capture, CaptureError, type Send } from './capture';
import { attachWithoutForeignFrames, restoreFrames } from './foreign-frames';
import type { Msg, Reply } from './messages';
import { saveLast } from './store';

const busy = new Set<number>();

/**
 * Attaching slides in Chrome's "started debugging" bar, which makes the page shorter about 0.1 s later.
 * A screenshot taken at that moment repeats the top of the page, so wait until the size has stopped changing.
 */
async function settle(send: Send): Promise<void> {
  const size = async () => JSON.stringify((await send('Page.getLayoutMetrics')).cssLayoutViewport);
  const start = Date.now();
  let last = await size();
  let since = start;
  while (Date.now() - since < 400 && Date.now() - start < 2000) {
    await new Promise((r) => setTimeout(r, 50));
    const now = await size();
    if (now !== last) [last, since] = [now, Date.now()];
  }
}

async function runCapture(tabId: number, mode: 'full' | 'selection'): Promise<void> {
  if (busy.has(tabId)) return;
  busy.add(tabId);
  const target = { tabId };
  let attached = false;
  let url: string | undefined;
  try {
    const tab = await chrome.tabs.get(tabId);
    url = tab.url;
    const zoom = await chrome.tabs.getZoom(tabId);
    await attachWithoutForeignFrames(tabId);
    attached = true;
    const send = (method: string, params?: Record<string, unknown>) =>
      chrome.debugger.sendCommand(target, method, params) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    await settle(send);
    const result = await capture(send, { mode, zoom });
    await saveLast({ ok: true, capture: result });
  } catch (e) {
    const msg = e instanceof CaptureError ? e.message : `Capture failed: ${(e as Error)?.message || String(e)}`;
    await saveLast({ ok: false, error: msg, url, at: new Date().toISOString() });
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => undefined);
    await restoreFrames(tabId).catch(() => undefined);
    busy.delete(tabId);
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL('viewer.html') });
}

chrome.runtime.onMessage.addListener((msg: Msg, sender, sendResponse: (r: Reply) => void) => {
  (async () => {
    try {
      if (msg.type === 'capture-full') {
        sendResponse({ ok: true });
        await runCapture(msg.tabId, 'full');
      } else if (msg.type === 'start-picker') {
        await chrome.scripting.executeScript({ target: { tabId: msg.tabId }, files: ['picker.js'] });
        sendResponse({ ok: true });
      } else if (msg.type === 'picked' && sender.tab?.id !== undefined) {
        sendResponse({ ok: true });
        await runCapture(sender.tab.id, 'selection');
      } else sendResponse({ ok: true });
    } catch (e) {
      sendResponse({ ok: false, error: (e as Error).message });
    }
  })();
  return true; // async response
});
