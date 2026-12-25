/**
 * Functions that run inside the inspected page via Runtime.evaluate / callFunctionOn.
 * Each one must be self-contained: it is sent as source text (fn.toString()).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export type PageInfo = {
  url: string;
  title: string;
  innerWidth: number;
  innerHeight: number;
  clientWidth: number;
  dpr: number;
  scrollX: number;
  scrollY: number;
  visualScale: number;
};

/** Pause animations/transitions, load lazy images, wait for fonts, optionally scroll to top. */
export async function prepPage(scrollToTop: boolean, rootAttr: string): Promise<PageInfo> {
  const w = window as any;
  w.__irisScroll = [window.scrollX, window.scrollY];
  const running = (): any[] => ((document as any).getAnimations?.() ?? []).filter((a: any) => a.playState === 'running');
  const before = new Set(running());
  // A full-page screenshot has no scrollbar, so the page is measured without one too.
  const width = document.documentElement.clientWidth;
  const style = document.createElement('style');
  style.id = '__iris_capture_style';
  // Iris's own pill and panel are taken out before, but a resize can bring back the pill of an older, reloaded Iris.
  style.textContent = 'html{scrollbar-width:none!important}iris-resizer,iris-panel,iris-picker{display:none!important}';
  document.documentElement.appendChild(style);
  let moved = document.documentElement.clientWidth !== width || (scrollToTop && (window.scrollX !== 0 || window.scrollY !== 0));
  // A video that has no frame yet would be photographed as nothing.
  const videoScope = scrollToTop ? document : document.querySelector(`[${rootAttr}]`);
  const videos = Array.from(videoScope?.querySelectorAll('video') ?? []);
  if (videoScope instanceof HTMLVideoElement) videos.push(videoScope);
  const waiting = videos.filter((v) => v.readyState < 2 && !v.poster && !v.error && v.offsetWidth > 1 && v.offsetHeight > 1);
  w.__irisPreload = waiting.map((v) => [v, v.getAttribute('preload')]);
  if (waiting.length) {
    const until = Date.now() + 5000;
    const pause = () => new Promise((r) => setTimeout(r, 50));
    const hasSource = (v: HTMLVideoElement) => !!(v.currentSrc || v.srcObject || v.getAttribute('src') || v.querySelector('source[src]'));
    for (const v of waiting) {
      // Many pages set the source only once the video is scrolled to.
      if (!hasSource(v)) {
        const r = v.getBoundingClientRect();
        moved = true;
        window.scrollTo({ left: window.scrollX, top: r.top + window.scrollY - (window.innerHeight - r.height) / 2, behavior: 'instant' });
        for (const stop = Math.min(until, Date.now() + 500); !hasSource(v) && Date.now() < stop; ) await pause();
      }
      v.preload = 'auto';
    }
    while (Date.now() < until && waiting.some((v) => hasSource(v) && v.readyState < 2 && !v.error && v.networkState !== 3)) await pause();
    window.scrollTo({ left: w.__irisScroll[0], top: w.__irisScroll[1], behavior: 'instant' });
  }
  // Chrome paints the first frame of a video that never played only after a seek, even once it is loaded.
  await Promise.all(videos.filter((v) => v.readyState >= 2 && v.paused && !v.poster && !v.srcObject).map((v) => new Promise((r) => {
    v.addEventListener('seeked', r, { once: true });
    setTimeout(r, 1000);
    v.currentTime = v.currentTime;
  })));
  if (scrollToTop) window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
  if (moved) {
    // Let the page react to its new width or to being back (a header that fades, for example), or it is caught halfway.
    const start = Date.now();
    const fading = () => running().some((a) => !before.has(a) && a.timeline === document.timeline && a.effect?.getComputedTiming().endTime !== Infinity);
    do await new Promise((r) => setTimeout(r, 50));
    while (Date.now() - start < 200 || (fading() && Date.now() - start < 1500));
  }
  w.__irisPaused = running();
  w.__irisPaused.forEach((a: any) => a.pause());
  // No transitions: Chrome starts some only when the screenshot brings their section into view.
  // <noscript> shows once page scripts are paused.
  style.textContent += '*,*::before,*::after{caret-color:transparent!important;transition:none!important}noscript{display:none!important}';
  // Images still waiting to be scrolled to would be missing from the screenshot, and can move the layout.
  const scope = scrollToTop ? document : document.querySelector(`[${rootAttr}]`);
  const lazy = Array.from(scope?.querySelectorAll<HTMLImageElement>('img[loading=lazy]') ?? []);
  if (scope instanceof HTMLImageElement && scope.loading === 'lazy') lazy.push(scope);
  // A large image that has loaded can still be blank in a screenshot until it is decoded.
  const images = Array.from(scope?.querySelectorAll('img') ?? []);
  w.__irisDecoding = images.map((i) => [i, i.getAttribute('decoding')]);
  for (const i of images) i.decoding = 'sync';
  w.__irisLazy = lazy.filter((i) => !i.complete && i.getClientRects().length > 0);
  if (w.__irisLazy.length) {
    const loaded = w.__irisLazy.map((i: HTMLImageElement) => new Promise((r) => {
      i.addEventListener('load', r, { once: true });
      i.addEventListener('error', r, { once: true });
      i.loading = 'eager';
    }));
    await Promise.race([Promise.all(loaded), new Promise((r) => setTimeout(r, 5000))]);
  }
  try {
    await (document as any).fonts.ready;
  } catch {
    /* ignore */
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return {
    url: location.href,
    title: document.title,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    clientWidth: document.documentElement.clientWidth,
    dpr: window.devicePixelRatio,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    visualScale: window.visualViewport ? window.visualViewport.scale : 1,
  };
}

/**
 * Turn off pure rotations (keeping translation) so the snapshot measures everything inside them
 * upright. The rotation is recorded in an attribute for the builder. Also marks elements whose content
 * Chrome does not draw (closed <details>, content-visibility: hidden). Undone by rerotate.
 */
export function unrotate(attr: string, undrawnAttr: string): number {
  const w = window as any;
  const found: [HTMLElement, string, number[]][] = [];
  const undrawn: HTMLElement[] = [];
  const visit = (root: Document | ShadowRoot) => {
    root.querySelectorAll('*').forEach((el: any) => {
      if (el.shadowRoot) visit(el.shadowRoot);
      // Reading the transform of content that is not drawn would make Chrome lay it out.
      if (!el.style || !el.checkVisibility()) return;
      const cs = getComputedStyle(el);
      if (cs.contentVisibility === 'hidden' || (el.localName === 'details' && !el.open && getComputedStyle(el, '::details-content').contentVisibility !== 'visible')) {
        el.setAttribute(undrawnAttr, '');
        undrawn.push(el);
      }
      const m = /^matrix\((.*)\)$/.exec(cs.transform);
      // Transforms do nothing on non-replaced inline boxes.
      if (!m || (cs.display === 'inline' && !/^(img|svg|video|canvas|input|textarea|select|button|iframe)$/i.test(el.tagName))) return;
      const v = m[1].split(',').map(Number);
      const [a, b, c, d] = v;
      const rotation = Math.abs(a - d) < 1e-5 && Math.abs(b + c) < 1e-5 && Math.abs(a * a + b * b - 1) < 1e-4;
      if (rotation && (Math.abs(b) > 1e-6 || a < 0)) found.push([el, el.getAttribute('style'), v]);
    });
  };
  visit(document);
  w.__irisRotated = found;
  w.__irisUndrawn = undrawn;
  for (const [el, , v] of found) {
    el.setAttribute(attr, v.slice(0, 4).join(','));
    el.style.setProperty('transition', 'none', 'important');
    el.style.setProperty('transform', `matrix(1, 0, 0, 1, ${v[4]}, ${v[5]})`, 'important');
  }
  return found.length;
}

export function rerotate(attr: string, undrawnAttr: string): boolean {
  const w = window as any;
  for (const [el, style] of w.__irisRotated || []) {
    if (el.getAttribute('style') !== null && style === null) el.removeAttribute('style'); // reading it first makes Chrome drop it fully
    else if (style !== null) el.setAttribute('style', style);
    el.removeAttribute(attr);
  }
  w.__irisRotated = null;
  for (const el of w.__irisUndrawn || []) el.removeAttribute(undrawnAttr);
  w.__irisUndrawn = null;
  return true;
}

/** Fetch an image as a data URL (same-origin or CORS-enabled only). Page scripts are paused here, so no event handlers. */
export async function fetchDataUrlInPage(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    const blob = await r.blob();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return `data:${blob.type || 'application/octet-stream'};base64,${btoa(bin)}`;
  } catch {
    return null;
  }
}

/** Keep PNG/JPEG/GIF up to 4096px as they are; redraw anything else (WebP, AVIF, too large) as PNG. */
export async function toFigmaImage(dataUrl: string, filter = ''): Promise<{ data: string; width: number; height: number } | null> {
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    // SVG has no pixels of its own: draw it at twice its size.
    const k = Math.min(/^data:image\/svg/.test(dataUrl) ? 2 : 1, 4096 / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * k));
    const height = Math.max(1, Math.round(img.naturalHeight * k));
    if (k === 1 && !filter && /^data:image\/(png|jpeg|gif)[;,]/.test(dataUrl)) return { data: dataUrl.slice(dataUrl.indexOf(',') + 1), width, height };
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const g = c.getContext('2d')!;
    if (filter) g.filter = filter;
    g.drawImage(img, 0, 0, width, height);
    return { data: c.toDataURL('image/png').split(',')[1], width, height };
  } catch {
    return null;
  }
}

/** Natural size of an image; null when it does not load. */
export async function imageSize(url: string): Promise<[number, number] | null> {
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  } catch {
    return null;
  }
}

/** Page rectangles of an inline element (`this`), one per line. */
export function lineRects(this: Element): { x: number; y: number; width: number; height: number }[] {
  return Array.from(this.getClientRects(), (r) => ({ x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height }));
}

/** Undo prepPage and remove the picker's root marker. */
export function restorePage(rootAttr: string): boolean {
  const w = window as any;
  (w.__irisPaused || []).forEach((a: any) => {
    try {
      a.play();
    } catch {
      /* ignore */
    }
  });
  w.__irisPaused = null;
  for (const i of w.__irisLazy || []) i.loading = 'lazy';
  w.__irisLazy = null;
  for (const [i, value] of w.__irisDecoding || []) {
    if (value === null) i.removeAttribute('decoding');
    else i.setAttribute('decoding', value);
  }
  w.__irisDecoding = null;
  for (const [v, value] of w.__irisPreload || []) {
    if (value === null) v.removeAttribute('preload');
    else v.setAttribute('preload', value);
  }
  w.__irisPreload = null;
  document.getElementById('__iris_capture_style')?.remove();
  if (w.__irisScroll) window.scrollTo({ left: w.__irisScroll[0], top: w.__irisScroll[1], behavior: 'instant' });
  document.querySelectorAll('[' + rootAttr + ']').forEach((el) => el.removeAttribute(rootAttr));
  return true;
}

/** Ascent/descent for CSS font shorthands, via canvas. */
export function fontMetrics(specs: string[]): [number, number][] {
  const ctx = document.createElement('canvas').getContext('2d')!;
  return specs.map((s) => {
    ctx.font = s;
    const m = ctx.measureText('Hg');
    return [m.fontBoundingBoxAscent, m.fontBoundingBoxDescent];
  });
}

export type FontFaceSrc = { family: string; weight: string; style: string; src: string };

/** @font-face rules readable from same-origin stylesheets. */
export function fontFaceSources(): FontFaceSrc[] {
  const out: FontFaceSrc[] = [];
  const walk = (rules: CSSRuleList, base: string) => {
    for (const r of Array.from(rules)) {
      if (r instanceof CSSFontFaceRule) {
        const st = r.style;
        const src = st.getPropertyValue('src');
        const m = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(src);
        let url = '';
        if (m) {
          try {
            url = new URL(m[1], base).href;
          } catch {
            url = m[1];
          }
        }
        out.push({
          family: st.getPropertyValue('font-family').replace(/^["']|["']$/g, '').trim(),
          weight: st.getPropertyValue('font-weight') || '400',
          style: st.getPropertyValue('font-style') || 'normal',
          src: url,
        });
      } else if ((r as any).cssRules) {
        walk((r as any).cssRules, base);
      }
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules, sheet.href || document.baseURI);
    } catch {
      /* cross-origin sheet */
    }
  }
  return out;
}

export type ControlText = { text: string; placeholder: boolean; opacity: number; style: Record<string, string> };

/** Text a form control (`this`) shows that the snapshot does not hold: placeholder, chosen option, default label. */
export function controlText(this: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): ControlText | null {
  const el = this as any;
  const read = (cs: CSSStyleDeclaration) => {
    const style: Record<string, string> = { '-webkit-text-fill-color': cs.color };
    for (const p of ['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing', 'text-transform']) style[p] = cs.getPropertyValue(p);
    return style;
  };
  if (el.tagName === 'SELECT') {
    if (el.multiple || el.size > 1) return null;
    const text = el.selectedOptions[0]?.label?.replace(/\s+/g, ' ').trim();
    return text ? { text, placeholder: false, opacity: 1, style: read(getComputedStyle(el)) } : null;
  }
  if (/^(submit|reset)$/.test(el.type)) {
    return el.hasAttribute('value') ? null : { text: el.type === 'submit' ? 'Submit' : 'Reset', placeholder: false, opacity: 1, style: read(getComputedStyle(el)) };
  }
  if (!el.placeholder || !el.matches(':placeholder-shown')) return null;
  const cs = getComputedStyle(el, '::placeholder');
  if (cs.display === 'none' || cs.visibility !== 'visible' || !(parseFloat(cs.opacity) > 0)) return null;
  return { text: el.placeholder, placeholder: true, opacity: parseFloat(cs.opacity), style: read(cs) };
}

/** Hide all but `this`, for a picture of it alone on a clear background. */
export function showAlone(this: HTMLElement): boolean {
  const w = window as any;
  if (!document.getElementById('__iris_still_style')) {
    const style = document.createElement('style');
    style.id = '__iris_still_style';
    // Filters stay: an ancestor's filter shows in the picture.
    style.textContent = '*,*::before,*::after,*::backdrop{visibility:hidden!important;opacity:1!important;mix-blend-mode:normal!important;transition:none!important}html,body{background:transparent!important}';
    document.documentElement.appendChild(style);
  }
  w.__irisAlone = [this, this.getAttribute('style')];
  for (const [p, v] of [['visibility', 'visible'], ['opacity', '1'], ['mix-blend-mode', 'normal'], ['transition', 'none'], ['box-shadow', 'none']]) this.style.setProperty(p, v, 'important');
  return true;
}

/** True for a video that should show but has no frame or poster. */
export function videoIsBlank(this: HTMLElement): boolean {
  return this instanceof HTMLVideoElement && this.readyState < 2 && !this.poster && this.checkVisibility({ opacityProperty: true, visibilityProperty: true });
}

/** Undo showAlone; `done` also brings the rest of the page back. */
export function showAll(done: boolean): boolean {
  const w = window as any;
  if (w.__irisAlone) {
    const [el, style] = w.__irisAlone;
    if (el.getAttribute('style') !== null && style === null) el.removeAttribute('style'); // reading it first makes Chrome drop it fully
    else if (style !== null) el.setAttribute('style', style);
    w.__irisAlone = null;
  }
  if (done) document.getElementById('__iris_still_style')?.remove();
  return true;
}

export type SvgResult = { markup: string; title: string; hasText: boolean; unresolvedUse: number };

/**
 * Serialize an inline <svg> (`this`) with computed presentation values inlined,
 * <use> references resolved, and page CSS dropped.
 */
export function serializeSvg(this: SVGSVGElement): SvgResult {
  const PROPS = [
    'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap',
    'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit', 'opacity', 'clip-rule',
    'stop-color', 'stop-opacity', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor',
    'dominant-baseline', 'letter-spacing', 'visibility', 'mix-blend-mode',
  ];
  const NS = 'http://www.w3.org/2000/svg';
  const root = this;
  const clone = root.cloneNode(true) as SVGSVGElement;
  const origEls = [root, ...Array.from(root.querySelectorAll('*'))];
  const cloneEls = [clone, ...Array.from(clone.querySelectorAll('*'))];
  const inline = (orig: Element, cl: Element) => {
    const cs = getComputedStyle(orig);
    if (cs.display === 'none') {
      cl.setAttribute('data-iris-remove', '1');
      return;
    }
    for (const p of PROPS) {
      const v = cs.getPropertyValue(p);
      if (v && v !== 'normal' && !(p === 'mix-blend-mode' && v === 'normal')) cl.setAttribute(p, v);
    }
    cl.removeAttribute('class');
    cl.removeAttribute('style');
  };
  origEls.forEach((o, i) => {
    if (cloneEls[i] && o.namespaceURI === NS) inline(o, cloneEls[i]);
  });
  let unresolvedUse = 0;
  // Resolve <use> references against the page document.
  for (const use of Array.from(clone.querySelectorAll('use'))) {
    const idx = cloneEls.indexOf(use);
    const origUse = origEls[idx] as SVGUseElement;
    const href = use.getAttribute('href') || use.getAttribute('xlink:href') || '';
    const target = href.startsWith('#') ? document.getElementById(href.slice(1)) : null;
    if (!target) {
      unresolvedUse++;
      continue;
    }
    const cs = getComputedStyle(origUse);
    const color = cs.color;
    const g = document.createElementNS(NS, 'g');
    for (const a of Array.from(use.attributes)) {
      if (!['href', 'xlink:href', 'x', 'y', 'width', 'height'].includes(a.name)) g.setAttribute(a.name, a.value);
    }
    const x = parseFloat(use.getAttribute('x') || '0');
    const y = parseFloat(use.getAttribute('y') || '0');
    let content: Element;
    if (target.tagName.toLowerCase() === 'symbol') {
      const svg = document.createElementNS(NS, 'svg');
      const vb = target.getAttribute('viewBox');
      if (vb) svg.setAttribute('viewBox', vb);
      const par = target.getAttribute('preserveAspectRatio');
      if (par) svg.setAttribute('preserveAspectRatio', par);
      svg.setAttribute('x', String(x));
      svg.setAttribute('y', String(y));
      svg.setAttribute('width', use.getAttribute('width') || '100%');
      svg.setAttribute('height', use.getAttribute('height') || '100%');
      for (const ch of Array.from(target.childNodes)) svg.appendChild(ch.cloneNode(true));
      content = svg;
    } else {
      const c = target.cloneNode(true) as Element;
      c.removeAttribute('id');
      if (x || y) g.setAttribute('transform', `${g.getAttribute('transform') || ''} translate(${x} ${y})`.trim());
      content = c;
    }
    for (const el of [content, ...Array.from(content.querySelectorAll('*'))]) {
      for (const a of Array.from(el.attributes)) {
        if (/^currentcolor$/i.test(a.value.trim())) el.setAttribute(a.name, color);
      }
      el.removeAttribute('class');
      const st = el.getAttribute('style');
      if (st) el.setAttribute('style', st.replace(/currentcolor/gi, color));
    }
    g.appendChild(content);
    use.replaceWith(g);
  }
  clone.querySelectorAll('[data-iris-remove], style, script, foreignObject').forEach((e) => e.remove());
  const box = root.getBoundingClientRect();
  const own = getComputedStyle(root);
  const edges = (a: string, b: string) => [`padding-${a}`, `padding-${b}`, `border-${a}-width`, `border-${b}-width`].reduce((s, p) => s + (parseFloat(own.getPropertyValue(p)) || 0), 0);
  // The drawing fills the content box.
  const rect = { width: Math.max(0, box.width - edges('left', 'right')), height: Math.max(0, box.height - edges('top', 'bottom')) };
  clone.setAttribute('xmlns', NS);
  clone.setAttribute('width', String(rect.width));
  clone.setAttribute('height', String(rect.height));
  clone.removeAttribute('x');
  clone.removeAttribute('y');
  const title = root.querySelector(':scope > title')?.textContent || '';
  const hasText = !!root.querySelector('text');
  return { markup: new XMLSerializer().serializeToString(clone), title, hasText, unresolvedUse };
}

/** Fetch text from the page context (fallback when the extension cannot fetch). */
export async function fetchTextInPage(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    return await r.text();
  } catch {
    return null;
  }
}
