/** Debug view: captured tree, counts, warnings, fonts, reference screenshot, export. */
import type { Capture, IRNode } from '@iris/ir/types';
import type { Msg } from './messages';
import { loadLast } from './store';
// Generated at build time (Ajv standalone): MV3 pages cannot use eval-based validators.
import validate from '@iris/ir/standalone';

type El = HTMLElement;
function h(tag: string, attrs: Record<string, string> = {}, ...kids: (El | string | null | undefined)[]): El {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else el.setAttribute(k, v);
  }
  for (const c of kids) if (c != null) el.append(c);
  return el;
}

const fmt = (n: number) => String(+n.toFixed(3));

function fileName(c: Capture, ext: string): string {
  let host = 'page';
  try {
    host = new URL(c.url).hostname || 'file';
  } catch {
    /* keep */
  }
  const stamp = c.capturedAt.replace(/[:.]/g, '-').slice(0, 19);
  return `iris-${host}-${c.mode}-${stamp}.${ext}`;
}

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name }) as HTMLAnchorElement;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function b64ToBlob(b64: string, type: string): Blob {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Blob([u], { type });
}

function render(c: Capture) {
  const app = document.getElementById('app')!;
  app.className = '';
  app.textContent = '';
  const valid = validate(c) as boolean;
  const errors = (validate.errors || []).slice(0, 10);
  const counts = { error: 0, warning: 0, info: 0 };
  c.warnings.forEach((w) => counts[w.severity]++);

  const json = () => JSON.stringify(c);
  const button = (label: string, icon: string, cls: string) =>
    h('button', { class: cls }, label, h('img', { src: `icons/${icon}.svg`, width: '16', height: '16', alt: '' }));
  const pngBtn = button('Take screenshot', 'screenshot', 'ghost');
  pngBtn.onclick = () => c.screenshot.pngBase64 && download(fileName(c, 'png'), b64ToBlob(c.screenshot.pngBase64, 'image/png'));
  const copyBtn = button('Copy to clipboard', 'copy', 'outline');
  copyBtn.onclick = async () => {
    const label = copyBtn.firstChild!;
    label.textContent = await navigator.clipboard.writeText(json()).then(() => 'Copied', () => 'Copy failed');
    setTimeout(() => (label.textContent = 'Copy to clipboard'), 1500);
  };
  const jsonBtn = button('Download json', 'download', 'primary');
  jsonBtn.onclick = () => download(fileName(c, 'json'), new Blob([json()], { type: 'application/json' }));

  const s = c.stats;
  const stat = (value: number, label: string) => h('span', {}, h('b', {}, String(value)), ` ${label}`);
  const problems = (['error', 'warning', 'info'] as const).map((k) => `${counts[k]} ${k}`).join(' · ');

  app.append(
    h('header', {},
      h('div', { class: 'brand' }, h('img', { src: 'icons/logomark-small.svg', width: '33', height: '33', alt: '' }), 'Iris'),
      h('div', { class: 'btns' }, pngBtn, copyBtn, jsonBtn),
    ),
  );

  const summary = h('section', { class: 'summary' },
    h('div', { class: 'title' }, h('h1', {}, c.title || 'Iris capture'), h('a', { class: 'url', href: c.url, title: c.url, target: '_blank', rel: 'noreferrer' }, c.url)),
    h('div', { class: 'stats' },
      stat(s.nodes, 'nodes'), stat(s.frames, 'frames'), stat(s.texts, 'text'),
      stat(s.images, 'images'), stat(s.svgs, 'svg'),
      h('span', { title: problems }, h('b', {}, String(c.warnings.length)), ' warnings'),
    ),
    valid ? null : h('div', { class: 'error' }, 'Schema check failed'),
  );

  const shot = h('div', { class: 'shot' });
  const img = h('img', { alt: 'Reference screenshot' }) as HTMLImageElement;
  if (c.screenshot.pngBase64) img.src = `data:image/png;base64,${c.screenshot.pngBase64}`;
  const hl = h('div', { class: 'hl', hidden: '' });
  shot.append(img, hl);
  const props = h('pre', { class: 'props' }, 'Select a layer to see its IR.');

  let selRow: El | null = null;
  function select(n: IRNode, row: El) {
    selRow?.classList.remove('sel');
    selRow = row;
    row.classList.add('sel');
    const k = img.clientWidth / c.screenshot.width;
    Object.assign(hl.style, {
      left: `${(n.box.x - c.screenshot.x) * k}px`, top: `${(n.box.y - c.screenshot.y) * k}px`,
      width: `${n.box.width * k}px`, height: `${n.box.height * k}px`,
    });
    hl.hidden = false;
    const { children: _c, ...rest } = n as IRNode & { children?: unknown };
    props.textContent = JSON.stringify(n.type === 'svg' ? { ...rest, markup: `${n.markup.slice(0, 400)}…` } : rest, null, 1);
  }

  function treeNode(n: IRNode, depth: number): El {
    const kids = n.type === 'frame' ? n.children : [];
    const tog = h('span', { class: kids.length ? 'tog open' : 'tog' });
    const row = h('div', { class: 'row', title: n.source.selector },
      tog, h('span', { class: 't' }, n.type), h('span', { class: 'n' }, n.name),
      h('span', { class: 'd' }, `${fmt(n.box.width)}×${fmt(n.box.height)}`));
    const li = h('li', {}, row);
    let ul: El | null = null;
    if (kids.length) {
      ul = h('ul', {});
      kids.forEach((k) => ul!.append(treeNode(k, depth + 1)));
      if (depth > 3) (ul.hidden = true), tog.classList.remove('open');
      li.append(ul);
    }
    row.onclick = (e) => {
      if (e.target === tog && ul) {
        ul.hidden = !ul.hidden;
        tog.classList.toggle('open', !ul.hidden);
        return;
      }
      select(n, row);
    };
    return li;
  }

  const warnRows = c.warnings.map((w) =>
    h('tr', {}, h('td', { class: `sev-${w.severity}` }, w.severity), h('td', {}, h('code', {}, w.code)),
      h('td', {}, w.message), h('td', {}, h('code', {}, w.selector))));
  const fontRows = c.fonts.map((f) =>
    h('tr', {}, h('td', {}, f.family), h('td', {}, `${f.weight} ${f.style}`), h('td', {}, f.postScriptName || ''),
      h('td', {}, f.isCustomFont ? h('span', { class: 'badge' }, 'web font') : 'system'),
      h('td', {}, String(f.uses)), h('td', {}, h('code', {}, f.sourceUrl || ''))));

  app.append(
    h('main', {},
      h('div', { class: 'left' }, summary, h('section', {}, h('h2', {}, 'Layers'), h('div', { class: 'tree' }, h('ul', {}, treeNode(c.root, 0))))),
      h('div', { class: 'right' },
        valid ? null : h('section', { class: 'error' }, h('h2', {}, 'Schema errors'), h('pre', { class: 'props' }, errors.map((e) => `${e.instancePath} ${e.message}`).join('\n'))),
        h('section', {},
          h('div', {}, h('h2', {}, 'Reference screenshot'),
            h('div', { class: 'muted', title: `${c.mode} capture at (${fmt(c.screenshot.x)}, ${fmt(c.screenshot.y)}), ${s.durationMs} ms` },
              `${fmt(c.screenshot.width)}×${fmt(c.screenshot.height)}px @${fmt(c.screenshot.scale)}`)),
        ),
        h('div', { class: 'stage' }, shot),
        h('section', {}, h('h2', {}, 'Selected layer'), props),
        h('section', {}, h('h2', {}, `Warnings (${c.warnings.length})`),
          c.warnings.length ? h('table', {}, h('tr', {}, h('th', {}, 'Severity'), h('th', {}, 'Code'), h('th', {}, 'Message'), h('th', {}, 'Selector')), ...warnRows) : h('p', { class: 'muted' }, 'None.')),
        h('section', {}, h('h2', {}, `Fonts (${c.fonts.length})`),
          h('table', {}, h('tr', {}, h('th', {}, 'Family'), h('th', {}, 'Style'), h('th', {}, 'PostScript'), h('th', {}, 'Type'), h('th', {}, 'Runs'), h('th', {}, 'Source')), ...fontRows)),
      ),
    ),
  );
}

(async () => {
  const app = document.getElementById('app')!;
  const last = await loadLast().catch(() => undefined);
  if (!last) {
    app.textContent = 'No capture yet. Use the Iris toolbar button on a page.';
    return;
  }
  if (!last.ok) {
    app.className = 'empty';
    app.textContent = '';
    app.append(h('h1', { class: 'error' }, 'Capture failed'), h('p', {}, last.error), h('p', { class: 'muted' }, last.url || ''));
    return;
  }
  render(last.capture);
})();

/** The toolbar icon was clicked on this page. Each run of panel.js opens the menu, or closes it when open. */
chrome.runtime.onMessage.addListener((msg: Msg) => {
  if (msg.type !== 'toggle-panel') return;
  const script = h('script', { src: 'panel.js' });
  document.head.append(script);
  script.remove();
});
