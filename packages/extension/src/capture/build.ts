/** Snapshot -> IR tree. Pure: all page access happens before (metrics, svg markup) via callbacks. */
import { elementName, imageName, svgName, textName } from '@iris/ir/naming';
import {
  type BorderStyle, type FontRef, type FontStyle, type IRFrame, type IRImage, type IRNode, type IRSvg,
  type IRText, type Paint, type RGBA, type Shadow, type Side, type Source, type TextDecoration,
  type TextLine, type TextRun, type Warning, type WarningSeverity,
} from '@iris/ir/types';
import { firstFamily, fontWeight, lengthPct, parseColor, parseGradient, parseShadows, parseTransform, px, splitTop } from './css';
import { ROTATION_ATTR, Snap, type Style, type TextBox } from './snapshot';

export const SKIP_TAGS = new Set([
  'head', 'script', 'style', 'meta', 'link', 'title', 'template', 'noscript', 'base', 'source', 'track', 'param',
]);
const PLACEHOLDER_TAGS = new Set(['canvas', 'video', 'audio', 'embed', 'object', 'iframe', 'frame']);
const FORM_TEXT_TAGS = new Set(['input', 'textarea', 'select']);
const NON_MERGEABLE_TAGS = new Set(['img', 'svg', 'picture', 'button', 'input', 'textarea', 'select', ...PLACEHOLDER_TAGS]);

export type FontKey = string; // `${cssFamily}|${weight}|${style}`
export const fontKeyOf = (st: Style): FontKey => `${st['font-family']}|${fontWeight(st['font-weight'])}|${fontStyleOf(st)}`;
export const fontSpecOf = (st: Style): string =>
  `${fontStyleOf(st)} ${fontWeight(st['font-weight'])} ${st['font-size']} ${st['font-family']}`;

function fontStyleOf(st: Style): FontStyle {
  const s = st['font-style'] || 'normal';
  return s.startsWith('oblique') ? 'oblique' : s === 'italic' ? 'italic' : 'normal';
}

export type BuildInput = {
  snap: Snap;
  rootNi: number;
  mode: 'full' | 'selection';
  viewportWidth: number;
  baseUrl: string;
  /** font spec -> [ascent, descent] */
  metrics: Map<string, [number, number]>;
  /** backendNodeId -> serialized svg */
  svgs: Map<number, { markup: string; title: string; hasText: boolean; unresolvedUse: number } | null>;
  /** backendNodeId of <img> -> fetched svg markup */
  svgImages: Map<number, string | null>;
};

export type BuildOutput = {
  root: IRNode;
  warnings: Warning[];
  /** fontKey -> representative backendNodeId and number of runs */
  fontUses: Map<FontKey, { backendId: number; cssFamily: string; weight: number; style: FontStyle; uses: number }>;
  /** Every run, so platform family names can be patched in afterwards. */
  runs: { key: FontKey; run: TextRun }[];
};

type Ctx = { decoration: TextDecoration; href?: string };

type Piece = { li: number; ownerNi: number; style: Style; href?: string; decoration: TextDecoration } | { br: true };

export function buildTree(input: BuildInput): BuildOutput {
  const { snap } = input;
  const warnings: Warning[] = [];
  const warnSeen = new Set<string>();
  const fontUses: BuildOutput['fontUses'] = new Map();
  const allRuns: BuildOutput['runs'] = [];
  const selectorCache = new Map<number, string>();
  let idCounter = 0;

  /** Chrome's paint order of each layer's own paint. */
  const rawOrder = new WeakMap<IRNode, number>();

  /**
   * Paint order of a node. Chrome numbers a negative z-index layer after its stacking context, whose
   * number the context's own content shares; the layer paints below that content, so it goes just under.
   */
  function orderOf(ni: number): number {
    const raw = (i: number) => snap.paintOrder(snap.layout(i));
    const up = (i: number) => {
      let p = snap.parent(i);
      while (p >= 0 && snap.layout(p) === undefined) p = snap.parent(p);
      return p;
    };
    let order = raw(ni);
    for (let i = ni; i >= 0; i = up(i)) {
      const li = snap.layout(i);
      if (li === undefined || snap.nodeType(i) !== 1 || !(parseFloat(snap.style(li)['z-index']) < 0)) continue;
      let context = up(i);
      if (context < 0 || raw(context) === raw(i)) continue; // z-index has no effect here
      while (context >= 0 && raw(context) >= raw(i)) context = up(context);
      if (context >= 0) order = raw(context) - 0.5 + order * 1e-7;
    }
    return order;
  }

  const nextId = () => `n${++idCounter}`;

  function selector(ni: number): string {
    const cached = selectorCache.get(ni);
    if (cached) return cached;
    let s: string;
    const t = snap.nodeType(ni);
    if (t !== 1) {
      const p = snap.parent(ni);
      s = p >= 0 ? selector(p) : '';
    } else {
      const tag = snap.tag(ni);
      const pseudo = snap.pseudo(ni);
      const p = snap.parent(ni);
      if (pseudo) s = `${p >= 0 ? selector(p) : ''}::${pseudo}`;
      else {
        const a = snap.attrs(ni);
        if (a.id && /^[A-Za-z][\w-]*$/.test(a.id)) s = `${tag}#${a.id}`;
        else if (tag === 'html' || p < 0) s = tag;
        else {
          let parent = p;
          while (parent >= 0 && snap.nodeType(parent) !== 1) parent = snap.parent(parent);
          const siblings = (parent >= 0 ? elementChildren(parent) : []).filter((c) => snap.tag(c) === tag && !snap.pseudo(c));
          const idx = siblings.indexOf(ni) + 1;
          s = `${parent >= 0 ? selector(parent) + ' > ' : ''}${tag}${siblings.length > 1 ? `:nth-of-type(${idx})` : ''}`;
        }
      }
    }
    selectorCache.set(ni, s);
    return s;
  }

  /** Element children, looking through shadow roots / document fragments. */
  function elementChildren(ni: number): number[] {
    const out: number[] = [];
    for (const c of snap.children[ni]) {
      const t = snap.nodeType(c);
      if (t === 11) out.push(...elementChildren(c));
      else if (t === 1) out.push(c);
    }
    return out;
  }

  /** All children (elements, text, pseudo), flattened through shadow roots. */
  function kids(ni: number): number[] {
    const before: number[] = [];
    const out: number[] = [];
    const after: number[] = [];
    for (const c of snap.children[ni]) {
      if (snap.nodeType(c) === 11) out.push(...kids(c));
      else {
        const p = snap.pseudo(c);
        if (p === 'marker' || p === 'before') before.push(c);
        else if (p === 'after') after.push(c);
        else if (p) continue; // ::first-letter etc. duplicate content already in the text node
        else out.push(c);
      }
    }
    before.sort((a, b) => (snap.pseudo(a) === 'marker' ? -1 : 0) - (snap.pseudo(b) === 'marker' ? -1 : 0));
    return [...before, ...out, ...after];
  }

  function warn(code: string, message: string, ni: number, severity: WarningSeverity = 'warning') {
    const sel = selector(ni);
    const k = `${code}|${sel}`;
    if (warnSeen.has(k)) return;
    warnSeen.add(k);
    warnings.push({ code, message, selector: sel, severity });
  }

  function source(ni: number): Source {
    const a = snap.attrs(ni);
    const pseudo = snap.pseudo(ni);
    const s: Source = {
      tag: pseudo ? `::${pseudo}` : snap.tag(ni),
      classes: (a.class || '').split(/\s+/).filter(Boolean),
      selector: selector(ni),
    };
    if (a.id) s.id = a.id;
    if (a.role) s.role = a.role;
    return s;
  }

  function nameInput(ni: number) {
    const a = snap.attrs(ni);
    return { tag: snap.pseudo(ni) ? `::${snap.pseudo(ni)}` : snap.tag(ni), attrs: a, classes: (a.class || '').split(/\s+/).filter(Boolean) };
  }

  const color = (v: string, ni: number, what: string): RGBA | null => {
    if (!v) return null;
    const c = parseColor(v);
    if (!c) warn('unsupported-color', `Cannot convert ${what} colour "${v}" exactly; dropped`, ni);
    return c;
  };

  // ---------------------------------------------------------------- frames

  function radiusOf(st: Style, w: number, h: number, ni: number): [number, number, number, number] {
    const corners = ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'] as const;
    const r = corners.map((c) => {
      const toks = splitTop(st[c] || '0px', ' ');
      const rx = lengthPct(toks[0] || '0', w) || 0;
      const ry = toks[1] !== undefined ? lengthPct(toks[1], h) || 0 : lengthPct(toks[0] || '0', h) || 0;
      if (Math.abs(rx - ry) > 0.01 && rx > 0 && ry > 0) {
        warn('elliptical-radius', 'Elliptical corner radius approximated with a circular radius', ni, 'info');
      }
      return Math.min(rx, ry);
    }) as [number, number, number, number];
    // CSS overlap scaling (css-backgrounds-3 §5.5)
    const f = Math.min(
      1,
      r[0] + r[1] > 0 ? w / (r[0] + r[1]) : 1,
      r[3] + r[2] > 0 ? w / (r[3] + r[2]) : 1,
      r[0] + r[3] > 0 ? h / (r[0] + r[3]) : 1,
      r[1] + r[2] > 0 ? h / (r[1] + r[2]) : 1,
    );
    return f < 1 ? (r.map((v) => v * f) as typeof r) : r;
  }

  function sideOf(st: Style, side: 'top' | 'right' | 'bottom' | 'left', ni: number): Side {
    const style = (st[`border-${side}-style`] || 'none') as BorderStyle;
    let width = px(st[`border-${side}-width`]) || 0;
    if (style === 'none' || style === 'hidden') width = 0;
    const c = (width > 0 && color(st[`border-${side}-color`], ni, 'border')) || { r: 0, g: 0, b: 0, a: 0 };
    if (width > 0 && style !== 'solid') {
      warn(`border-${style}`, `"${style}" borders have no exact Figma equivalent`, ni);
    }
    return { width, style, color: c };
  }

  function backgroundOf(st: Style, w: number, h: number, ni: number, li: number): { fills: Paint[]; images: IRImage[] } {
    const fills: Paint[] = [];
    const images: IRImage[] = [];
    const clip = st['background-clip'] || st['-webkit-background-clip'];
    if (/text/.test(clip || '') || /text/.test(st['-webkit-background-clip'] || '')) {
      warn('background-clip-text', 'background-clip: text is not supported; background dropped', ni);
      return { fills, images };
    }
    const bg = color(st['background-color'], ni, 'background');
    if (bg && bg.a > 0) fills.push({ type: 'solid', color: bg });
    const img = st['background-image'];
    if (img && img !== 'none') {
      const layers = splitTop(img, ',').reverse(); // CSS lists top layer first
      for (const layer of layers) {
        if (/gradient\(/.test(layer)) {
          const p = parseGradient(layer, w, h, (m) => warn('gradient', m, ni));
          if (p) fills.push(p);
          const size = st['background-size'];
          if (p && size && size !== 'auto' && size !== 'auto auto') {
            warn('background-size', `background-size "${size}" on a gradient is approximated as the full box`, ni, 'info');
          }
        } else {
          const m = /^url\(\s*["']?(.*?)["']?\s*\)$/.exec(layer);
          if (!m) {
            warn('background-image', `Unsupported background layer "${layer.slice(0, 60)}"`, ni);
            continue;
          }
          const box = snap.bounds(li);
          images.push({
            id: nextId(),
            type: 'image',
            name: imageName({ ...nameInput(ni), src: m[1] }),
            source: source(ni),
            box,
            opacity: 1,
            paintOrder: 0,
            src: absUrl(m[1]),
            radius: radiusOf(st, box.width, box.height, ni),
            objectFit: st['background-size'] || 'auto',
          });
        }
      }
    }
    return { fills, images };
  }

  function absUrl(u: string): string {
    try {
      return new URL(u, input.baseUrl).href;
    } catch {
      return u;
    }
  }

  /** Common checks for properties without a Figma equivalent. */
  function unsupported(st: Style, ni: number) {
    if (st.filter && st.filter !== 'none') warn('filter', `filter "${st.filter}" is not supported`, ni);
    if (st['clip-path'] && st['clip-path'] !== 'none') warn('clip-path', `clip-path "${st['clip-path']}" is not supported`, ni);
    const mask = st['mask-image'] !== 'none' && st['mask-image'] ? st['mask-image'] : st['-webkit-mask-image'];
    if (mask && mask !== 'none') warn('mask', 'CSS masks are not supported', ni);
    if (st['border-image-source'] && st['border-image-source'] !== 'none') warn('border-image', 'border-image is not supported', ni);
    if (st['writing-mode'] && !/^horizontal/.test(st['writing-mode'])) warn('writing-mode', `writing-mode "${st['writing-mode']}" is not supported`, ni);
  }

  type Geo = Pick<IRFrame, 'box' | 'transform' | 'transformOrigin'>;

  function geometry(st: Style, li: number, ni: number, hasChildren: boolean): Geo {
    const b = snap.bounds(li);
    const rot = snap.attrs(ni)[ROTATION_ATTR];
    if (rot && !snap.pseudo(ni)) {
      // Measured upright (see unrotate): the bounds are the untransformed box.
      const [ox, oy] = splitTop(st['transform-origin'] || '50% 50%', ' ');
      return { box: b, transform: [...rot.split(',').map(Number), 0, 0], transformOrigin: { x: lengthPct(ox || '50%', b.width), y: lengthPct(oy || '50%', b.height) } };
    }
    const t = parseTransform(st.transform);
    if (!t) return { box: b };
    const [a, bb, c, d, e, f] = t.m;
    if (t.is3d) warn('transform-3d', '3D transform projected to 2D', ni);
    const isTranslate = Math.abs(a - 1) < 1e-9 && Math.abs(bb) < 1e-9 && Math.abs(c) < 1e-9 && Math.abs(d - 1) < 1e-9;
    if (isTranslate) return { box: b }; // snapshot bounds already include the translation
    const det = a * d - bb * c;
    const sx = Math.hypot(a, bb);
    const skew = Math.abs(a * c + bb * d) > 1e-6 * sx * Math.hypot(c, d);
    if (skew) warn('transform-skew', 'Skew transforms are not supported; captured as the bounding box', ni);
    if (skew || Math.abs(det) < 1e-9) return { box: b };
    // Untransformed size: invert the AABB of a rotated/scaled rect is ambiguous, so use the layout size.
    const off = snap.doc.layout.offsetRects?.[li];
    const w = off && off.length === 4 ? off[2] : b.width;
    const h = off && off.length === 4 ? off[3] : b.height;
    const originToks = splitTop(st['transform-origin'] || '50% 50%', ' ');
    const ox = lengthPct(originToks[0] || '50%', w);
    const oy = lengthPct(originToks[1] || '50%', h);
    // AABB centre == transformed rect centre. Solve for the untransformed top-left.
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    const dx = w / 2 - ox;
    const dy = h / 2 - oy;
    // centre' = origin + A*(centre - origin) + t, origin = centre - (dx,dy)
    const ux = cx - (a * dx + c * dy) - e + dx;
    const uy = cy - (bb * dx + d * dy) - f + dy;
    if (hasChildren) warn('transform-children', 'Children of a rotated/scaled element are captured in transformed page space', ni, 'info');
    return { box: { x: ux - w / 2, y: uy - h / 2, width: w, height: h }, transform: [a, bb, c, d, e, f], transformOrigin: { x: ox, y: oy } };
  }

  function emptySide(): Side {
    return { width: 0, style: 'none', color: { r: 0, g: 0, b: 0, a: 0 } };
  }

  function makeFrame(ni: number, li: number, st: Style, children: IRNode[]): IRFrame {
    const visible = st.visibility === 'visible' || !st.visibility;
    const geo = geometry(st, li, ni, children.length > 0);
    const { width: w, height: h } = geo.box;
    unsupported(st, ni);
    const bg = visible ? backgroundOf(st, w, h, ni, li) : { fills: [], images: [] };
    const shadows = visible
      ? parseShadows(st['box-shadow'], (m) => warn('shadow', m, ni))
      : [];
    let backdropBlur: number | undefined;
    const bf = st['backdrop-filter'];
    if (visible && bf && bf !== 'none') {
      const m = /^blur\(([\d.]+)px\)$/.exec(bf.trim());
      if (m) backdropBlur = parseFloat(m[1]);
      else warn('backdrop-filter', `backdrop-filter "${bf}" is only supported as a single blur()`, ni);
    }
    const ov = (v: string) => v && v !== 'visible';
    const display = st.display || 'block';
    const isFlex = /flex/.test(display);
    const gapNum = (v: string) => (v === 'normal' || !v ? 0 : px(v) || 0);
    const frame: IRFrame = {
      id: nextId(),
      type: 'frame',
      name: elementName(nameInput(ni)),
      source: source(ni),
      ...geo,
      opacity: parseFloat(st.opacity || '1'),
      paintOrder: 0,
      fills: bg.fills,
      borders: visible
        ? { top: sideOf(st, 'top', ni), right: sideOf(st, 'right', ni), bottom: sideOf(st, 'bottom', ni), left: sideOf(st, 'left', ni) }
        : { top: emptySide(), right: emptySide(), bottom: emptySide(), left: emptySide() },
      radius: radiusOf(st, w, h, ni),
      shadows,
      clip: !!(ov(st['overflow-x']) || ov(st['overflow-y'])),
      layoutHints: {
        display,
        padding: [px(st['padding-top']) || 0, px(st['padding-right']) || 0, px(st['padding-bottom']) || 0, px(st['padding-left']) || 0],
        position: st.position || 'static',
        ...(parseFloat(st['flex-grow']) > 0 ? { flexGrow: parseFloat(st['flex-grow']) } : {}),
        ...(/^[\d.]+px$/.test(st['max-width']) ? { maxWidth: parseFloat(st['max-width']) } : {}),
        ...(isFlex || /grid/.test(display)
          ? { gap: [gapNum(st['row-gap']), gapNum(st['column-gap'])] as [number, number] }
          : {}),
        ...(/grid/.test(display) ? tracks(st) : {}),
        ...(isFlex
          ? { flexDirection: st['flex-direction'], flexWrap: st['flex-wrap'], justifyContent: st['justify-content'], alignItems: st['align-items'] }
          : {}),
      },
      children: [...bg.images, ...children],
    };
    if (backdropBlur !== undefined) frame.backdropBlur = backdropBlur;
    const blend = st['mix-blend-mode'];
    if (blend && blend !== 'normal') frame.blendMode = blend;
    if (Number.isNaN(frame.opacity)) frame.opacity = 1;
    return frame;
  }

  /** Computed grid templates list the used size of every track, in px. */
  function tracks(st: Style): Pick<IRFrame['layoutHints'], 'gridColumns' | 'gridRows'> {
    const sizes = (v: string) => (v || '').replace(/\[[^\]]*\]/g, ' ').trim().split(/\s+/);
    const [columns, rows] = [sizes(st['grid-template-columns']), sizes(st['grid-template-rows'])];
    if (![...columns, ...rows].every((t) => /^[\d.]+px$/.test(t))) return {}; // none, subgrid, masonry
    return { gridColumns: columns.map(parseFloat), gridRows: rows.map(parseFloat) };
  }

  function framePaints(f: IRFrame): boolean {
    const b = f.borders;
    return (
      f.fills.length > 0 || f.shadows.length > 0 || !!f.transform || f.backdropBlur !== undefined ||
      [b.top, b.right, b.bottom, b.left].some((s) => s.width > 0 && s.color.a > 0)
    );
  }

  // ---------------------------------------------------------------- text

  function ownPaint(st: Style): boolean {
    if (parseColor(st['background-color'])?.a) return true;
    if (st['background-image'] && st['background-image'] !== 'none') return true;
    for (const s of ['top', 'right', 'bottom', 'left'] as const) {
      const style = st[`border-${s}-style`];
      if ((px(st[`border-${s}-width`]) || 0) > 0 && style !== 'none' && style !== 'hidden') return true;
      if ((px(st[`padding-${s}`]) || 0) > 0) return true;
    }
    if (st['box-shadow'] && st['box-shadow'] !== 'none') return true;
    if (st.opacity && parseFloat(st.opacity) !== 1) return true;
    if (st['mix-blend-mode'] && st['mix-blend-mode'] !== 'normal') return true;
    if (st.filter && st.filter !== 'none') return true;
    if (st.transform && st.transform !== 'none') return true;
    return false;
  }

  /** Can this node's content be folded into the surrounding text flow? */
  function mergeable(ni: number): boolean {
    const t = snap.nodeType(ni);
    if (t === 3) return true;
    if (t !== 1) return true; // comments etc. contribute nothing
    const tag = snap.tag(ni);
    if (SKIP_TAGS.has(tag)) return true;
    const pseudo = snap.pseudo(ni);
    if (pseudo === 'marker') return false;
    if (NON_MERGEABLE_TAGS.has(tag)) return false;
    const li = snap.layout(ni);
    if (li === undefined) return !snap.hasRenderedDescendant(ni) || kids(ni).every(mergeable); // display:none / contents
    const st = snap.style(li);
    if (tag === 'br') return true;
    if (st.display !== 'inline') return false;
    if (ownPaint(st)) return false;
    return kids(ni).every(mergeable);
  }

  function decorationOf(st: Style, inherited: TextDecoration): TextDecoration {
    const d = st['text-decoration-line'] || 'none';
    if (/underline/.test(d)) return 'UNDERLINE';
    if (/line-through/.test(d)) return 'STRIKETHROUGH';
    return inherited;
  }

  /** Collect text pieces of a mergeable subtree in document order. */
  function collect(ni: number, ctx: Ctx, out: Piece[]) {
    const t = snap.nodeType(ni);
    if (t === 3) {
      for (const li of snap.layoutsOf.get(ni) || []) {
        if (snap.layoutText(li) === null) continue;
        const p = snap.parent(ni);
        const st = snap.hasStyle(li) ? snap.style(li) : styleOfNode(p);
        if (!st) continue;
        out.push({ li, ownerNi: p, style: st, href: ctx.href, decoration: ctx.decoration });
      }
      return;
    }
    if (t !== 1) return;
    const tag = snap.tag(ni);
    if (SKIP_TAGS.has(tag)) return;
    if (tag === 'br') {
      out.push({ br: true });
      return;
    }
    const lis = snap.layoutsOf.get(ni) || [];
    const st = lis.length ? snap.style(lis[0]) : null;
    const next: Ctx = {
      decoration: st ? decorationOf(st, ctx.decoration) : ctx.decoration,
      href: tag === 'a' && snap.attrs(ni).href ? absUrl(snap.attrs(ni).href) : ctx.href,
    };
    if (snap.pseudo(ni)) {
      // Pseudo-element text lives in its own layout objects.
      for (const li of lis) {
        if (snap.layoutText(li) === null) continue;
        const s = snap.hasStyle(li) ? snap.style(li) : st;
        if (s) out.push({ li, ownerNi: ni, style: s, href: next.href, decoration: next.decoration });
      }
      return;
    }
    for (const c of kids(ni)) collect(c, next, out);
  }

  function styleOfNode(ni: number): Style | null {
    const li = snap.layout(ni);
    return li === undefined ? null : snap.style(li);
  }

  function metricsFor(st: Style): [number, number] {
    const m = input.metrics.get(fontSpecOf(st));
    if (m && Number.isFinite(m[0])) return m;
    const size = px(st['font-size']) || 16;
    return [size * 0.8, size * 0.2];
  }

  function runFor(st: Style, piece: Extract<Piece, { li: number }>, ni: number): Omit<TextRun, 'start' | 'end'> & { key: FontKey } {
    const fontSize = px(st['font-size']) || 16;
    const [asc, desc] = metricsFor(st);
    const lh = st['line-height'];
    const lineHeight = !lh || lh === 'normal' ? asc + desc : px(lh) || fontSize * parseFloat(lh) || asc + desc;
    let c = parseColor(st['-webkit-text-fill-color']);
    const base = parseColor(st.color);
    if (!c || (base && st['-webkit-text-fill-color'] === st.color)) c = base;
    if (!c) {
      warn('unsupported-color', `Cannot convert text colour "${st.color}" exactly`, ni);
      c = { r: 0, g: 0, b: 0, a: 1 };
    }
    const ls = st['letter-spacing'];
    const font: FontRef = { family: firstFamily(st['font-family']), weight: fontWeight(st['font-weight']), style: fontStyleOf(st) };
    const key = fontKeyOf(st);
    const r: Omit<TextRun, 'start' | 'end'> & { key: FontKey } = {
      key,
      font,
      fontSize,
      lineHeight,
      letterSpacing: !ls || ls === 'normal' ? 0 : px(ls) || 0,
      color: c,
      decoration: piece.decoration,
    };
    if (piece.href) r.href = piece.href;
    return r;
  }

  function sameRun(a: Omit<TextRun, 'start' | 'end'> & { key: string }, b: typeof a): boolean {
    return (
      a.key === b.key && a.fontSize === b.fontSize && a.lineHeight === b.lineHeight && a.letterSpacing === b.letterSpacing &&
      a.decoration === b.decoration && a.href === b.href &&
      a.color.r === b.color.r && a.color.g === b.color.g && a.color.b === b.color.b && a.color.a === b.color.a
    );
  }

  function alignOf(st: Style | null): IRText['align'] {
    if (!st) return 'LEFT';
    const a = st['text-align'] || 'start';
    const rtl = st.direction === 'rtl';
    if (/center/.test(a)) return 'CENTER';
    if (a === 'justify') return 'JUSTIFIED';
    if (/right/.test(a) || (a === 'end' && !rtl) || (a === 'start' && rtl)) return 'RIGHT';
    return 'LEFT';
  }

  function makeText(pieces: Piece[], containerNi: number, alignStyle: Style | null): IRText | null {
    let chars = '';
    const lines: TextLine[] = [];
    type RunAcc = Omit<TextRun, 'start' | 'end'> & { key: string; start: number; end: number };
    const runs: RunAcc[] = [];
    let line: (TextLine & { right: number; votes: Map<number, number> }) | null = null;
    let shiftWarned = false;
    let pendingBr = 0;
    let prevTail = ''; // raw text after the last emitted box of the previous piece
    let firstOwner = -1;
    const textShadows: Shadow[] = [];
    let shadowSet = false;

    const closeLine = () => {
      if (line) {
        line.end = chars.length;
        // Line baseline = the baseline shared by most characters (ignores vertical-align offsets).
        let best = line.baseline;
        let bestN = -1;
        for (const [bl, n] of line.votes) if (n > bestN) (best = bl), (bestN = n);
        if (line.votes.size > 1 && !shiftWarned) {
          const all = [...line.votes.keys()];
          if (Math.max(...all) - Math.min(...all) > 0.5) {
            shiftWarned = true;
            warn('baseline-shift', 'Text with vertical-align offsets (sub/sup/middle) on one line; Figma has no baseline shift', containerNi, 'info');
          }
        }
        const { right: _r, votes: _v, ...l } = line;
        lines.push({ ...l, baseline: best });
      }
      line = null;
    };

    for (const piece of pieces) {
      if ('br' in piece) {
        pendingBr++;
        prevTail = '';
        continue;
      }
      const st = piece.style;
      if (st.visibility && st.visibility !== 'visible') continue;
      const raw = snap.layoutText(piece.li) ?? '';
      const boxes: TextBox[] = snap.boxesOf.get(piece.li) || [];
      if (boxes.length === 0) {
        prevTail += raw;
        continue;
      }
      const ws = st['white-space'] || 'normal';
      const keepSpaces = /^(pre|pre-wrap|break-spaces)$/.test(ws);
      const keepNewlines = keepSpaces || ws === 'pre-line';
      const run = runFor(st, piece, piece.ownerNi);
      if (firstOwner < 0) firstOwner = piece.ownerNi;
      if (!shadowSet) {
        textShadows.push(...parseShadows(st['text-shadow'], (m) => warn('text-shadow', m, piece.ownerNi)));
        shadowSet = true;
      }
      const [asc, desc] = metricsFor(st);
      const rtl = st.direction === 'rtl';
      let prevEnd = 0;
      boxes.forEach((b, bi) => {
        let seg = raw.slice(b.start, b.start + b.length);
        const gap = (bi === 0 ? prevTail : '') + raw.slice(bi === 0 ? 0 : prevEnd, b.start);
        prevEnd = b.start + b.length;
        if (!keepSpaces) seg = seg.replace(/[ \t\n\r\f]+/g, ' ');
        else seg = seg.replace(/\r\n?/g, '\n');
        const centre = b.y + b.height / 2;
        const sameLine =
          line !== null && !pendingBr &&
          Math.abs(centre - (line.y + line.height / 2)) < Math.min(b.height, line.height) / 2 &&
          (rtl || b.x >= line.right - 1);
        // Joiner between the previous content and this box.
        let joiner = '';
        if (chars.length > 0) {
          if (pendingBr) joiner = '\n'.repeat(pendingBr);
          else if (keepNewlines && /\n/.test(gap)) joiner = '\n';
          else if (/\s/.test(gap) && !chars.endsWith(' ') && !chars.endsWith('\n') && !seg.startsWith(' ')) joiner = ' ';
        }
        if (!keepSpaces && (chars.endsWith(' ') || chars.endsWith('\n') || joiner === ' ' || chars.length === 0)) {
          seg = seg.replace(/^ /, '');
        }
        pendingBr = 0;
        if (joiner) {
          chars += joiner;
          if (runs.length) runs[runs.length - 1].end = chars.length;
        }
        const baseline = b.y + (b.height - (asc + desc)) / 2 + asc;
        if (!sameLine) {
          closeLine();
          line = { start: chars.length, end: chars.length, x: b.x, y: b.y, width: b.width, height: b.height, baseline, right: b.x + b.width, votes: new Map() };
        } else if (line) {
          const right = Math.max(line.right, b.x + b.width);
          const left = Math.min(line.x, b.x);
          const top = Math.min(line.y, b.y);
          const bottom = Math.max(line.y + line.height, b.y + b.height);
          line.x = left;
          line.y = top;
          line.width = right - left;
          line.height = bottom - top;
          line.right = right;
        }
        if (seg.length === 0) return;
        if (line) {
          const k = [...line.votes.keys()].find((v) => Math.abs(v - baseline) < 0.01) ?? baseline;
          line.votes.set(k, (line.votes.get(k) || 0) + seg.trim().length + 0.001);
        }
        const start = chars.length;
        chars += seg;
        const last = runs[runs.length - 1];
        if (last && sameRun(last, run)) last.end = chars.length;
        else runs.push({ ...run, start, end: chars.length });
      });
      prevTail = raw.slice(prevEnd);
    }
    closeLine();
    // Trim trailing collapsible whitespace.
    const trimmed = chars.replace(/[ \n]+$/, '');
    if (trimmed.trim().length === 0) return null;
    if (trimmed.length < chars.length) {
      chars = trimmed;
      for (const l of lines) l.end = Math.min(l.end, chars.length), (l.start = Math.min(l.start, chars.length));
      for (const r of runs) (r.end = Math.min(r.end, chars.length)), (r.start = Math.min(r.start, chars.length));
    }
    const finalRuns = runs.filter((r) => r.end > r.start);
    const finalLines = lines.filter((l) => l.end > l.start || l.width > 0);
    if (finalLines.length === 0) return null;
    const x0 = Math.min(...finalLines.map((l) => l.x));
    const y0 = Math.min(...finalLines.map((l) => l.y));
    const x1 = Math.max(...finalLines.map((l) => l.x + l.width));
    const y1 = Math.max(...finalLines.map((l) => l.y + l.height));
    const runsOut: TextRun[] = finalRuns.map(({ key, ...r }) => {
      const out = r as TextRun;
      allRuns.push({ key, run: out });
      return out;
    });
    const ownerOfKey = new Map<string, Extract<Piece, { li: number }>>();
    for (const p of pieces) if (!('br' in p) && !ownerOfKey.has(fontKeyOf(p.style))) ownerOfKey.set(fontKeyOf(p.style), p);
    for (const r of finalRuns) {
      const u = fontUses.get(r.key);
      if (u) {
        u.uses++;
        continue;
      }
      const p = ownerOfKey.get(r.key);
      if (!p) continue;
      fontUses.set(r.key, { backendId: snap.backendId(p.ownerNi), cssFamily: p.style['font-family'], weight: fontWeight(p.style['font-weight']), style: fontStyleOf(p.style), uses: 1 });
    }
    const ownerNi = firstOwner >= 0 ? firstOwner : containerNi;
    const text: IRText = {
      id: nextId(),
      type: 'text',
      name: textName(chars),
      source: source(ownerNi),
      box: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
      opacity: 1,
      paintOrder: 0,
      characters: chars,
      align: alignOf(alignStyle),
      lines: finalLines,
      runs: runsOut,
      textShadows,
    };
    return text;
  }

  // ---------------------------------------------------------------- tree

  function buildChildren(ni: number, ctx: Ctx, alignStyle: Style | null): IRNode[] {
    const out: { node: IRNode; order: number; seq: number }[] = [];
    let flow: Piece[] = [];
    let seq = 0;
    const flush = () => {
      if (flow.length === 0) return;
      const t = makeText(flow, ni, alignStyle);
      if (t) {
        rawOrder.set(t, flowOrder);
        out.push({ node: t, order: flowOrder, seq: seq++ });
      }
      flow = [];
    };
    let flowOrder = 0;
    for (const c of kids(ni)) {
      if (mergeable(c)) {
        if (flow.length === 0) flowOrder = orderOf(ni);
        collect(c, ctx, flow);
        continue;
      }
      flush();
      for (const n of buildNode(c, ctx)) {
        if (snap.layout(c) !== undefined) rawOrder.set(n, orderOf(c));
        // Children of display: contents bring their own order.
        out.push({ node: n, order: rawOrder.get(n) ?? 0, seq: seq++ });
      }
    }
    flush();
    return paintSort(out);
  }

  /** Visual extent of a node including unclipped descendants. */
  function extent(n: IRNode): { x0: number; y0: number; x1: number; y1: number } {
    let e = { x0: n.box.x, y0: n.box.y, x1: n.box.x + n.box.width, y1: n.box.y + n.box.height };
    if (n.type === 'frame' && !n.clip) {
      for (const c of n.children) {
        const ce = extent(c);
        e = { x0: Math.min(e.x0, ce.x0), y0: Math.min(e.y0, ce.y0), x1: Math.max(e.x1, ce.x1), y1: Math.max(e.y1, ce.y1) };
      }
    }
    if (n.type === 'frame') {
      for (const s of n.shadows) {
        if (s.inset) continue;
        const g = s.blur + s.spread;
        e = { x0: Math.min(e.x0, n.box.x + s.x - g), y0: Math.min(e.y0, n.box.y + s.y - g), x1: Math.max(e.x1, n.box.x + n.box.width + s.x + g), y1: Math.max(e.y1, n.box.y + n.box.height + s.y + g) };
      }
    }
    return e;
  }

  type Painted = { x0: number; y0: number; x1: number; y1: number; order: number };

  /** Everything a node paints, clipped as it shows on the page. */
  function painted(n: IRNode, fallback: number, clip = { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity }, out: Painted[] = []): Painted[] {
    if (n.opacity === 0) return out;
    const order = rawOrder.get(n) ?? fallback;
    const cut = (b: Omit<Painted, 'order'>) => ({ x0: Math.max(b.x0, clip.x0), y0: Math.max(b.y0, clip.y0), x1: Math.min(b.x1, clip.x1), y1: Math.min(b.y1, clip.y1) });
    const box = cut({ x0: n.box.x, y0: n.box.y, x1: n.box.x + n.box.width, y1: n.box.y + n.box.height });
    if (n.type !== 'frame' || framePaints(n)) {
      // With its shadow, but without its children.
      const own = n.type === 'frame' ? cut(extent({ ...n, clip: true })) : box;
      if (own.x1 > own.x0 && own.y1 > own.y0) out.push({ ...own, order });
    }
    if (n.type === 'frame') for (const c of n.children) painted(c, order, n.clip ? box : clip, out);
    return out;
  }

  /**
   * Which of two siblings goes on top: > 0 for b, < 0 for a, 0 when they do not touch.
   * A raised element can sit deep inside a sibling that is not raised itself, so this compares what
   * each one paints, where they meet. When neither order is right, the siblings' own order decides.
   */
  function onTop(a: { paint: Painted[]; order: number }, b: { paint: Painted[]; order: number }): number {
    let up = false;
    let down = false;
    for (const p of a.paint) {
      for (const q of b.paint) {
        if (Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0) <= 0.01 || Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) <= 0.01) continue;
        if (p.order <= q.order) up = true;
        else down = true;
        if (up && down) return a.order <= b.order ? 1 : -1;
      }
    }
    return up ? 1 : down ? -1 : 0;
  }

  /**
   * Order siblings for painting. Chrome's paint order (stacking layers) wins only where
   * siblings overlap; otherwise document order is kept so the layer list reads like the code.
   */
  function paintSort(items: { node: IRNode; order: number; seq: number }[]): IRNode[] {
    const n = items.length;
    if (n < 2) return items.map((i) => i.node);
    if (n > 400) return [...items].sort((a, b) => a.order - b.order || a.seq - b.seq).map((i) => i.node);
    const own = items.map((i) => ({ order: i.order, paint: painted(i.node, i.order) }));
    const ext = own.map(({ paint }) => paint.reduce((e, p) => ({ x0: Math.min(e.x0, p.x0), y0: Math.min(e.y0, p.y0), x1: Math.max(e.x1, p.x1), y1: Math.max(e.y1, p.y1) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }));
    const indeg = new Array(n).fill(0);
    const edges: number[][] = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = ext[i];
        const b = ext[j];
        const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0.01 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.01;
        const top = overlap ? onTop(own[i], own[j]) : 0;
        if (top === 0) continue;
        const [lo, hi] = top > 0 ? [i, j] : [j, i];
        edges[lo].push(hi);
        indeg[hi]++;
      }
    }
    const result: IRNode[] = [];
    const left = new Set(items.keys());
    while (left.size) {
      // Three siblings can each cover the next in a circle; then the lowest goes first.
      const free = [...left].find((i) => indeg[i] <= 0);
      const i = free ?? [...left].reduce((a, b) => (items[b].order < items[a].order ? b : a));
      left.delete(i);
      result.push(items[i].node);
      for (const j of edges[i]) indeg[j]--;
    }
    return result;
  }

  function buildNode(ni: number, ctx: Ctx): IRNode[] {
    const t = snap.nodeType(ni);
    if (t === 11) return kids(ni).flatMap((c) => buildNode(c, ctx));
    if (t === 3) {
      const pieces: Piece[] = [];
      collect(ni, ctx, pieces);
      const txt = makeText(pieces, snap.parent(ni), styleOfNode(snap.parent(ni)));
      return txt ? [txt] : [];
    }
    if (t !== 1) return [];
    const tag = snap.tag(ni);
    if (SKIP_TAGS.has(tag)) return [];
    const li = snap.layout(ni);
    if (li === undefined) {
      // display:none (nothing rendered below) or display:contents (children rendered)
      if (!snap.hasRenderedDescendant(ni)) return [];
      return buildChildren(ni, ctx, null);
    }
    const st = snap.style(li);
    const pseudo = snap.pseudo(ni);
    const b = snap.bounds(li);

    if (tag === 'svg' && !pseudo) return [makeSvg(ni, li, st)];
    if (tag === 'img' && !pseudo) {
      if (b.width <= 0 || b.height <= 0) return [];
      return [makeImg(ni, li, st)];
    }
    if (snap.blanked.has(ni)) return [];
    if (PLACEHOLDER_TAGS.has(tag)) {
      warn(tag, `<${tag}> is not captured; replaced by a placeholder`, ni);
      const src = snap.attrs(ni).src;
      return [placeholder(ni, li, st, src ? absUrl(src) : '')];
    }

    const childCtx: Ctx = {
      decoration: /inline-block|inline-flex|inline-grid/.test(st.display) || /absolute|fixed/.test(st.position) ? 'NONE' : decorationOf(st, ctx.decoration),
      href: tag === 'a' && snap.attrs(ni).href ? absUrl(snap.attrs(ni).href) : ctx.href,
    };

    let children: IRNode[];
    if (pseudo) {
      const pieces: Piece[] = [];
      collect(ni, childCtx, pieces);
      const txt = makeText(pieces, ni, st);
      children = txt ? [txt] : [];
    } else {
      children = buildChildren(ni, childCtx, st);
      if (FORM_TEXT_TAGS.has(tag)) {
        const ft = formText(ni, li, st, childCtx);
        if (ft) children.push(ft);
      }
    }

    if (st['z-index'] && parseFloat(st['z-index']) < 0) {
      warn('negative-z-index', 'Negative z-index paints below its parent background; order may differ', ni, 'info');
    }

    const frame = makeFrame(ni, li, st, children);
    if (frame.children.length === 0 && !framePaints(frame)) return [];
    if (b.width === 0 && b.height === 0 && frame.children.length === 0) return [];
    if (pseudo) frame.name = `::${pseudo}`;
    return [frame];
  }

  function placeholder(ni: number, li: number, st: Style, src: string): IRImage {
    const box = snap.bounds(li);
    return {
      id: nextId(),
      type: 'image',
      name: imageName({ ...nameInput(ni), src }) === 'image' ? snap.tag(ni) : imageName({ ...nameInput(ni), src }),
      source: source(ni),
      box,
      opacity: parseFloat(st.opacity || '1') || 1,
      paintOrder: 0,
      src,
      radius: radiusOf(st, box.width, box.height, ni),
      objectFit: st['object-fit'] || 'fill',
    };
  }

  const outOfFlow = (st: Style) => (/absolute|fixed/.test(st.position || '') ? { position: st.position } : {});

  function makeImg(ni: number, li: number, st: Style): IRNode {
    const a = snap.attrs(ni);
    const src = snap.rareString('currentSourceURL', ni) || (a.src ? absUrl(a.src) : '');
    const geo = geometry(st, li, ni, false);
    const isSvg = /\.svg(\?|#|$)/i.test(src.split('?')[0]) || src.startsWith('data:image/svg+xml');
    if (isSvg) {
      const markup = input.svgImages.get(snap.backendId(ni));
      if (markup) {
        const svg: IRSvg = {
          id: nextId(), type: 'svg', name: svgName({ ...nameInput(ni), title: a.alt }), source: source(ni),
          ...geo, opacity: parseFloat(st.opacity || '1'), paintOrder: 0,
          markup: sizeSvg(markup, geo.box.width, geo.box.height), ...outOfFlow(st),
        };
        return svg;
      }
      warn('svg-fetch', `Could not fetch SVG ${src}; using a placeholder`, ni);
    }
    if (!src) warn('img-no-src', '<img> without a source', ni, 'info');
    const img: IRImage = {
      id: nextId(), type: 'image', name: imageName({ ...nameInput(ni), src }), source: source(ni),
      ...geo, opacity: parseFloat(st.opacity || '1'), paintOrder: 0,
      src, radius: radiusOf(st, geo.box.width, geo.box.height, ni), objectFit: st['object-fit'] || 'fill', ...outOfFlow(st),
    };
    if (a.alt) img.alt = a.alt;
    unsupported(st, ni);
    return img;
  }

  function makeSvg(ni: number, li: number, st: Style): IRNode {
    const r = input.svgs.get(snap.backendId(ni));
    const geo = geometry(st, li, ni, false);
    unsupported(st, ni);
    if (!r) {
      warn('svg-serialize', 'Inline SVG could not be serialized; using a placeholder', ni);
      return placeholder(ni, li, st, '');
    }
    if (r.hasText) warn('svg-text', 'Text inside SVG may not match (font rendering differs in Figma)', ni, 'info');
    if (r.unresolvedUse > 0) warn('svg-use', `${r.unresolvedUse} <use> reference(s) could not be resolved`, ni);
    const svg: IRSvg = {
      id: nextId(), type: 'svg', name: svgName({ ...nameInput(ni), title: r.title }), source: source(ni),
      ...geo, opacity: parseFloat(st.opacity || '1'), paintOrder: 0, markup: r.markup, ...outOfFlow(st),
    };
    const blend = st['mix-blend-mode'];
    if (blend && blend !== 'normal') svg.blendMode = blend;
    return svg;
  }

  /** Approximate text for form controls whose text lives in a closed UA shadow tree. */
  function formText(ni: number, li: number, st: Style, ctx: Ctx): IRText | null {
    const tag = snap.tag(ni);
    const a = snap.attrs(ni);
    let value = tag === 'textarea' ? snap.rareString('textValue', ni) : snap.rareString('inputValue', ni);
    if (tag === 'input' && /^(checkbox|radio|range|color|file|hidden|image|submit|reset|button)$/i.test(a.type || '')) {
      if (/^(submit|reset|button)$/i.test(a.type || '')) value = a.value || value;
      else return null;
    }
    if (tag === 'select') {
      warn('form-control', '<select> text is not captured', ni, 'info');
      return null;
    }
    if (!value) {
      if (a.placeholder) warn('form-placeholder', 'Placeholder text is not captured', ni, 'info');
      return null;
    }
    if (a.type === 'password') value = '•'.repeat(value.length);
    warn('form-control', 'Form control text position is approximated', ni, 'info');
    const b = snap.bounds(li);
    const left = b.x + (px(st['border-left-width']) || 0) + (px(st['padding-left']) || 0);
    const right = b.x + b.width - (px(st['border-right-width']) || 0) - (px(st['padding-right']) || 0);
    const top = b.y + (px(st['border-top-width']) || 0) + (px(st['padding-top']) || 0);
    const bottom = b.y + b.height - (px(st['border-bottom-width']) || 0) - (px(st['padding-bottom']) || 0);
    const [asc, desc] = metricsFor(st);
    const run = runFor(st, { li, ownerNi: ni, style: st, decoration: ctx.decoration }, ni);
    const lineH = tag === 'textarea' ? run.lineHeight : asc + desc;
    const y = tag === 'textarea' ? top : top + (bottom - top - lineH) / 2;
    const chars = tag === 'textarea' ? value : value.replace(/\n/g, ' ');
    const { key, ...r } = run;
    const fullRun: TextRun = { ...r, start: 0, end: chars.length };
    allRuns.push({ key, run: fullRun });
    const u = fontUses.get(key);
    if (u) u.uses++;
    else fontUses.set(key, { backendId: snap.backendId(ni), cssFamily: st['font-family'], weight: fontWeight(st['font-weight']), style: fontStyleOf(st), uses: 1 });
    return {
      id: nextId(), type: 'text', name: textName(chars), source: source(ni),
      box: { x: left, y, width: Math.max(0, right - left), height: lineH },
      opacity: 1, paintOrder: 0, characters: chars, align: alignOf(st),
      lines: [{ start: 0, end: chars.length, x: left, y, width: Math.max(0, right - left), height: lineH, baseline: y + (lineH - (asc + desc)) / 2 + asc }],
      runs: [fullRun], textShadows: [],
    };
  }

  // ---------------------------------------------------------------- root

  const rootNi = input.rootNi;
  const rootLi = snap.layout(rootNi);
  let root: IRNode;
  if (rootLi === undefined) {
    throw new Error('The selected element is not rendered (display: none?)');
  }
  const built = buildNode(rootNi, { decoration: 'NONE' });
  if (built.length === 1) root = built[0];
  else {
    const st = snap.style(rootLi);
    root = makeFrame(rootNi, rootLi, st, built);
  }
  if (root.type !== 'frame') {
    // Wrap leaf roots (e.g. selecting an <img>) so the plugin always gets a frame.
    const st = snap.style(rootLi);
    const f = makeFrame(rootNi, rootLi, st, [root]);
    f.fills = [];
    f.name = root.name;
    root = f;
  }

  if (input.mode === 'full' && snap.tag(rootNi) === 'html') {
    // Body overflow applies to the viewport, not the body box, and app pages often leave body 0px
    // tall around absolute content. The root already clips to the page, so body must not clip.
    for (const c of root.children) if (c.type === 'frame' && c.source.tag === 'body') c.clip = false;
    // Canvas background propagation: body background paints the canvas when html has none.
    if (root.fills.length === 0) {
      const body = root.children.find((c) => c.type === 'frame' && c.source.tag === 'body') as IRFrame | undefined;
      if (body && body.fills.length > 0) {
        root.fills = body.fills;
        body.fills = [];
      }
    }
    if (root.fills.length === 0) root.fills = [{ type: 'solid', color: { r: 1, g: 1, b: 1, a: 1 } }];
    root.box = { x: 0, y: 0, width: input.viewportWidth, height: Math.max(snap.contentHeight, root.box.height) };
    root.clip = true;
  } else if (!root.fills.some((f) => f.type === 'solid' && f.color.a === 1)) {
    // Selection: add the colour the element is painted over so the frame matches the screenshot.
    const blended = parseColor(snap.blendedBg(rootLi));
    const backdrop = blended && blended.a > 0 ? { ...blended, a: 1 } : { r: 1, g: 1, b: 1, a: 1 };
    root.fills = [{ type: 'solid', color: backdrop }, ...root.fills];
  }

  // Global paint order = pre-order traversal of the sorted tree.
  let order = 0;
  const assign = (n: IRNode) => {
    n.paintOrder = order++;
    if (n.type === 'frame') n.children.forEach(assign);
  };
  assign(root);

  return { root, warnings, fontUses, runs: allRuns };
}

/** Set width/height on a fetched SVG file's root element. */
export function sizeSvg(markup: string, w: number, h: number): string {
  const cleaned = markup.replace(/<\?xml[^>]*>/, '').replace(/<!DOCTYPE[^>]*>/i, '').trim();
  return cleaned.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
    let a = attrs.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, '');
    if (!/xmlns=/.test(a)) a += ' xmlns="http://www.w3.org/2000/svg"';
    return `<svg${a} width="${w}" height="${h}">`;
  });
}
