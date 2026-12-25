/**
 * capture(): drive CDP to produce an Iris IR capture.
 * Works with any CDP transport: chrome.debugger in the extension, Playwright CDPSession in tests.
 */
import { IR_VERSION, type Capture, type FontUse, type Box, type ImageAsset, type IRImage, type IRNode, type Warning } from '@iris/ir/types';
import { backgroundUrls, buildTree, fontSpecOf, maskUrls } from './build';
import { firstFamily, lengthPct, plainColors, splitTop } from './css';
import { splitFilteredSrc } from './filters';
import { controlText, showAll, showAlone, type ControlText, fetchDataUrlInPage, toFigmaImage, fetchTextInPage, fontFaceSources, fontMetrics, imageSize, lineRects, prepPage, rerotate, restorePage, serializeSvg, unrotate, type FontFaceSrc, type PageInfo, type SvgResult, videoIsBlank } from './page-fns';
import { ROTATION_ATTR, Snap, STYLE_PROPS, UNDRAWN_ATTR, type Style } from './snapshot';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Send = (method: string, params?: Record<string, unknown>) => Promise<any>;

export const ROOT_ATTR = 'data-iris-root';

export type CaptureOptions = {
  mode: 'full' | 'selection';
  /** Browser zoom factor (chrome.tabs.getZoom). Capture refuses anything but 1. */
  zoom?: number;
  /** Fetch the text of an SVG file when the browser's resource cache has no copy; defaults to fetching inside the page. */
  fetchText?: (url: string) => Promise<string | null>;
  onProgress?: (step: string) => void;
  /** Fetch an image as a data URL when the browser's resource cache has no copy. */
  fetchImage?: (url: string) => Promise<string | null>;
};

export class CaptureError extends Error {}

async function evalPage<T>(send: Send, fn: (...a: any[]) => any, ...args: unknown[]): Promise<T> {
  const r = await send('Runtime.evaluate', {
    expression: `(${fn.toString()})(...${JSON.stringify(args)})`,
    awaitPromise: true,
    returnByValue: true,
    userGesture: false,
  });
  if (r.exceptionDetails) throw new CaptureError(`Page script failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value as T;
}

async function callOn<T>(send: Send, backendNodeId: number, fn: (...a: any[]) => any): Promise<T | null> {
  try {
    const { object } = await send('DOM.resolveNode', { backendNodeId });
    const r = await send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn.toString(), returnByValue: true });
    await send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => undefined);
    if (r.exceptionDetails) return null;
    return r.result.value as T;
  } catch {
    return null;
  }
}

function pngSize(b64: string): { width: number; height: number } {
  const bin = atob(b64.slice(0, 64));
  const u32 = (o: number) => ((bin.charCodeAt(o) << 24) | (bin.charCodeAt(o + 1) << 16) | (bin.charCodeAt(o + 2) << 8) | bin.charCodeAt(o + 3)) >>> 0;
  return { width: u32(16), height: u32(20) };
}

/** Run `fn` over the items, a few at a time. Results keep the order of the items. */
async function pool<T, R>(items: T[], fn: (item: T) => Promise<R>, size = 8): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

const isSvgUrl = (src: string) => /\.svg$/i.test(src.split(/[?#]/)[0]) || src.startsWith('data:image/svg+xml');

const MIME: [RegExp, string][] = [[/^iVBOR/, 'image/png'], [/^\/9j\//, 'image/jpeg'], [/^R0lGOD/, 'image/gif'], [/^UklGR/, 'image/webp']];

type Loaded = (url: string) => Promise<{ content: string; base64Encoded: boolean } | null>;

/** Reads files the page has already loaded, from any site, without requesting them again. */
async function loadedResources(send: Send): Promise<Loaded> {
  await send('Page.enable').catch(() => undefined);
  const frameId: string | undefined = await send('Page.getResourceTree').then((r) => r.frameTree.frame.id, () => undefined);
  return async (url) => {
    const r = frameId && (await send('Page.getResourceContent', { frameId, url: url.split('#')[0] }).catch(() => null));
    return r && r.content ? r : null;
  };
}

/** The bytes of every image in the tree, taken from the page's loaded resources where possible. */
async function collectImages(send: Send, loadedResource: Loaded, root: IRNode, stills: Map<IRImage, number>, opts: CaptureOptions, warnings: Warning[]): Promise<Record<string, ImageAsset>> {
  const wanted = new Map<string, string>(); // src -> selector
  walk(root, (n) => {
    if (n.type === 'image' && n.src && !stills.has(n)) wanted.set(n.src, n.source.selector);
  });
  const assets: Record<string, ImageAsset> = {};
  if (!wanted.size) return assets;
  const loaded = await pool([...wanted.keys()], async (key) => {
    const { url: src, filter } = splitFilteredSrc(key);
    let url: string | null = src.startsWith('data:') ? src : null;
    if (!url) {
      const r = await loadedResource(src);
      if (r?.base64Encoded) url = `data:${MIME.find(([re]) => re.test(r.content))?.[1] ?? (isSvgUrl(src) ? 'image/svg+xml' : 'application/octet-stream')};base64,${r.content}`;
    }
    url ??= (opts.fetchImage ? await opts.fetchImage(src).catch(() => null) : null) ?? (await evalPage<string | null>(send, fetchDataUrlInPage, src).catch(() => null));
    return url ? evalPage<ImageAsset | null>(send, toFigmaImage, url, filter).catch(() => null) : null;
  });
  [...wanted].forEach(([src, selector], i) => {
    const asset = loaded[i];
    if (asset) assets[src] = asset;
    else warnings.push({ code: 'image-unavailable', message: 'Image data could not be read; it imports as a placeholder', selector, severity: 'warning' });
  });
  return assets;
}

/** object-fit: cover with an object-position: keep the part of the image that shows. */
function cropToPosition(n: IRImage, position: string, asset: ImageAsset | undefined) {
  if (!asset || !(n.box.width > 0 && n.box.height > 0)) return;
  const k = Math.max(n.box.width / asset.width, n.box.height / asset.height);
  const [w, h] = [asset.width * k, asset.height * k];
  const [px, py = '50%'] = splitTop(position, ' ');
  const x = 0 - lengthPct(px, n.box.width - w) / w;
  const y = 0 - lengthPct(py, n.box.height - h) / h;
  const crop = { x, y, width: n.box.width / w, height: n.box.height / h };
  // A position in px can leave part of the box empty; Figma cannot show that with a crop.
  if (x >= -1e-6 && y >= -1e-6 && x + crop.width <= 1 + 1e-6 && y + crop.height <= 1 + 1e-6) n.crop = crop;
}

const MAX_STILLS = 60;
const STILLS_MS = 15_000;

/** Photograph each canvas, video, iframe and native control on its own, on a clear background. */
async function takeStills(send: Send, stills: Map<IRImage, number>, page: Box, assets: Record<string, ImageAsset>, warnings: Warning[]) {
  const visible = [...stills].filter(([{ box: b }]) => b.x < page.x + page.width && b.y < page.y + page.height && b.x + b.width > page.x && b.y + b.height > page.y);
  visible.sort(([a], [b]) => b.box.width * b.box.height - a.box.width * a.box.height);
  const until = Date.now() + STILLS_MS;
  const missed = (n: IRImage) => warnings.push({ code: 'still-failed', message: `<${n.source.tag}> could not be photographed; it imports as a placeholder`, selector: n.source.selector, severity: 'warning' });
  if (!visible.length) return;
  // Asked before showAlone changes what is visible.
  for (const [node, backendId] of visible) {
    if (node.source.tag === 'video' && (await callOn<boolean>(send, backendId, videoIsBlank))) {
      warnings.push({ code: 'video-blank', message: 'The video had not loaded, so its picture is empty. Play it, then capture again', selector: node.source.selector, severity: 'warning' });
    }
  }
  try {
    // The snapshot measured rotated elements upright.
    await evalPage(send, unrotate, ROTATION_ATTR, UNDRAWN_ATTR);
    await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    for (const [i, [node, backendId]] of visible.entries()) {
      const { x, y, width, height } = node.box;
      if (i >= MAX_STILLS || Date.now() > until || !(await callOn<boolean>(send, backendId, showAlone))) {
        missed(node);
        continue;
      }
      // Small controls are drawn again at twice their size, to stay sharp.
      const scale = Math.max(width, height) < 300 ? 2 : 1;
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x, y, width, height, scale } }).catch(() => null);
      await evalPage(send, showAll, false);
      const asset = shot && (await evalPage<ImageAsset | null>(send, toFigmaImage, `data:image/png;base64,${shot.data}`).catch(() => null));
      if (!asset) {
        missed(node);
        continue;
      }
      node.src = `iris-still:${node.id}`;
      node.objectFit = 'fill';
      assets[node.src] = asset;
    }
  } catch (e) {
    warnings.push({ code: 'still-failed', message: `Stills failed: ${(e as Error).message}`, selector: 'html', severity: 'warning' });
  } finally {
    await evalPage(send, showAll, true).catch(() => undefined);
    await send('Emulation.setDefaultBackgroundColorOverride', {}).catch(() => undefined);
    await evalPage(send, rerotate, ROTATION_ATTR, UNDRAWN_ATTR).catch(() => undefined);
  }
}

function walk(n: IRNode, f: (n: IRNode) => void) {
  f(n);
  if (n.type === 'frame') n.children.forEach((c) => walk(c, f));
}

export async function capture(send: Send, opts: CaptureOptions): Promise<Capture> {
  const t0 = Date.now();
  const progress = opts.onProgress || (() => undefined);
  const warnings: Warning[] = [];
  if (opts.zoom !== undefined && Math.abs(opts.zoom - 1) > 1e-6) {
    throw new CaptureError(`Browser zoom is ${Math.round(opts.zoom * 100)}%. Reset it to 100% (Cmd/Ctrl+0) and capture again.`);
  }

  await send('DOM.enable');
  await send('CSS.enable');
  progress('Preparing page');
  const info = await evalPage<PageInfo>(send, prepPage, opts.mode === 'full', ROOT_ATTR);
  try {
    // The page must not change between the snapshot and the pictures. A full-page screenshot enlarges the
    // viewport, which pages take for scrolling. Evaluated code still runs, but timers and event handlers do not.
    await send('Emulation.setScriptExecutionDisabled', { value: true });
    if (Math.abs(info.visualScale - 1) > 1e-6) {
      warnings.push({ code: 'pinch-zoom', message: `Pinch zoom is ${info.visualScale}; capture may be offset`, selector: 'html', severity: 'warning' });
    }

    progress('Reading layout');
    await evalPage(send, unrotate, ROTATION_ATTR, UNDRAWN_ATTR);
    const raw = await send('DOMSnapshot.captureSnapshot', {
      computedStyles: [...STYLE_PROPS],
      includePaintOrder: true,
      includeDOMRects: true,
      includeBlendedBackgroundColors: true,
    });
    await evalPage(send, rerotate, ROTATION_ATTR, UNDRAWN_ATTR);
    const snap = new Snap(raw);
    const iframes = raw.documents.length - 1 - snap.blanked.size;
    if (iframes > 0) {
      warnings.push({ code: 'iframe', message: `${iframes} iframe document(s) skipped`, selector: 'iframe', severity: 'warning' });
    }

    // Root node.
    let rootNi = -1;
    for (let i = 0; i < snap.count; i++) {
      if (snap.nodeType(i) !== 1) continue;
      if (opts.mode === 'full' ? snap.tag(i) === 'html' : ROOT_ATTR in snap.attrs(i)) {
        rootNi = i;
        break;
      }
    }
    if (rootNi < 0) throw new CaptureError(opts.mode === 'full' ? 'No <html> element found' : 'No element selected');

    const inRoot = (ni: number) => {
      for (let p = ni; p >= 0; p = snap.parent(p)) if (p === rootNi) return true;
      return false;
    };
    // Text inside form controls that the snapshot leaves out.
    const controls = new Map<number, ControlText>();
    const controlNodes = new Map<number, number>();
    for (let i = 0; i < snap.count; i++) {
      if (snap.nodeType(i) !== 1 || snap.layout(i) === undefined || !/^(input|textarea|select)$/.test(snap.tag(i)) || !inRoot(i)) continue;
      const c = await callOn<ControlText>(send, snap.backendId(i), controlText);
      if (c) controls.set(snap.backendId(i), c), controlNodes.set(snap.backendId(i), i);
    }

    // Font metrics for every distinct font used by text.
    progress('Measuring fonts');
    const specs = new Set<string>();
    const textLayouts: number[] = [];
    for (let li = 0; li < raw.documents[0].layout.nodeIndex.length; li++) {
      if (snap.layoutText(li) !== null) textLayouts.push(li);
    }
    for (const li of textLayouts) {
      const st = snap.hasStyle(li) ? snap.style(li) : null;
      if (st) specs.add(fontSpecOf(st));
      const ni = raw.documents[0].layout.nodeIndex[li];
      const pli = snap.layout(snap.parent(ni));
      if (pli !== undefined) specs.add(fontSpecOf(snap.style(pli)));
    }
    for (let i = 0; i < snap.count; i++) {
      if (snap.nodeType(i) === 1 && /^(input|textarea)$/.test(snap.tag(i))) {
        const li = snap.layout(i);
        if (li !== undefined) specs.add(fontSpecOf(snap.style(li)));
      }
    }
    for (const [id, c] of controls) {
      const st = snap.style(snap.layout(controlNodes.get(id)!)!);
      specs.add(fontSpecOf({ ...st, ...c.style } as Style));
    }
    const specList = [...specs];
    const m = await evalPage<[number, number][]>(send, fontMetrics, specList);
    const metrics = new Map(specList.map((s, i) => [s, m[i]] as [string, [number, number]]));

    // SVG markup.
    progress('Serializing SVG');
    const svgs = new Map<number, SvgResult | null>();
    const svgSources = new Map<number, string>();
    const backgrounds = new Set<string>();
    const masks = new Set<string>();
    const lines = new Map<number, Box[]>();
    const absolute = (src: string) => {
      try {
        return new URL(src, info.url).href;
      } catch {
        return src;
      }
    };
    const loadedResource = await loadedResources(send);
    const svgText = async (src: string): Promise<string | null> => {
      let text: string | null = null;
      if (src.startsWith('data:image/svg+xml')) {
        const [, meta, data] = /^data:([^,]*),(.*)$/s.exec(src) || [];
        try {
          text = meta?.includes('base64') ? new TextDecoder().decode(Uint8Array.from(atob(decodeURIComponent(data)), (c) => c.charCodeAt(0))) : decodeURIComponent(data || '');
        } catch {
          text = data || null; // a stray % is legal in a data URL
        }
      } else {
        const r = await loadedResource(src);
        text = r && (r.base64Encoded ? new TextDecoder().decode(Uint8Array.from(atob(r.content), (c) => c.charCodeAt(0))) : r.content);
        text ??= (opts.fetchText ? await opts.fetchText(src).catch(() => null) : null) ?? (await evalPage<string | null>(send, fetchTextInPage, src));
      }
      return text && /<svg[\s>]/i.test(text) ? plainColors(text) : null;
    };
    for (let i = 0; i < snap.count; i++) {
      if (snap.nodeType(i) !== 1 || snap.layout(i) === undefined || !inRoot(i)) continue;
      const tag = snap.tag(i);
      if (tag === 'svg') {
        // Only outermost <svg>.
        let nested = false;
        for (let p = snap.parent(i); p >= 0; p = snap.parent(p)) if (snap.nodeType(p) === 1 && snap.tag(p) === 'svg') nested = true;
        if (nested) continue;
        const r = await callOn<SvgResult>(send, snap.backendId(i), serializeSvg);
        svgs.set(snap.backendId(i), r && { ...r, markup: plainColors(r.markup) });
      } else if (tag === 'img') {
        const src = snap.rareString('currentSourceURL', i) || snap.attrs(i).src || '';
        if (isSvgUrl(src)) svgSources.set(snap.backendId(i), absolute(src));
      }
      const st = snap.style(snap.layout(i)!);
      const urls = backgroundUrls(st);
      for (const u of urls) backgrounds.add(absolute(u));
      for (const u of maskUrls(st)) masks.add(absolute(u));
      // An inline box can run over several lines, and its background with it.
      if (st.display === 'inline' && !snap.pseudo(i) && st['background-image'] !== 'none' && snap.bounds(snap.layout(i)!).height > 1.8 * parseFloat(st['font-size'])) {
        const rects = await callOn<Box[]>(send, snap.backendId(i), lineRects);
        if (rects && rects.length > 1) lines.set(snap.backendId(i), rects);
      }
    }
    const markup = new Map<string, string | null>();
    const svgUrls = [...new Set([...svgSources.values(), ...[...backgrounds].filter(isSvgUrl), ...masks])];
    (await pool(svgUrls, svgText)).forEach((text, i) => markup.set(svgUrls[i], text));
    const svgImages = new Map([...svgSources].map(([id, src]) => [id, markup.get(src) ?? null]));
    const backgroundList = [...backgrounds];
    const sizes = await pool(backgroundList, (src) => Promise.race([
      evalPage<[number, number] | null>(send, imageSize, src).catch(() => null),
      new Promise<null>((r) => setTimeout(() => r(null), 5000)),
    ]));
    const images = new Map(backgroundList.map((src, i) => [src, { size: sizes[i], svg: markup.get(src) ?? null }]));
    for (const src of masks) if (!images.has(src)) images.set(src, { size: null, svg: markup.get(src) ?? null });

    progress('Building tree');
    const built = buildTree({ snap, rootNi, mode: opts.mode, viewportWidth: info.clientWidth, baseUrl: info.url, metrics, svgs, svgImages, images, lines, controls });
    warnings.push(...built.warnings);

    // Platform fonts.
    progress('Resolving fonts');
    await send('DOM.getDocument', { depth: 0 });
    const faces = await evalPage<FontFaceSrc[]>(send, fontFaceSources).catch(() => [] as FontFaceSrc[]);
    const fonts: FontUse[] = [];
    const platformByKey = new Map<string, string>();
    const uses = [...built.fontUses.entries()];
    let nodeIds: number[] = [];
    try {
      const r = await send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: uses.map(([, u]) => u.backendId) });
      nodeIds = r.nodeIds;
    } catch {
      nodeIds = [];
    }
    for (let k = 0; k < uses.length; k++) {
      const [key, u] = uses[k];
      const cssFirst = firstFamily(u.cssFamily);
      const use: FontUse = { family: cssFirst, weight: u.weight, style: u.style, cssFamily: u.cssFamily, uses: u.uses };
      const nodeId = nodeIds[k];
      if (nodeId) {
        try {
          const r = await send('CSS.getPlatformFontsForNode', { nodeId });
          const pf: { familyName: string; postScriptName?: string; isCustomFont: boolean; glyphCount: number }[] = r.fonts || [];
          pf.sort((a, b) => b.glyphCount - a.glyphCount);
          if (pf[0]) {
            use.platformName = pf[0].familyName;
            if (pf[0].postScriptName) use.postScriptName = pf[0].postScriptName;
            use.isCustomFont = pf[0].isCustomFont;
            use.family = pf[0].familyName;
            platformByKey.set(key, pf[0].familyName);
          }
          const others = [...new Set(pf.slice(1).map((f) => f.familyName))].filter((f) => f !== pf[0].familyName);
          if (others.length) {
            warnings.push({
              code: 'font-fallback',
              message: `Text in "${cssFirst}" also renders with fallback font(s): ${others.join(', ')}`,
              selector: cssFirst,
              severity: 'info',
            });
          }
        } catch {
          /* leave as CSS family */
        }
      }
      if (use.isCustomFont !== false) {
        const face = faces.filter((f) => f.family.toLowerCase() === cssFirst.toLowerCase() && f.src);
        const best = face.find((f) => parseFloat(f.weight) === u.weight || f.weight.split(/\s+/).length === 2) || face[0];
        if (best) use.sourceUrl = best.src;
      }
      if (use.platformName && use.platformName.toLowerCase() !== cssFirst.toLowerCase() && !use.isCustomFont) {
        warnings.push({ code: 'font-substituted-by-browser', message: `"${cssFirst}" is not available; the browser rendered "${use.platformName}"`, selector: cssFirst, severity: 'info' });
      }
      fonts.push(use);
    }
    for (const { key, run } of built.runs) {
      const p = platformByKey.get(key);
      if (p) run.font.family = p;
    }
    // Merge font uses that resolved to the same platform face.
    const merged = new Map<string, FontUse>();
    for (const f of fonts) {
      const k = `${f.family}|${f.weight}|${f.style}`;
      const prev = merged.get(k);
      if (prev) prev.uses += f.uses;
      else merged.set(k, f);
    }

    progress('Reading images');
    const assets = await collectImages(send, loadedResource, built.root, built.stills, opts, warnings);
    for (const [node, position] of built.positions) cropToPosition(node, position, assets[node.src]);

    // Screenshot.
    progress('Taking screenshot');
    const root = built.root;
    const clip = { x: root.box.x, y: root.box.y, width: root.box.width, height: root.box.height, scale: 1 };
    let pngBase64 = '';
    let scale = info.dpr;
    try {
      if (clip.width <= 0 || clip.height <= 0) throw new Error('empty area');
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
      pngBase64 = shot.data;
      scale = pngSize(pngBase64).width / clip.width;
    } catch (e) {
      warnings.push({ code: 'screenshot-failed', message: `Reference screenshot failed: ${(e as Error).message}`, selector: root.source.selector, severity: 'error' });
    }

    progress('Taking stills');
    await takeStills(send, built.stills, root.box, assets, warnings);

    const stats = { nodes: 0, frames: 0, texts: 0, images: 0, svgs: 0, durationMs: 0 };
    walk(root, (n) => {
      stats.nodes++;
      if (n.type === 'frame') stats.frames++;
      else if (n.type === 'text') stats.texts++;
      else if (n.type === 'image') stats.images++;
      else stats.svgs++;
    });
    stats.durationMs = Date.now() - t0;

    return {
      version: IR_VERSION,
      url: info.url,
      title: info.title,
      capturedAt: new Date().toISOString(),
      mode: opts.mode,
      viewport: { width: info.innerWidth, height: info.innerHeight, dpr: info.dpr },
      root,
      fonts: [...merged.values()],
      assets,
      screenshot: { pngBase64, x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale },
      warnings,
      stats,
    };
  } finally {
    await evalPage(send, rerotate, ROTATION_ATTR, UNDRAWN_ATTR).catch(() => undefined);
    await send('Emulation.setScriptExecutionDisabled', { value: false }).catch(() => undefined);
    await evalPage(send, restorePage, ROOT_ATTR).catch(() => undefined);
  }
}
