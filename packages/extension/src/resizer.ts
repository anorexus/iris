/**
 * Viewport size pill, injected into tabs where the user clicked the Iris icon.
 * Appears at the bottom right while the window is being resized and fades out within 5 s.
 * In a small window without tabs it stays, because there is no toolbar: its logo opens the menu.
 * The fields and the preset menu resize the window. Nothing is in the page while the pill is hidden.
 */
import logo from '../../../assets/logomark-round.svg';
import down from '../../../assets/down.svg';
import close from '../../../assets/close.svg';
import regular from '@fontsource/manrope/files/manrope-latin-400-normal.woff2';
import medium from '@fontsource/manrope/files/manrope-latin-500-normal.woff2';
import semibold from '@fontsource/manrope/files/manrope-latin-600-normal.woff2';
import type { Msg, Reply } from './messages';
import { sizeControls } from './size';

(() => {
  const w = window as unknown as { __irisResizer?: () => void; __irisPanel?: () => void; __irisPill?: (show: boolean) => void; __irisPopup?: boolean };
  if (w.__irisResizer) return; // already watching

  const FADE = 400;
  const HOLD = 4800 - FADE; // gone just before 5 s

  const host = document.createElement('iris-resizer');
  host.style.cssText = 'all:initial;position:fixed;right:8px;bottom:8px;z-index:2147483647';
  const shadow = host.attachShadow({ mode: 'closed' });
  const field = (name: string) => `<label class="field"><input inputmode="numeric" maxlength="5" autocomplete="off" spellcheck="false" aria-label="${name} in pixels"><span>px</span></label>`;
  shadow.innerHTML = `
    <style>
      *{box-sizing:border-box;margin:0}
      .wrap{position:relative;font:400 14px/20px 'Iris Manrope',system-ui,sans-serif;color:#8c8c8d;white-space:nowrap;transition:opacity ${FADE}ms ease;@starting-style{opacity:0}}
      .wrap.out{opacity:0}
      .bar,.title,.size,.buttons,.field,button{display:flex;align-items:center}
      .bar{gap:16px;padding:4px;border-radius:20px;background:#18181a;box-shadow:inset 0 1px 2px rgba(255,255,255,.04)}
      .title{gap:8px;font-size:12px;font-weight:600;line-height:16px}
      .size,.buttons{gap:4px}
      svg{display:block;flex:none;width:12px;height:12px}
      .title svg{width:28px;height:28px}
      .size>svg path{fill:#5d5d5f}
      .field{gap:8px;height:32px;padding:2px 2px 2px 12px;border-radius:8px;background:#0e0e10;box-shadow:0 1px 1px rgba(255,255,255,.08);cursor:text}
      .field:focus-within{box-shadow:inset 0 0 0 1px rgba(255,255,255,.24)}
      .field span{width:28px;height:28px;padding:3px 0 5px;border-radius:6px;background:#18181a;box-shadow:inset 0 1px 2px rgba(255,255,255,.04);text-align:center}
      input{width:36px;padding:0;border:0;outline:0;background:none;color:#e8e8e8;caret-color:#e8e8e8;font:inherit;font-weight:500}
      @supports (field-sizing:content){input{width:auto;min-width:8px;field-sizing:content}}
      input::placeholder{color:#5d5d5f;opacity:1}
      button{justify-content:center;width:32px;height:32px;padding:0;border:1px solid rgba(255,255,255,.08);border-radius:32px;background:#18181a;color:#e8e8e8;font:inherit;cursor:pointer}
      button:hover{filter:brightness(1.3)}
      button:focus-visible{outline:2px solid rgba(255,255,255,.48);outline-offset:1px}
      .logo{width:28px;height:28px;border:0;background:none}
      .close{border-color:transparent;background:#0e0e10;background-clip:padding-box;box-shadow:0 1px 1px rgba(255,255,255,.08)}
      .menu{position:absolute;right:0;bottom:calc(100% + 8px);display:grid;max-height:calc(100vh - 64px);overflow:auto;scrollbar-width:none;padding:4px;border-radius:12px;background:#18181a;box-shadow:inset 0 1px 2px rgba(255,255,255,.04)}
      .menu[hidden]{display:none}
      .menu button{justify-content:space-between;gap:24px;width:auto;padding:0 12px;border:0;border-radius:8px;font-weight:500}
      .menu span{color:#8c8c8d;font-weight:400}
      .menu button:hover{background:#242426;filter:none}
      .popup .close{display:none}
      .confirm{position:absolute;right:0;bottom:calc(100% + 8px);display:grid;gap:4px;width:min(320px,calc(100vw - 16px));padding:12px;border-radius:12px;background:#18181a;box-shadow:inset 0 1px 2px rgba(255,255,255,.04);white-space:normal}
      .confirm[hidden]{display:none}
      .confirm strong{color:#e8e8e8;font-weight:600}
      .confirm p{font-size:12px;line-height:16px}
      .confirm div{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px}
      .confirm button{width:auto;border-radius:8px;font-weight:500}
      .confirm .go{background:#e8e8e8;color:#18181a}
      @media (max-width:420px){.title span{display:none}}
    </style>
    <div class="wrap">
      <div class="menu" id="presets" hidden></div>
      <div class="confirm" role="alertdialog" aria-label="Open in a small window?" hidden></div>
      <div class="bar" role="group" aria-label="Viewport size">
        <div class="title"><button class="logo" aria-label="Open Iris" title="Open Iris">${logo}</button><span>Viewport size</span></div>
        <div class="size">${field('Width')}${close}${field('Height')}</div>
        <div class="buttons">
          <button class="more" aria-label="Preset sizes" title="Preset sizes" aria-expanded="false" aria-controls="presets">${down}</button>
          <button class="close" aria-label="Close" title="Close">${close}</button>
        </div>
      </div>
    </div>`;
  const wrap = shadow.querySelector('.wrap') as HTMLElement;
  // Bytes, not a URL, so the page's font-src CSP does not apply.
  const pageFonts = document.fonts as unknown as Set<FontFace>;
  const fonts = [[regular, '400'], [medium, '500'], [semibold, '600']].map(([data, weight]) => new FontFace('Iris Manrope', data as Uint8Array<ArrayBuffer>, { weight: weight as string }));

  let outer = [window.outerWidth, window.outerHeight];
  let timer = 0;

  /** Set by the worker: this window has no tabs or toolbar. */
  const phone = () => !!w.__irisPopup;
  const viewport = () => [window.innerWidth, window.innerHeight];

  function show() {
    // After Iris is reloaded or updated, the pill of the old version stays in open pages but has lost its worker.
    if (!chrome.runtime?.id) return w.__irisResizer?.();
    document.querySelectorAll('iris-resizer').forEach((el) => el !== host && el.remove());
    if (!host.isConnected) {
      fonts.forEach((f) => (pageFonts.add(f), f.load().catch(() => {})));
      document.documentElement.appendChild(host);
    }
    controls.refresh();
    wrap.classList.toggle('popup', phone());
    wrap.classList.remove('out');
    clearTimeout(timer);
    timer = window.setTimeout(fade, HOLD);
  }

  function fade() {
    // Stay while it is in use.
    if (phone() || wrap.matches(':hover') || controls.editing()) {
      timer = window.setTimeout(fade, HOLD);
      return;
    }
    wrap.classList.add('out');
    timer = window.setTimeout(remove, FADE);
  }

  function remove() {
    clearTimeout(timer);
    controls.closeMenu();
    host.remove();
    fonts.forEach((f) => pageFonts.delete(f));
  }

  function onResize() {
    // Page zoom, DevTools and Chrome's own bars change the viewport but not the window.
    const now = [window.outerWidth, window.outerHeight];
    const moved = now[0] !== outer[0] || now[1] !== outer[1];
    outer = now;
    // The open menu shows the size itself.
    if (moved && !w.__irisPanel) show();
    else if (host.isConnected) controls.refresh();
  }

  async function resizeTo(width: number, height: number, confirmed: boolean) {
    show();
    const msg: Msg = { type: 'resize-window', width, height, confirmed };
    const reply: Reply | undefined = await chrome.runtime.sendMessage(msg).catch(() => undefined);
    if (host.isConnected) show(); // the size Chrome really allowed
    return !!reply?.ok && !!reply.confirm;
  }

  const controls = sizeControls(shadow, viewport, resizeTo);
  // Typing here must not trigger the page's keyboard shortcuts.
  for (const type of ['keydown', 'keypress', 'keyup']) host.addEventListener(type, (e) => e.stopPropagation());
  shadow.querySelector('button.close')!.addEventListener('click', remove);
  shadow.querySelector('.logo')!.addEventListener('click', () => {
    const msg: Msg = { type: 'open-menu' };
    chrome.runtime.sendMessage(msg).catch(() => undefined);
  });
  window.addEventListener('resize', onResize);
  w.__irisPill = (visible) => {
    if (!visible) remove();
    else if (phone() && !w.__irisPanel) show();
  };
  w.__irisResizer = () => {
    window.removeEventListener('resize', onResize);
    remove();
    w.__irisResizer = undefined;
    w.__irisPill = undefined;
  };
  w.__irisPill(true);
})();
