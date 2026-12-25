import type { Msg, Reply } from './messages';
import { sizeControls } from './size';

const $ = (id: string) => document.getElementById(id)!;

const manifest = chrome.runtime.getManifest();
$('version').textContent = `v${manifest.version_name ?? manifest.version}`;

function showError(text: string) {
  const el = $('error');
  el.textContent = text;
  el.hidden = false;
}

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

/** Chrome hides the URL of pages that Iris may not touch, such as chrome://. */
function restricted(url?: string): boolean {
  return !url || /^(chrome|edge|about|chrome-extension|devtools|view-source):/.test(url) || url.startsWith('https://chromewebstore.google.com');
}

async function send(msg: Msg): Promise<Reply> {
  return chrome.runtime.sendMessage(msg);
}

/** The tab's viewport in CSS pixels. Chrome reports it in screen pixels, before page zoom. */
async function tabSize(tabId: number): Promise<number[]> {
  const [tab, zoom] = await Promise.all([chrome.tabs.get(tabId), chrome.tabs.getZoom(tabId)]);
  return [tab.width!, tab.height!].map((v) => Math.round(v / zoom));
}

// Opening Iris on a tab turns on its viewport size pill there, and shows the size here.
activeTab().then(async (tab) => {
  const tabId = tab?.id;
  if (!tabId || restricted(tab.url)) return;
  void send({ type: 'watch-resize', tabId });
  let current = await tabSize(tabId);
  const size = sizeControls(document, () => [...current], async (width, height, confirmed) => {
    const reply = await send({ type: 'resize-window', width, height, tabId, confirmed });
    current = await tabSize(tabId); // the size Chrome really allowed
    size.refresh();
    return reply.ok && !!reply.confirm;
  });
  size.refresh();
  $('size').hidden = false;
});

$('full').addEventListener('click', async () => {
  const tab = await activeTab();
  if (!tab?.id || restricted(tab.url)) return showError('Chrome does not allow capturing this page.');
  const r = await send({ type: 'capture-full', tabId: tab.id });
  if (!r.ok) return showError(r.error);
  window.close();
});

$('pick').addEventListener('click', async () => {
  const tab = await activeTab();
  if (!tab?.id || restricted(tab.url)) return showError('Chrome does not allow capturing this page.');
  const r = await send({ type: 'start-picker', tabId: tab.id });
  if (!r.ok) return showError(r.error);
  window.close();
});

$('last').addEventListener('click', async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL('viewer.html') });
  window.close();
});
