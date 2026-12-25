/** Plugin UI (iframe): file input, validation, font report, progress, result. */
import sample from './sample.json';
import { IR_VERSION, type Capture, type IRNode, type Warning } from '@iris/ir/types';
import validate from '@iris/ir/standalone';
import { diffPixels, type Rect } from './diff';
import { fontLink, type FontEntry } from './fonts';
import type { CaptureForMain, MainToUi, UiToMain } from './messages';
import arrow from '../../../assets/arrow-right.svg';
import logo from '../../../assets/logomark-small.svg';
import logoEye from '../../../assets/logo-eye.svg';
import logoStar from '../../../assets/logo-star.svg';
import refresh from '../../../assets/refresh.svg';
import clipboard from '../../../assets/clipboard.svg';
import importIcon from '../../../assets/import.svg';
import warning from '../../../assets/warning.svg';
import check from '../../../assets/checkmark-stroke.svg';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const post = (m: UiToMain) => parent.postMessage({ pluginMessage: m }, '*');
const fmt = (n: number) => String(+n.toFixed(3));

let capture: Capture | null = null;
let fontEntries: FontEntry[] = [];

/** Slides the full-width fill in from the left: transforms animate smoothly, `width` does not. */
function setProgress(ratio: number) {
  $('barFill').style.transform = `translateX(${(ratio - 1) * 100}%)`;
}

function show(section: 'pick' | 'review' | 'progress' | 'result') {
  for (const s of ['pick', 'review', 'progress', 'result']) $(s).hidden = s !== section;
}

function svgUrl(svg: string) {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function el(tag: string, text?: string, cls?: string): HTMLElement {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function pickError(msg: string) {
  const p = $('pickError');
  p.textContent = msg;
  p.hidden = false;
  show('pick');
}

async function load(file: File) {
  $('pickError').hidden = true;
  let data: unknown;
  try {
    data = JSON.parse(await file.text());
  } catch {
    return pickError('This file is not valid JSON.');
  }
  open(data);
}

/** Check a capture and show it for review. */
function open(data: unknown) {
  $('pickError').hidden = true;
  const version = (data as { version?: unknown })?.version;
  if (typeof version !== 'number') return pickError('This is not an Iris capture.');
  if (version > IR_VERSION) return pickError('This capture was made by a newer Iris extension. Update the Iris plugin, then try again.');
  if (version < IR_VERSION) return pickError('This capture was made by an older Iris extension. Update the extension, then capture the page again.');
  if (!validate(data)) {
    const errs = (validate.errors || []).slice(0, 5).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
    return pickError(`This is not a valid Iris capture: ${errs}`);
  }
  capture = data as Capture;
  renderSummary(capture);
  show('review');
  $<HTMLButtonElement>('import').disabled = true;
  $('fontStatus').textContent = 'Checking fonts…';
  $('fonts').textContent = '';
  const forMain: CaptureForMain = { ...capture, screenshot: { ...capture.screenshot, pngBase64: '' } };
  post({ type: 'analyze', capture: forMain });
}

function renderSummary(c: Capture) {
  const box = $('summary');
  box.textContent = '';
  const add = (k: string, v: string, cls?: string) => box.append(el('dt', k), el('dd', v, cls));
  add('Page', c.title || '(untitled)');
  add('Size', `${fmt(c.root.box.width)} × ${fmt(c.root.box.height)}`);
  add('Layers', `${c.stats.nodes} (${c.stats.frames} frames, ${c.stats.texts} text, ${c.stats.images} images, ${c.stats.svgs} svg)`);
  const w = c.warnings.length;
  add('Warnings', w ? `${w} from capture` : 'none', w ? 'warning-text' : undefined);
}

function renderFonts(entries: FontEntry[]) {
  fontEntries = entries;
  const box = $('fonts');
  box.textContent = '';
  const pair = (k: string, v: string) => {
    const row = el('div', undefined, 'pair');
    row.append(el('span', k), el('span', v));
    return row;
  };
  for (const e of entries) {
    const card = el('div', undefined, 'card');
    const label = { exact: 'Available', substitute: 'Substitute', missing: 'Missing' }[e.status];
    const style = e.wanted.style !== 'normal' ? ` ${e.wanted.style}` : '';
    const info = el('div', undefined, 'font-info');
    info.append(
      el('span', label, `pill ${e.status === 'exact' ? 'is-positive' : 'is-warning'}`),
      pair('Browser', `${e.wanted.family} ${e.wanted.weight}${style}${e.isCustomFont ? ' (web font)' : ''}`),
      pair('Figma', `${e.font.family} ${e.font.style}`),
    );
    card.append(info);
    const url = e.status === 'missing' ? fontLink(e.wanted.family) : undefined;
    if (url) {
      const a = el('a', 'Download font', 'fy-btn font-link') as HTMLAnchorElement;
      a.href = url;
      a.target = '_blank';
      a.rel = 'noreferrer';
      const glyph = el('span', undefined, 'fy-glyph');
      const img = document.createElement('img');
      img.src = svgUrl(arrow);
      img.alt = '';
      glyph.append(img);
      a.append(glyph);
      card.append(a);
    }
    card.title = e.note;
    box.append(card);
  }
  const n = (s: string) => entries.filter((e) => e.status === s).length;
  $('fontStatus').textContent = `${entries.length} font${entries.length === 1 ? '' : 's'}: ${n('exact')} available, ${n('substitute')} substituted, ${n('missing')} missing.`;
  $<HTMLButtonElement>('import').disabled = false;
}

function renderResult(m: Extract<MainToUi, { type: 'done' }>) {
  const fontWarnings: Warning[] = fontEntries
    .filter((e) => e.status !== 'exact')
    .map((e) => ({ code: `font-${e.status}`, message: e.note, selector: e.wanted.family, severity: e.status === 'missing' ? 'warning' : 'info' }));
  const all = [...m.warnings, ...fontWarnings, ...(capture?.warnings || [])];
  const rank = { error: 0, warning: 1, info: 2 };
  all.sort((a, b) => rank[a.severity] - rank[b.severity]);
  $('resultText').textContent = `Imported ${m.created} layers in ${(m.durationMs / 1000).toFixed(1)} s${m.autoLayouts ? `, ${m.autoLayouts} with auto layout` : ''}${m.failed ? `, ${m.failed} failed` : ''}`;
  $('warnCount').textContent = `${all.length} item${all.length === 1 ? '' : 's'}`;
  const list = $('warns');
  list.textContent = '';
  for (const w of all) {
    const li = el('li');
    li.title = w.severity;
    li.append(el('span', w.message), el('code', w.selector));
    list.append(li);
  }
  show('result');
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => (URL.revokeObjectURL(url), resolve(img));
    img.onerror = () => reject(new Error('could not read image'));
    img.src = url;
  });
}

/** Image boxes in comparison pixels: Figma resamples images differently from the browser. */
function imageRects(width: number): Rect[] {
  const { root, screenshot } = capture!;
  const k = width / screenshot.width;
  const rects: Rect[] = [];
  // Only the part of an image that its parents let through.
  const walk = (n: IRNode, clip: Rect) => {
    if (n.type !== 'image' && n.type !== 'frame') return;
    const x = Math.max(n.box.x, clip.x);
    const y = Math.max(n.box.y, clip.y);
    const box = { x, y, width: Math.min(n.box.x + n.box.width, clip.x + clip.width) - x, height: Math.min(n.box.y + n.box.height, clip.y + clip.height) - y };
    if (n.type === 'frame') n.children.forEach((c) => walk(c, n.clip ? box : clip));
    else if (box.width > 0 && box.height > 0) rects.push({ x: (x - screenshot.x) * k, y: (y - screenshot.y) * k, width: box.width * k, height: box.height * k });
  };
  walk(root, root.box);
  return rects;
}

async function compare(png: Uint8Array) {
  const b64 = capture?.screenshot.pngBase64;
  if (!b64) return void ($('diffText').textContent = 'This capture has no screenshot.');
  try {
    const shot = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' });
    const [ref, render] = await Promise.all([loadImage(shot), loadImage(new Blob([png as BlobPart], { type: 'image/png' }))]);
    const canvas = $<HTMLCanvasElement>('diff');
    canvas.width = render.width;
    canvas.height = render.height;
    const g = canvas.getContext('2d')!;
    const pixels = (img: HTMLImageElement) => {
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
      return g.getImageData(0, 0, canvas.width, canvas.height);
    };
    const a = pixels(ref);
    const b = pixels(render);
    const out = g.createImageData(canvas.width, canvas.height);
    const score = diffPixels(a.data, b.data, out.data, canvas.width, imageRects(canvas.width));
    g.putImageData(out, 0, 0);
    canvas.hidden = false;
    $('paste').hidden = false;
    $('diffText').textContent = `${score.toFixed(1)}% match. Differences are red; images are ignored.`;
  } catch (e) {
    $('diffText').textContent = `Comparison failed: ${(e as Error).message}`;
  }
}

window.onmessage = (ev: MessageEvent) => {
  const m = ev.data?.pluginMessage as MainToUi | undefined;
  if (!m) return;
  if (m.type === 'font-report') renderFonts(m.entries);
  else if (m.type === 'progress') {
    setProgress(m.done / Math.max(1, m.total));
    $('progressText').textContent = `${m.done}/${m.total} layers`;
  } else if (m.type === 'done') {
    $('diffText').textContent = 'Comparing…';
    $('diff').hidden = true;
    $('paste').hidden = true;
    renderResult(m);
  } else if (m.type === 'render') compare(m.png);
  else if (m.type === 'render-failed') $('diffText').textContent = `Comparison failed: ${m.message}`;
  else if (m.type === 'error') pickError(`Import failed: ${m.message}`);
};

const icons: Record<string, string> = {
  arrow,
  logo,
  // Progress screen: eye and star are separate images, so CSS can turn the star on the compositor,
  // which keeps moving while Figma's main thread is busy. An animation inside the SVG would not.
  logoEye,
  logoStar,
  refresh,
  clipboard,
  import: importIcon,
  warning,
  check,
};
for (const img of Array.from(document.querySelectorAll<HTMLImageElement>('img[data-icon]'))) {
  img.src = svgUrl(icons[img.dataset.icon!]);
}

const input = $<HTMLInputElement>('file');
input.onchange = () => input.files?.[0] && load(input.files[0]);
const drop = $('drop');
const choose = () => {
  // Cleared so that picking the same file again still fires `change`.
  input.value = '';
  input.click();
};
drop.onclick = choose;
drop.onkeydown = (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  choose();
};
// A click on the card opens the file picker, so pasting must work without one.
window.focus();
drop.ondragover = (e) => {
  e.preventDefault();
  drop.classList.add('over');
};
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const f = e.dataTransfer?.files?.[0];
  if (f) load(f);
};
document.onpaste = (e) => {
  if ($('pick').hidden) return;
  const file = e.clipboardData?.files[0];
  const text = e.clipboardData?.getData('text');
  if (!file && !text) return;
  e.preventDefault();
  load(file || new File([text!], 'clipboard.json'));
};
$('sample').onclick = () => open(sample);
$('how').onclick = () => {
  const steps = $('howSteps');
  steps.hidden = !steps.hidden;
  $('how').setAttribute('aria-expanded', String(!steps.hidden));
};
const restart = () => {
  input.value = '';
  show('pick');
};
$('back').onclick = restart;
$('another').onclick = restart;
$('close').onclick = () => post({ type: 'close' });
$('paste').onclick = () =>
  $<HTMLCanvasElement>('diff').toBlob(async (blob) => {
    if (blob) post({ type: 'paste', png: new Uint8Array(await blob.arrayBuffer()) });
  });
$('import').onclick = () => {
  setProgress(0);
  $('progressText').textContent = 'Loading fonts…';
  show('progress');
  post({ type: 'import', autoLayout: $<HTMLInputElement>('autoLayout').checked });
};
