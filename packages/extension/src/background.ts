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

/** Tell the page whether its window has no toolbar. There the pill stays, as the only way to the menu. */
async function markWindow(tabId: number): Promise<void> {
  const func = (popup: boolean) => {
    const w = window as unknown as { __irisPopup?: boolean; __irisPill?: (show: boolean) => void };
    w.__irisPopup = popup;
    w.__irisPill?.(true);
  };
  try {
    const { type } = await chrome.windows.get((await chrome.tabs.get(tabId)).windowId);
    await chrome.scripting.executeScript({ target: { tabId }, func, args: [type === 'popup'] });
  } catch {
    // no access to this tab
  }
}

/** Show the viewport size pill in this tab when its window is resized. Fails quietly where Iris has no access. */
async function watchResize(tabId: number): Promise<void> {
  if (busy.has(tabId)) return;
  await markWindow(tabId);
  await chrome.scripting.executeScript({ target: { tabId }, files: ['resizer.js'] }).catch(() => undefined);
}

/** Take the pill and the panel out of the page, so they are never captured or picked. */
async function clearPage(tabId: number): Promise<void> {
  const func = () => {
    const w = window as unknown as { __irisResizer?: () => void; __irisPanel?: () => void };
    w.__irisResizer?.();
    w.__irisPanel?.();
    // Leftovers of an Iris that was reloaded or updated since: their functions are out of reach from here.
    document.querySelectorAll('iris-resizer,iris-panel,iris-picker').forEach((el) => el.remove());
  };
  await chrome.scripting.executeScript({ target: { tabId }, func }).catch(() => undefined);
}

/** Runs in the page: the viewport, and the part of the screen a window may cover. */
function measure() {
  const s = screen as Screen & { availLeft: number; availTop: number };
  return { inner: [innerWidth, innerHeight], area: { left: s.availLeft, top: s.availTop, width: s.availWidth, height: s.availHeight } };
}

/** Chrome keeps windows with tabs at least this wide. */
const MIN_TABBED = 500;

/**
 * Put the tab in a window that can be this narrow: a small one without tabs or toolbar for phones,
 * and a normal one again above that. The page is not reloaded.
 */
async function fitWindowType(tabId: number, width: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  const win = await chrome.windows.get(tab.windowId);
  if (width < MIN_TABBED && win.type === 'normal') await chrome.windows.create({ tabId, type: 'popup' });
  else if (width >= MIN_TABBED && win.type === 'popup') {
    const same = (w?: chrome.windows.Window) => w?.type === 'normal' && w.incognito === win.incognito;
    const last = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined);
    const home = same(last) ? last : (await chrome.windows.getAll({ windowTypes: ['normal'] })).find(same);
    if (home) {
      await chrome.tabs.move(tabId, { windowId: home.id!, index: -1 });
      await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(home.id!, { focused: true });
    } else await chrome.windows.create({ tabId });
  } else return;
  await new Promise((r) => setTimeout(r, 250));
}

async function needsSmallWindow(tab: chrome.tabs.Tab, width: number): Promise<boolean> {
  const [win, zoom] = await Promise.all([chrome.windows.get(tab.windowId), chrome.tabs.getZoom(tab.id!)]);
  return win.type === 'normal' && width * zoom < MIN_TABBED;
}

let resizeRun = 0;
let resizing: Promise<void> = Promise.resolve();

/** Resize the window until the page's viewport has this size, or Chrome allows no closer. */
async function resizeWindow(tab: chrome.tabs.Tab, width: number, height: number): Promise<void> {
  const run = ++resizeRun; // a newer request replaces this one
  const zoom = await chrome.tabs.getZoom(tab.id!);
  await fitWindowType(tab.id!, width * zoom);
  const { windowId } = await chrome.tabs.get(tab.id!);
  // Leaving the maximized state and wrapped toolbars change the space around the page, so measure again after each step.
  for (let i = 0; i < 3; i++) {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func: measure });
    const { inner, area } = result!;
    const dw = Math.round((width - inner[0]) * zoom);
    const dh = Math.round((height - inner[1]) * zoom);
    const win = await chrome.windows.get(windowId);
    if ((!dw && !dh) || run !== resizeRun) return;
    if (win.state !== 'normal') await chrome.windows.update(windowId, { state: 'normal' });
    // Chrome refuses a window that is mostly off screen, so shrink and move it to fit.
    const w = Math.min(win.width! + dw, area.width);
    const h = Math.min(win.height! + dh, area.height);
    const left = Math.max(area.left, Math.min(win.left!, area.left + area.width - w));
    const top = Math.max(area.top, Math.min(win.top!, area.top + area.height - h));
    await chrome.windows.update(windowId, { left, top, width: w, height: h });
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * Set the tab to 100% zoom and return a function that puts the old zoom back.
 * Chrome shares zoom between tabs of one site, so this switches the tab to its own zoom first.
 */
async function resetZoom(tabId: number): Promise<() => Promise<void>> {
  const zoom = await chrome.tabs.getZoom(tabId);
  if (Math.abs(zoom - 1) <= 1e-6) return async () => undefined;
  const { mode, scope } = await chrome.tabs.getZoomSettings(tabId);
  const restore = async () => {
    await chrome.tabs.setZoomSettings(tabId, { mode, scope }); // back to the site's zoom
    if (scope === 'per-tab') await chrome.tabs.setZoom(tabId, zoom);
  };
  try {
    await chrome.tabs.setZoomSettings(tabId, { mode: 'automatic', scope: 'per-tab' });
    await chrome.tabs.setZoom(tabId, 1);
  } catch {
    // capture() reports a zoom that could not be changed.
    await restore().catch(() => undefined);
    return async () => undefined;
  }
  return restore;
}

async function runCapture(tabId: number, mode: 'full' | 'selection'): Promise<void> {
  if (busy.has(tabId)) return;
  busy.add(tabId);
  await resizing.catch(() => undefined); // a size typed just before the click on Capture
  const target = { tabId };
  let attached = false;
  let restoreZoom = async (): Promise<void> => undefined;
  let url: string | undefined;
  try {
    const tab = await chrome.tabs.get(tabId);
    url = tab.url;
    await clearPage(tabId);
    restoreZoom = await resetZoom(tabId);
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
    await restoreZoom().catch(() => undefined);
    await restoreFrames(tabId).catch(() => undefined);
    busy.delete(tabId);
    await watchResize(tabId);
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL('viewer.html') });
}

async function startPicker(tabId: number): Promise<void> {
  await clearPage(tabId);
  await chrome.scripting.executeScript({ target: { tabId }, files: ['picker.js'] });
}

/** Runs in the page: an open modal dialog makes everything outside it unclickable, and a bare SVG cannot hold HTML. */
function canShowPanel(): boolean {
  return document.documentElement instanceof HTMLElement && !document.querySelector(':modal');
}

/** Open the menu in the page, or in Chrome's popup where Chrome keeps extensions out, such as chrome:// pages. */
async function openMenu(tabId: number): Promise<void> {
  if (busy.has(tabId)) return;
  // Chrome injects nothing into extension pages, so Iris's own result page loads the panel itself.
  const own = await chrome.runtime.getContexts({ contextTypes: ['TAB' as chrome.runtime.ContextType], tabIds: [tabId] });
  if (own.length) {
    const msg: Msg = { type: 'toggle-panel' };
    await chrome.tabs.sendMessage(tabId, msg).catch(() => undefined);
    return;
  }
  try {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: canShowPanel });
    if (!result) throw new Error('No room for the panel');
    await chrome.scripting.executeScript({ target: { tabId }, files: ['panel.js'] });
    await watchResize(tabId);
  } catch {
    await chrome.action.setPopup({ tabId, popup: 'popup.html' });
    // Before Chrome 127 this fails, and the popup opens on the next click instead.
    await chrome.action.openPopup().then(() => chrome.action.setPopup({ tabId, popup: '' })).catch(() => undefined);
  }
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) void openMenu(tab.id);
});

chrome.runtime.onMessage.addListener((msg: Msg, sender, sendResponse: (r: Reply) => void) => {
  (async () => {
    try {
      if (msg.type === 'capture-full') {
        sendResponse({ ok: true });
        await runCapture(msg.tabId, 'full');
      } else if (msg.type === 'start-picker') {
        await startPicker(msg.tabId);
        sendResponse({ ok: true });
      } else if (msg.type === 'panel-full' && sender.tab?.id !== undefined) {
        sendResponse({ ok: true });
        await runCapture(sender.tab.id, 'full');
      } else if (msg.type === 'panel-pick' && sender.tab?.id !== undefined) {
        await startPicker(sender.tab.id);
        sendResponse({ ok: true });
      } else if (msg.type === 'panel-last' && sender.tab?.id !== undefined) {
        await clearPage(sender.tab.id);
        await watchResize(sender.tab.id);
        await chrome.tabs.create({ url: chrome.runtime.getURL('viewer.html') });
        sendResponse({ ok: true });
      } else if (msg.type === 'picked' && sender.tab?.id !== undefined) {
        sendResponse({ ok: true });
        await runCapture(sender.tab.id, 'selection');
      } else if (msg.type === 'picker-cancelled' && sender.tab?.id !== undefined) {
        await watchResize(sender.tab.id);
        sendResponse({ ok: true });
      } else if (msg.type === 'open-menu' && sender.tab?.id !== undefined) {
        await openMenu(sender.tab.id);
        sendResponse({ ok: true });
      } else if (msg.type === 'watch-resize') {
        await watchResize(msg.tabId);
        sendResponse({ ok: true });
      } else if (msg.type === 'resize-window') {
        const tab = msg.tabId !== undefined ? await chrome.tabs.get(msg.tabId) : sender.tab;
        if (tab && !msg.confirmed && (await needsSmallWindow(tab, msg.width))) return sendResponse({ ok: true, confirm: true });
        if (tab) await (resizing = resizeWindow(tab, msg.width, msg.height));
        sendResponse({ ok: true });
      } else sendResponse({ ok: true });
    } catch (e) {
      sendResponse({ ok: false, error: (e as Error).message });
    }
  })();
  return true; // async response
});

chrome.tabs.onAttached.addListener((tabId) => void markWindow(tabId));

// Keep the pill after a reload. Chrome allows this only in tabs where the user clicked the Iris icon.
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'complete') void watchResize(tabId);
});
