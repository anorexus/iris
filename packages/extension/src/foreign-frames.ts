/**
 * chrome.debugger refuses a tab that holds another extension's frame (password managers etc.),
 * so blank those frames for the capture and reload them afterwards.
 * Iframes are navigated rather than removed: no DOM mutation, so the other extension does not notice and put them back.
 * Both functions are injected with chrome.scripting and must be self-contained.
 */
import { BLANKED_URL } from './capture/snapshot';

type Stash = { irisBlanked?: [HTMLIFrameElement, string][]; irisRemoved?: [Element, Comment][] };

/** `unknownToo`: also blank frames whose URL was set from script. It cannot be read, so they cannot be reloaded. */
function blankForeignFrames(blankUrl: string, unknownToo: boolean): void {
  const stash = globalThis as Stash;
  const blanked = (stash.irisBlanked ??= []);
  const removed = (stash.irisRemoved ??= []);
  const isForeign = (url: string) => url.startsWith('chrome-extension://') && !url.startsWith(chrome.runtime.getURL(''));
  const walk = (root: Document | ShadowRoot) => {
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (el instanceof HTMLIFrameElement) {
        const src = el.getAttribute('src') ?? '';
        const unknown = unknownToo && /^(about:blank)?$/.test(src) && !el.hasAttribute('srcdoc') && !el.hasAttribute('sandbox') && !el.contentDocument;
        if (!isForeign(src) && !unknown) continue;
        if (blanked.some(([f]) => f === el)) continue;
        blanked.push([el, src]);
        el.contentWindow?.location.replace(blankUrl);
      } else if (/^(FRAME|EMBED|OBJECT)$/.test(el.tagName) && isForeign(el.getAttribute('src') ?? el.getAttribute('data') ?? '')) {
        const mark = document.createComment('iris');
        el.replaceWith(mark);
        removed.push([el, mark]);
      } else {
        // Extensions usually hide their frames in closed shadow roots.
        const shadow = el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : null;
        if (shadow) walk(shadow);
      }
    }
  };
  walk(document);
}

function restoreForeignFrames(): void {
  const stash = globalThis as Stash;
  for (const [el, src] of stash.irisBlanked ?? []) if (/^chrome-extension:/.test(src)) el.contentWindow?.location.replace(src);
  for (const [el, mark] of stash.irisRemoved ?? []) mark.replaceWith(el);
  delete stash.irisBlanked;
  delete stash.irisRemoved;
}

const ATTEMPTS = 15;

/** Attach the debugger, waiting for other extensions' frames to unload. */
export async function attachWithoutForeignFrames(tabId: number): Promise<void> {
  for (let i = 0; ; i++) {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: blankForeignFrames, args: [BLANKED_URL, i > 2] });
    try {
      return await chrome.debugger.attach({ tabId }, '1.3');
    } catch (e) {
      if (!/different extension/i.test((e as Error)?.message ?? '')) throw e;
      if (i >= ATTEMPTS) throw new Error('Another extension has a frame open on this page. Close its panel or turn that extension off, reload the page and capture again.');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

export async function restoreFrames(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: restoreForeignFrames });
}
