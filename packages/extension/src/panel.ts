/**
 * The Iris menu, shown as a rounded panel at the top right of the page when the toolbar icon is clicked.
 * Chrome's own popup window cannot be rounded. It stays the fallback for pages where this panel cannot show.
 * Markup and styles come from static/popup.html and popup.css, so both look the same.
 */
import html from '../static/popup.html';
import css from '../static/popup.css';
import confirmCss from '../static/confirm.css';
import logomark from '../../../assets/logomark-small.svg';
import full from '../../../assets/full.svg';
import selection from '../../../assets/selection.svg';
import last from '../../../assets/last.svg';
import brand from '../../../assets/logo-mark.svg';
import closeIcon from '../../../assets/close.svg';
import down from '../../../assets/down.svg';
import regular from '@fontsource/manrope/files/manrope-latin-400-normal.woff2';
import medium from '@fontsource/manrope/files/manrope-latin-500-normal.woff2';
import semibold from '@fontsource/manrope/files/manrope-latin-600-normal.woff2';
import type { Msg, Reply } from './messages';
import { sizeControls } from './size';

(() => {
  const w = window as unknown as { __irisPanel?: () => void; __irisPicker?: () => void; __irisPill?: (show: boolean) => void };
  if (w.__irisPanel) return w.__irisPanel(); // a second click on the icon closes it
  w.__irisPicker?.(); // the picker blocks clicks on everything but itself

  // Inline SVG, because the page's img-src CSP may block images. Icons share ids, so make them unique.
  const icons: Record<string, string> = { 'logomark-small': logomark, full, selection, last, 'logo-mark': brand, close: closeIcon, down };
  const body = /<body>([\s\S]*?)<script/.exec(html)![1].replace(
    /<img src="icons\/([\w-]+)\.svg" width="([\d.]+)" height="([\d.]+)" alt="">/g,
    (_, name: string, width: string, height: string) =>
      icons[name]
        .replace(/(id="|url\(#)/g, `$1${name}-`)
        .replace(/<svg width="[\d.]+" height="[\d.]+"/, `<svg aria-hidden="true" width="${width}" height="${height}"`),
  );

  const host = document.createElement('iris-panel');
  host.style.cssText = 'all:initial;position:fixed;top:8px;right:8px;z-index:2147483647';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      *{box-sizing:border-box;margin:0}
      ${css.replaceAll('Manrope', "'Iris Manrope'")}
      ${confirmCss}
      :focus-visible{outline:2px solid rgb(255 255 255 / 48%);outline-offset:1px}
      .window{max-height:calc(100vh - 16px);overflow:auto;scrollbar-width:none;border-radius:12px;outline:0;box-shadow:0 0 0 1px rgb(255 255 255 / 8%),0 6px 24px rgb(0 0 0 / 30%)}
      #version{right:auto;left:12px}
      .close{position:absolute;top:12px;right:12px;z-index:1;justify-content:center;width:24px;height:24px;padding:0;border-radius:32px}
      .close svg{width:12px;height:12px}
    </style>
    <div class="window" role="dialog" aria-label="Iris" tabindex="-1">${body}</div>`;
  const $ = (id: string) => shadow.getElementById(id)!;
  const panel = shadow.querySelector('.window') as HTMLElement;

  const { version, version_name } = chrome.runtime.getManifest();
  $('version').textContent = `v${version_name ?? version}`;
  const closeBtn = document.createElement('button');
  closeBtn.className = 'close';
  closeBtn.title = 'Close';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.innerHTML = closeIcon;
  shadow.querySelector('.card')!.append(closeBtn);

  // Bytes, not a URL, so the page's font-src CSP does not apply.
  const pageFonts = document.fonts as unknown as Set<FontFace>;
  const fonts = [[regular, '400'], [medium, '500'], [semibold, '600']].map(([data, weight]) => new FontFace('Iris Manrope', data as Uint8Array<ArrayBuffer>, { weight: weight as string }));
  const focused = document.activeElement;

  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!size.escape()) close();
  }

  function onOutside(e: Event) {
    if (!e.composedPath().includes(host)) close();
  }

  function close() {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('resize', size.refresh);
    const hadFocus = document.activeElement === host;
    host.remove();
    fonts.forEach((f) => pageFonts.delete(f));
    if (hadFocus && focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    w.__irisPanel = undefined;
    w.__irisPill?.(true);
  }

  async function run(type: 'panel-full' | 'panel-pick' | 'panel-last') {
    const msg: Msg = { type };
    try {
      if (type !== 'panel-last' && location.protocol === 'chrome-extension:') throw new Error('Chrome does not allow capturing this page.');
      const reply: Reply = await chrome.runtime.sendMessage(msg); // the worker closes the panel
      if (!reply.ok) throw new Error(reply.error);
      w.__irisPanel?.(); // the worker cannot reach into the result page
    } catch (e) {
      // After an update of Iris, panels opened by the old version have lost their worker.
      $('error').textContent = chrome.runtime?.id ? (e as Error).message : 'Iris was updated. Reload this page.';
      $('error').hidden = false;
    }
  }

  const size = sizeControls(shadow, () => [window.innerWidth, window.innerHeight], async (width, height, confirmed) => {
    const msg: Msg = { type: 'resize-window', width, height, confirmed };
    const reply: Reply | undefined = await chrome.runtime.sendMessage(msg).catch(() => undefined);
    size.refresh(); // the size Chrome really allowed
    return !!reply?.ok && !!reply.confirm;
  });
  // The worker cannot measure Iris's own result page.
  $('size').hidden = location.protocol === 'chrome-extension:';
  size.refresh();

  $('full').addEventListener('click', () => run('panel-full'));
  $('pick').addEventListener('click', () => run('panel-pick'));
  $('last').addEventListener('click', () => run('panel-last'));
  closeBtn.addEventListener('click', close);
  // The page must not react to use of the panel, for example by closing a menu the user wants to capture.
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'keydown', 'keypress', 'keyup', 'focusin']) host.addEventListener(type, (e) => e.stopPropagation());
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('resize', size.refresh);

  fonts.forEach((f) => (pageFonts.add(f), f.load().catch(() => {})));
  document.documentElement.appendChild(host);
  panel.focus({ preventScroll: true });
  w.__irisPanel = close;
  w.__irisPill?.(false);
})();
