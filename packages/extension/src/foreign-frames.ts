/**
 * chrome.debugger refuses a tab that holds another extension's frame (password managers etc.),
 * so take those frames out for the capture and put them back afterwards.
 * Both functions are injected with chrome.scripting and must be self-contained.
 */
type Stash = { irisRemoved?: [Element, Comment][] };

export function removeForeignFrames(): void {
  const removed: [Element, Comment][] = [];
  const walk = (root: Document | ShadowRoot) => {
    for (const el of Array.from(root.querySelectorAll('*'))) {
      const url = el.getAttribute('src') ?? el.getAttribute('data') ?? '';
      if (/^(IFRAME|FRAME|EMBED|OBJECT)$/.test(el.tagName) && url.startsWith('chrome-extension://') && !url.startsWith(chrome.runtime.getURL(''))) {
        const mark = document.createComment('iris');
        el.replaceWith(mark);
        removed.push([el, mark]);
        continue;
      }
      // Extensions usually hide their frames in closed shadow roots.
      const shadow = el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : null;
      if (shadow) walk(shadow);
    }
  };
  walk(document);
  (globalThis as Stash).irisRemoved = removed;
}

export function restoreForeignFrames(): void {
  for (const [el, mark] of (globalThis as Stash).irisRemoved ?? []) mark.replaceWith(el);
  delete (globalThis as Stash).irisRemoved;
}
