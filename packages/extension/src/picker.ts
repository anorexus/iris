/**
 * Element picker, injected into the page on demand.
 * Hover highlights, click selects, ↑/↓ move to parent/child, Enter captures, Esc cancels.
 * All UI lives in a closed shadow root and is removed before the capture starts.
 */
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
      .bar{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);display:flex;gap:6px;align-items:center;
        font:13px system-ui,sans-serif;background:#111;color:#eee;padding:8px 10px;border-radius:10px;pointer-events:auto;box-shadow:0 6px 24px rgba(0,0,0,.3)}
      .bar button{font:inherit;border:0;border-radius:6px;padding:5px 10px;cursor:pointer;background:#333;color:#fff}
      .bar button.go{background:#7c3aed}
      .bar button:disabled{opacity:.4;cursor:default}
      .hint{opacity:.7;margin-right:6px}
    </style>
    <div class="box" hidden></div><div class="tag" hidden></div>
    <div class="bar">
      <span class="hint">Click an element · ↑ parent · ↓ child · Enter capture · Esc cancel</span>
      <button class="parent" disabled>Select parent</button>
      <button class="go" disabled>Capture</button>
      <button class="cancel">Cancel</button>
    </div>`;
  const box = shadow.querySelector('.box') as HTMLElement;
  const tag = shadow.querySelector('.tag') as HTMLElement;
  const bar = shadow.querySelector('.bar') as HTMLElement;
  const parentBtn = shadow.querySelector('.parent') as HTMLButtonElement;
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
    if (e.composedPath().includes(bar)) return; // toolbar buttons handle themselves
    e.preventDefault();
    e.stopImmediatePropagation();
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (isOwn(el)) return;
    trail.length = 0;
    lock(el);
  }

  function block(e: Event) {
    if (e.composedPath().includes(bar)) return;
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
