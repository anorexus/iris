/** Service worker: attaches chrome.debugger, runs capture(), stores the result, opens the viewer. */
import { capture, CaptureError } from './capture';
import { removeForeignFrames, restoreForeignFrames } from './foreign-frames';
import type { Msg, Reply } from './messages';
import { saveLast } from './store';

const busy = new Set<number>();

async function fetchText(url: string): Promise<string | null> {
  if (!/^https?:/.test(url)) return null; // file:// etc. falls back to the page
  try {
    const r = await fetch(url, { credentials: 'omit' });
    return r.ok ? await r.text() : null;
  } catch {
    return null;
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
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: removeForeignFrames });
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    const send = (method: string, params?: Record<string, unknown>) =>
      chrome.debugger.sendCommand(target, method, params) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const result = await capture(send, { mode, zoom, fetchText });
    await saveLast({ ok: true, capture: result });
  } catch (e) {
    const msg = e instanceof CaptureError ? e.message : `Capture failed: ${(e as Error)?.message || String(e)}`;
    await saveLast({ ok: false, error: msg, url, at: new Date().toISOString() });
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => undefined);
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: restoreForeignFrames }).catch(() => undefined);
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
