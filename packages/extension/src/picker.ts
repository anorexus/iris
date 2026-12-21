/**
 * Element picker, injected into the page on demand.
 * Hover highlights, click selects, ↑/↓ move to parent/child, Enter captures, Esc cancels.
 * All UI lives in a closed shadow root and is removed before the capture starts.
 */
import up from '../../../assets/up.svg';
import down from '../../../assets/down.svg';
import capture from '../../../assets/capture.svg';
import close from '../../../assets/close.svg';
import regular from '@fontsource/manrope/files/manrope-latin-400-normal.woff2';
import semibold from '@fontsource/manrope/files/manrope-latin-600-normal.woff2';

(() => {
  const ROOT_ATTR = 'data-iris-root';
  const w = window as unknown as { __irisPicker?: () => void };
  if (w.__irisPicker) w.__irisPicker(); // re-injection: restart cleanly

  const host = document.createElement('iris-picker');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      .box{position:fixed;border:2px solid #7c3aed;background:rgba(124,58,237,.12);pointer-events:none;box-sizing:border-box;transition:all .05s}
      .box.locked{border-color:#16a34a;background:rgba(22,163,74,.12)}
      .tag{position:fixed;font:12px/1.4 system-ui,sans-serif;background:#111;color:#fff;padding:2px 6px;border-radius:4px;pointer-events:none;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis}
      .bar{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);display:flex;gap:4px;align-items:center;box-sizing:border-box;width:max-content;max-width:calc(100vw - 16px);
        padding:4px 4px 4px 0;border-radius:32px;background:#18181a;color:#8c8c8d;font:400 14px/20px 'Iris Manrope',system-ui,sans-serif;white-space:nowrap;pointer-events:auto;
        box-shadow:inset 0 1px 2px rgba(255,255,255,.04),0 6px 24px rgba(0,0,0,.3)}
      .hint{display:flex;gap:8px;align-items:center;padding:0 24px}
      .hint i{width:4px;height:4px;border-radius:50%;background:#2f2f31}
      button{display:flex;flex:none;gap:4px;align-items:center;justify-content:center;box-sizing:border-box;width:40px;height:40px;margin:0;padding:0;border:1px solid rgba(255,255,255,.08);border-radius:32px;background:#18181a;color:#e8e8e8;cursor:pointer}
      button:hover:enabled{filter:brightness(1.3)}
      button:focus-visible{outline:2px solid rgba(255,255,255,.48);outline-offset:1px}
      button:disabled{opacity:.4;cursor:default}
      button svg{display:block;width:16px;height:16px}
      .go{width:auto;padding:0 11px 0 15px;font:600 13px/18px 'Iris Manrope',system-ui,sans-serif;border-color:rgba(255,255,255,.24);
        background:linear-gradient(rgba(255,255,255,.12),rgba(255,255,255,.32)),#18181a;box-shadow:inset 0 0 4px rgba(255,255,255,.24)}
      .cancel{border-color:transparent;background:#0e0e10;box-shadow:0 1px 1px rgba(255,255,255,.08)}
      @media (max-width:880px){.hint{display:none}.bar{padding-left:4px}}
    </style>
    <div class="box" hidden></div><div class="tag" hidden></div>
    <div class="bar">
      <div class="hint">
        <span>Click an element</span><i></i><span>↑ up - parent</span><i></i><span>↓ down - child</span><i></i><span>↵ enter - capture</span><i></i><span>⎋ esc - cancel</span>
      </div>
      <button class="parent" aria-label="Select parent" title="Select parent" disabled>${up}</button>
      <button class="child" aria-label="Select child" title="Select child" disabled>${down}</button>
      <button class="go" disabled>Capture ${capture}</button>
      <button class="cancel" aria-label="Cancel" title="Cancel">${close}</button>
    </div>`;
  // Bytes, not a URL, so the page's font-src CSP does not apply. Removed before capture.
  const fonts = [[regular, '400'], [semibold, '600']].map(([data, weight]) => new FontFace('Iris Manrope', data as Uint8Array<ArrayBuffer>, { weight: weight as string }));
  fonts.forEach((f) => ((document.fonts as unknown as Set<FontFace>).add(f), f.load().catch(() => {})));
  const box = shadow.querySelector('.box') as HTMLElement;
  const tag = shadow.querySelector('.tag') as HTMLElement;
  const parentBtn = shadow.querySelector('.parent') as HTMLButtonElement;
  const childBtn = shadow.querySelector('.child') as HTMLButtonElement;
  const goBtn = shadow.querySelector('.go') as HTMLButtonElement;
  const cancelBtn = shadow.querySelector('.cancel') as HTMLButtonElement;
  document.documentElement.appendChild(host);

  let hovered: Element | null = null;
  let locked: Element | null = null;
  const trail: Element[] = []; // for ↓ after ↑

  function describe(el: Element): string {
    const id = el.id ? `#${el.id}` : '';
    const cls = el.classList.length ? '.' + Array.from(el.classList).slice(0, 3).join('.') : '';
    const r = el.getBoundingClientRect();
    return `${el.tagName.toLowerCase()}${id}${cls}  ${+r.width.toFixed(2)}×${+r.height.toFixed(2)}`;
  }

  function show(el: Element | null) {
    if (!el) {
      box.hidden = tag.hidden = true;
      return;
    }
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    box.classList.toggle('locked', el === locked);
    tag.textContent = describe(el);
    tag.style.left = `${Math.max(0, r.left)}px`;
    tag.style.top = `${r.top > 24 ? r.top - 22 : r.bottom + 4}px`;
    box.hidden = tag.hidden = false;
  }

  function isOwn(el: Element | null) {
    return !el || el === host;
  }

  function lock(el: Element | null) {
    locked = el;
    parentBtn.disabled = !el || !el.parentElement || el === document.documentElement;
    childBtn.disabled = !el || !(trail.length || el.firstElementChild);
    goBtn.disabled = !el;
    show(el);
  }

  function onMove(e: MouseEvent) {
    if (locked) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (isOwn(el) || el === hovered) return;
    hovered = el;
    show(el);
  }

  function onClick(e: MouseEvent) {
    if (e.composedPath().includes(host)) return; // toolbar buttons handle themselves
    e.preventDefault();
    e.stopImmediatePropagation();
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (isOwn(el)) return;
    trail.length = 0;
    lock(el);
  }

  function block(e: Event) {
    if (e.composedPath().includes(host)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function parent() {
    const cur = locked || hovered;
    if (!cur || !cur.parentElement) return;
    trail.push(cur);
    lock(cur.parentElement);
  }

  function child() {
    const cur = locked || hovered;
    if (!cur) return;
    const next = trail.pop() || cur.firstElementChild;
    if (next) lock(next);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') cancel();
    else if (e.key === 'ArrowUp') parent();
    else if (e.key === 'ArrowDown') child();
    else if (e.key === 'Enter' && (locked || hovered)) go();
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function cleanup() {
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('mousedown', block, true);
    window.removeEventListener('mouseup', block, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    host.remove();
    fonts.forEach((f) => (document.fonts as unknown as Set<FontFace>).delete(f));
    w.__irisPicker = undefined;
  }

  function cancel() {
    cleanup();
    chrome.runtime.sendMessage({ type: 'picker-cancelled' });
  }

  function go() {
    const el = locked || hovered;
    if (!el) return;
    document.querySelectorAll(`[${ROOT_ATTR}]`).forEach((x) => x.removeAttribute(ROOT_ATTR));
    el.setAttribute(ROOT_ATTR, '');
    cleanup();
    // Let the overlay removal paint before the debugger attaches.
    requestAnimationFrame(() => requestAnimationFrame(() => chrome.runtime.sendMessage({ type: 'picked' })));
  }

  function onScroll() {
    show(locked || hovered);
  }

  parentBtn.addEventListener('click', parent);
  childBtn.addEventListener('click', child);
  goBtn.addEventListener('click', go);
  cancelBtn.addEventListener('click', cancel);
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('mousedown', block, true);
  window.addEventListener('mouseup', block, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
  w.__irisPicker = cleanup;
})();
