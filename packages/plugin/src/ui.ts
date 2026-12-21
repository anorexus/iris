/** Plugin UI (iframe): file input, validation, font report, progress, result. */
import type { Capture, Warning } from '@iris/ir/types';
import validate from '@iris/ir/standalone';
import { diffPixels } from './diff';
import type { FontEntry } from './fonts';
import type { CaptureForMain, MainToUi, UiToMain } from './messages';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const post = (m: UiToMain) => parent.postMessage({ pluginMessage: m }, '*');
const fmt = (n: number) => String(+n.toFixed(3));

let capture: Capture | null = null;
let fontEntries: FontEntry[] = [];

function show(section: 'pick' | 'review' | 'progress' | 'result') {
  for (const s of ['pick', 'review', 'progress', 'result']) $(s).hidden = s !== section;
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
  const version = (data as { version?: unknown })?.version;
  if (version !== 1) return pickError(`Unsupported capture version: ${String(version)}. This plugin reads version 1.`);
  if (!validate(data)) {
    const errs = (validate.errors || []).slice(0, 5).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
    return pickError(`This is not a valid Iris capture: ${errs}`);
  }
  capture = data as Capture;
  renderSummary(capture);
  show('review');
  $<HTMLButtonElement>('import').disabled = true;
  $('fontStatus').textContent = 'Checking fonts…';
  $('fonts').hidden = true;
  const forMain: CaptureForMain = { ...capture, screenshot: { ...capture.screenshot, pngBase64: '' } };
  post({ type: 'analyze', capture: forMain });
}

function renderSummary(c: Capture) {
  const box = $('summary');
  box.textContent = '';
  const add = (k: string, v: string, cls = '') => {
    box.append(el('span', k, 'k'), el('span', v, cls));
  };
  add('Page', c.title || '(untitled)');
  add('URL', c.url, 'url');
  add('Mode', c.mode === 'full' ? 'Full page' : 'Selected element');
  add('Size', `${fmt(c.root.box.width)} × ${fmt(c.root.box.height)} (viewport ${c.viewport.width}px @${c.viewport.dpr}x)`);
  add('Layers', `${c.stats.nodes} (${c.stats.frames} frames, ${c.stats.texts} text, ${c.stats.images} images, ${c.stats.svgs} svg)`);
  const w = c.warnings.length;
  add('Warnings', w ? `${w} from capture` : 'none');
}

function renderFonts(entries: FontEntry[]) {
  fontEntries = entries;
  const tbody = $('fonts').querySelector('tbody')!;
  tbody.textContent = '';
  for (const e of entries) {
    const tr = document.createElement('tr');
    const browser = el('td');
    browser.append(el('div', `${e.wanted.family} ${e.wanted.weight}${e.wanted.style !== 'normal' ? ' ' + e.wanted.style : ''}`));
    if (e.isCustomFont) browser.append(el('div', 'web font', 'muted'));
    const figmaCell = el('td');
    figmaCell.append(el('div', `${e.font.family} ${e.font.style}`));
    if (e.note) figmaCell.append(el('div', e.note, 'muted'));
    const st = el('td');
    st.append(el('span', e.status, `st st-${e.status}`));
    tr.append(browser, figmaCell, st);
    tbody.append(tr);
  }
  const n = (s: string) => entries.filter((e) => e.status === s).length;
  $('fontStatus').textContent = `${entries.length} font${entries.length === 1 ? '' : 's'}: ${n('exact')} exact, ${n('substitute')} substituted, ${n('missing')} missing.`;
  $('fonts').hidden = entries.length === 0;
  $<HTMLButtonElement>('import').disabled = false;
}

function renderResult(m: Extract<MainToUi, { type: 'done' }>) {
  const fontWarnings: Warning[] = fontEntries
    .filter((e) => e.status !== 'exact')
    .map((e) => ({ code: `font-${e.status}`, message: e.note, selector: e.wanted.family, severity: e.status === 'missing' ? 'warning' : 'info' }));
  const all = [...m.warnings, ...fontWarnings, ...(capture?.warnings || [])];
  const rank = { error: 0, warning: 1, info: 2 };
  all.sort((a, b) => rank[a.severity] - rank[b.severity]);
  $('resultText').textContent = `Imported ${m.created} layers in ${(m.durationMs / 1000).toFixed(1)} s${m.failed ? `, ${m.failed} failed` : ''}. ${all.length} warnings.`;
  const tbody = $('warns').querySelector('tbody')!;
  tbody.textContent = '';
  for (const w of all) {
    const tr = document.createElement('tr');
    const sel = el('td');
    sel.append(el('code', w.selector));
    tr.append(el('td', w.severity, `sev-${w.severity}`), el('td', w.message), sel);
    tbody.append(tr);
  }
  if (all.length === 0) tbody.append(el('tr', 'None.'));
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
    const score = diffPixels(a.data, b.data, out.data);
    g.putImageData(out, 0, 0);
    canvas.hidden = false;
    $('diffText').textContent = `${score.toFixed(1)}% of pixels match. Differences are red.`;
  } catch (e) {
    $('diffText').textContent = `Comparison failed: ${(e as Error).message}`;
  }
}

window.onmessage = (ev: MessageEvent) => {
  const m = ev.data?.pluginMessage as MainToUi | undefined;
  if (!m) return;
  if (m.type === 'font-report') renderFonts(m.entries);
  else if (m.type === 'progress') {
    $('barFill').style.width = `${(m.done / Math.max(1, m.total)) * 100}%`;
    $('progressText').textContent = `${m.done} / ${m.total} layers`;
  } else if (m.type === 'done') {
    $('diffText').textContent = 'Comparing…';
    $('diff').hidden = true;
    renderResult(m);
  } else if (m.type === 'render') compare(m.png);
  else if (m.type === 'render-failed') $('diffText').textContent = `Comparison failed: ${m.message}`;
  else if (m.type === 'error') pickError(`Import failed: ${m.message}`);
};

const input = $<HTMLInputElement>('file');
input.onchange = () => input.files?.[0] && load(input.files[0]);
const drop = $('drop');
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
$('back').onclick = () => {
  input.value = '';
  show('pick');
};
$('cancel').onclick = () => post({ type: 'close' });
$('close').onclick = () => post({ type: 'close' });
$('another').onclick = () => {
  input.value = '';
  show('pick');
};
$('import').onclick = () => {
  $('barFill').style.width = '0';
  $('progressText').textContent = 'Loading fonts…';
  show('progress');
  post({ type: 'import' });
};
