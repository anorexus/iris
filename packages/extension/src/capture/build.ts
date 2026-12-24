/** Snapshot -> IR tree. Pure: all page access happens before (metrics, svg markup) via callbacks. */
import { elementName, imageName, svgName, textName } from '@iris/ir/naming';
import {
  type BorderStyle, type Box, type FontRef, type FontStyle, type IRFrame, type IRImage, type IRNode, type IRSvg,
  type IRText, type Paint, type RGBA, type Shadow, type Side, type Source, type TextDecoration,
  type TextLine, type TextRun, type Warning, type WarningSeverity,
} from '@iris/ir/types';
import { firstFamily, fontWeight, lengthPct, parseColor, parseGradient, parseShadows, parseTransform, px, splitTop } from './css';
import { filterNode, mapSvgColors, parseFilter } from './filters';
import type { ControlText } from './page-fns';
import { ROTATION_ATTR, Snap, type Style, type TextBox } from './snapshot';

export const SKIP_TAGS = new Set([
  'head', 'script', 'style', 'meta', 'link', 'title', 'template', 'noscript', 'base', 'source', 'track', 'param',
]);
const PLACEHOLDER_TAGS = new Set(['canvas', 'video', 'audio', 'embed', 'object', 'iframe', 'frame']);
/** Controls the browser draws itself unless the page restyles them. */
const NATIVE_CONTROLS = /^(checkbox|radio|range|color)$/;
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

const maskOf = (st: Style) => (st['mask-image'] && st['mask-image'] !== 'none' ? st['mask-image'] : st['-webkit-mask-image']);

/** URLs of the images that mask an element. */
export const maskUrls = (st: Style): string[] => splitTop(maskOf(st) || 'none', ',').map(urlOf).filter((u): u is string => !!u && !u.startsWith('#'));

const urlOf = (layer: string) => /^url\(\s*["']?(.*?)["']?\s*\)$/s.exec(layer)?.[1].replace(/\\(["'()\\\s])/g, '$1');

/** URLs of the background images an element shows. */
export function backgroundUrls(st: Style): string[] {
  const img = st['background-image'];
  return !img || img === 'none' ? [] : splitTop(img, ',').map(urlOf).filter((u): u is string => !!u);
}

const clipsToText = (st: Style) => /text/.test(`${st['background-clip']} ${st['-webkit-background-clip']}`);

/** Above this many copies a repeated gradient is approximated by one. */
const MAX_TILES = 64;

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
  /** Background image URL -> natural size (null: did not load) and SVG markup. */
  images: Map<string, { size: [number, number] | null; svg: string | null }>;
  /** backendNodeId of an inline element -> its box on each line, when there are several. */
  lines: Map<number, Box[]>;
  /** backendNodeId -> text a form control shows that the snapshot lacks. */
  controls: Map<number, ControlText>;
};

export type BuildOutput = {
  root: IRNode;
  warnings: Warning[];
  /** fontKey -> representative backendNodeId and number of runs */
  fontUses: Map<FontKey, { backendId: number; cssFamily: string; weight: number; style: FontStyle; uses: number }>;
  /** Every run, so platform family names can be patched in afterwards. */
  runs: { key: FontKey; run: TextRun }[];
  /** Elements only a screenshot can show, by the placeholder that stands in for them. */
  stills: Map<IRImage, number>;
  /** object-position of images that are cut by object-fit: cover. */
  positions: Map<IRImage, string>;
};

type Ctx = { decoration: TextDecoration; href?: string; textBackground?: IRText['background'] };

type Piece = { li: number; ownerNi: number; style: Style; href?: string; decoration: TextDecoration } | { br: true };

export function buildTree(input: BuildInput): BuildOutput {
  const { snap } = input;
  const warnings: Warning[] = [];
  const warnSeen = new Set<string>();
  const fontUses: BuildOutput['fontUses'] = new Map();
  const allRuns: BuildOutput['runs'] = [];
  const stills: BuildOutput['stills'] = new Map();
  const positions: BuildOutput['positions'] = new Map();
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

  type Tiling = { width: number; height: number; x: number; y: number; repeatX: boolean; repeatY: boolean };

  /** Size and place of a background layer's first copy, relative to the border box (w x h). */
  function tiling(st: Style, i: number, w: number, h: number, natural: { width?: number; height?: number; ratio?: number }): Tiling {
    const layer = (p: keyof Style) => {
      const list = splitTop(st[p] || '', ',');
      return list.length ? list[i % list.length] : '';
    };
    // The positioning area: the padding box unless background-origin says otherwise.
    const origin = layer('background-origin');
    const edge = (side: 'top' | 'right' | 'bottom' | 'left') =>
      origin === 'border-box' ? 0 : (px(st[`border-${side}-width`]) || 0) + (origin === 'content-box' ? px(st[`padding-${side}`]) || 0 : 0);
    const [left, top] = [edge('left'), edge('top')];
    const aw = Math.max(0, w - left - edge('right'));
    const ah = Math.max(0, h - top - edge('bottom'));

    const ratio = natural.ratio ?? (natural.width && natural.height ? natural.width / natural.height : undefined);
    const fit = (cover: boolean) => {
      if (!ratio) return [aw, ah];
      const wide = cover === aw / ah > ratio;
      return wide ? [aw, aw / ratio] : [ah * ratio, ah];
    };
    const size = layer('background-size') || 'auto';
    let width: number;
    let height: number;
    if (size === 'cover' || size === 'contain') [width, height] = fit(size === 'cover');
    else {
      const [sw, sh = 'auto'] = splitTop(size, ' ');
      const [cw, ch] = [sw === 'auto' ? undefined : lengthPct(sw, aw), sh === 'auto' ? undefined : lengthPct(sh, ah)];
      if (cw === undefined && ch === undefined) [width, height] = natural.width && natural.height ? [natural.width, natural.height] : fit(false);
      else {
        width = cw ?? (ratio ? ch! * ratio : natural.width ?? aw);
        height = ch ?? (ratio ? cw! / ratio : natural.height ?? ah);
      }
    }
    const repeat = layer('background-repeat') || 'repeat';
    const [rx, ry = rx] = repeat === 'repeat-x' ? ['repeat', 'no-repeat'] : repeat === 'repeat-y' ? ['no-repeat', 'repeat'] : repeat.split(' ');
    if (rx === 'round' && width > 0) width = aw / Math.max(1, Math.round(aw / width));
    if (ry === 'round' && height > 0) height = ah / Math.max(1, Math.round(ah / height));
    const at = (v: string, free: number) => {
      const n = lengthPct({ left: '0%', top: '0%', center: '50%', right: '100%', bottom: '100%' }[v] ?? (v || '0%'), free);
      return Number.isFinite(n) ? n : 0;
    };
    return {
      width, height,
      x: left + at(layer('background-position-x'), aw - width),
      y: top + at(layer('background-position-y'), ah - height),
      repeatX: rx !== 'no-repeat', repeatY: ry !== 'no-repeat',
    };
  }

  const overlap = (a: Box, b: Box): Box | null => {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    const width = Math.min(a.x + a.width, b.x + b.width) - x;
    const height = Math.min(a.y + a.height, b.y + b.height) - y;
    return width > 0.01 && height > 0.01 ? { x, y, width, height } : null;
  };
  const sameBox = (a: Box, b: Box, by = 0.5) =>
    Math.abs(a.x - b.x) < by && Math.abs(a.y - b.y) < by && Math.abs(a.width - b.width) < by && Math.abs(a.height - b.height) < by;

  /** A layer that is not an element of its own: part of a background, or a clip around an element. */
  function helperFrame(ni: number, name: string, box: Box, more: Partial<IRFrame>): IRFrame {
    return {
      id: nextId(), type: 'frame', name, source: source(ni), box, opacity: 1, paintOrder: 0, fills: [],
      borders: { top: emptySide(), right: emptySide(), bottom: emptySide(), left: emptySide() },
      radius: [0, 0, 0, 0], shadows: [], clip: false,
      layoutHints: { display: 'block', padding: [0, 0, 0, 0], position: 'absolute' },
      children: [], ...more,
    };
  }

  /** Copies of a tile that show inside `area`; null when there are more than `max`. */
  function copies(t: Tiling, area: Box, max: number): Box[] | null {
    const starts = (first: number, size: number, repeat: boolean, from: number, length: number) => {
      if (!repeat) return [first];
      const out: number[] = [];
      for (let p = first + Math.floor((from - first) / size + 1e-6) * size; p < from + length - 0.01 && out.length <= max; p += size) out.push(p);
      return out;
    };
    const xs = starts(t.x, t.width, t.repeatX, area.x, area.width);
    const ys = starts(t.y, t.height, t.repeatY, area.y, area.height);
    if (xs.length * ys.length > max) return null;
    return ys.flatMap((y) => xs.map((x) => ({ x, y, width: t.width, height: t.height }))).filter((b) => overlap(b, area));
  }

  function backgroundOf(st: Style, ni: number, li: number): { fills: Paint[]; layers: IRNode[] } {
    const fills: Paint[] = [];
    const layers: IRNode[] = [];
    if (clipsToText(st)) return { fills, layers }; // painted by the text, see textBackground
    const bg = color(st['background-color'], ni, 'background');
    if (bg && bg.a > 0) fills.push({ type: 'solid', color: bg });
    const img = st['background-image'];
    if (!img || img === 'none') return { fills, layers };
    const bounds = snap.bounds(li);
    // Where the background shows. An inline box is one long strip, cut into lines.
    const lines = input.lines.get(snap.backendId(ni)) ?? [bounds];
    const stripWidth = lines.reduce((s, l) => s + l.width, 0);
    const [bw, bh] = [stripWidth, lines[0].height];
    if (!(bw > 0 && bh > 0)) return { fills, layers };
    const radius = lines.length === 1 ? radiusOf(st, bw, bh, ni) : ([0, 0, 0, 0] as IRFrame['radius']);
    const list = splitTop(img, ',');
    for (let i = list.length - 1; i >= 0; i--) { // CSS lists the top layer first
      const layer = list[i];
      if (layer === 'none') continue;
      const url = urlOf(layer);
      const gradient = /gradient\(/.test(layer);
      if (!url && !gradient) {
        warn('background-image', `Unsupported background layer "${layer.slice(0, 60)}"`, ni);
        continue;
      }
      const src = url ? absUrl(url) : '';
      const image = input.images.get(src);
      if (url && !image?.size && !image?.svg) {
        warn('background-image', 'Background image did not load; left out', ni, 'info');
        continue;
      }
      const t = tiling(st, i, bw, bh, image?.svg ? svgSize(image.svg) : image?.size ? { width: image.size[0], height: image.size[1] } : {});
      if (!(t.width > 0.01 && t.height > 0.01)) continue; // background-size: 0 paints nothing
      let offset = 0;
      for (const line of lines) {
        // This line's part of the strip, and page coordinates for it.
        const area = { x: offset, y: 0, width: line.width, height: line.height };
        const toPage = (b: Box): Box => ({ ...b, x: b.x - area.x + line.x, y: b.y + line.y });
        offset += line.width;
        const corners = (b: Box) => (sameBox(b, area) ? radius : ([0, 0, 0, 0] as IRFrame['radius']));
        if (gradient) layers.push(...gradientLayers(layer, t, area, toPage, corners, lines.length === 1 && layers.length === 0 ? fills : null, ni));
        else layers.push(...imageLayers(src, image!.svg, t, area, toPage, corners, st, i, ni));
      }
    }
    return { fills, layers };
  }

  /** A plain colour seen through an SVG mask, as icons are often drawn: the SVG in that colour. */
  function maskedFill(st: Style, ni: number, li: number): IRNode[] | null {
    const [layer, ...more] = splitTop(maskOf(st) || 'none', ',');
    const url = urlOf(layer);
    const fill = parseColor(st['background-color']);
    if (!url || more.length || !fill || (st['background-image'] && st['background-image'] !== 'none')) return null;
    const src = absUrl(url);
    const svg = input.images.get(src)?.svg;
    const { width, height } = snap.bounds(li);
    // <mask> elements inside the file would be recoloured too.
    if (!svg || /<mask\b/i.test(svg) || !(width > 0 && height > 0)) return null;
    const [x = '0%', y = '0%'] = splitTop(st['mask-position'] || '', ' ');
    const as = {
      ...st, 'background-size': st['mask-size'], 'background-repeat': st['mask-repeat'],
      'background-origin': st['mask-origin'], 'background-position-x': x, 'background-position-y': y,
    };
    const t = tiling(as, 0, width, height, svgSize(svg));
    const area = { x: 0, y: 0, width, height };
    if (!(t.width > 0.01 && t.height > 0.01) || !copies(t, area, 1)) return null;
    if (fill.a === 0) return [];
    const { x: left, y: top } = snap.bounds(li);
    const drawn = mapSvgColors(svg, (c) => ({ ...fill, a: fill.a * c.a }));
    return imageLayers(src, drawn, t, area, (b) => ({ ...b, x: b.x + left, y: b.y + top }), () => [0, 0, 0, 0], as, 0, ni);
  }

  /** A gradient that fills its box becomes a fill when nothing lies under it; any other becomes layers. */
  function gradientLayers(layer: string, t: Tiling, area: Box, toPage: (b: Box) => Box, corners: (b: Box) => IRFrame['radius'], fills: Paint[] | null, ni: number): IRNode[] {
    const paint = (w: number, h: number) => parseGradient(layer, w, h, (m) => warn('gradient', m, ni));
    const whole = () => {
      const p = paint(area.width, area.height);
      if (p && fills) fills.push(p);
      return p && !fills ? [helperFrame(ni, 'background', toPage(area), { fills: [p], radius: corners(area) })] : [];
    };
    // The positioning area can be a border smaller than the box; that difference does not show.
    const inner = Math.max(t.x - area.x, 0) + Math.max(t.y, 0);
    if (inner < 20 && t.x + t.width >= area.x + area.width - inner && t.y + t.height >= area.height - inner && t.width <= area.width && t.height <= area.height) return whole();
    const probe = paint(t.width, t.height);
    if (!probe) return [];
    // A straight gradient is the same all along one axis: one long copy will do.
    if (probe.type === 'linear' && t.repeatX && probe.angle % 180 === 0) t = { ...t, x: area.x, width: area.width, repeatX: false };
    if (probe.type === 'linear' && t.repeatY && Math.abs(probe.angle % 180) === 90) t = { ...t, y: area.y, height: area.height, repeatY: false };
    const boxes = copies(t, area, MAX_TILES);
    if (!boxes) {
      warn('background-size', 'A finely repeated gradient is approximated by a single one', ni, 'info');
      return whole();
    }
    const tiles = boxes.map((b) => helperFrame(ni, 'background', toPage(b), { fills: [probe], radius: corners(b) }));
    if (tiles.length === 0) return [];
    const fits = boxes.every((b) => sameBox(overlap(b, area)!, b, 0.01));
    return fits ? tiles : [helperFrame(ni, 'background', toPage(area), { clip: true, radius: corners(area), children: tiles })];
  }

  function imageLayers(src: string, svg: string | null, t: Tiling, area: Box, toPage: (b: Box) => Box, corners: (b: Box) => IRFrame['radius'], st: Style, i: number, ni: number): IRNode[] {
    const name = imageName({ ...nameInput(ni), src });
    const image = (box: Box, more: Partial<IRImage>): IRImage => ({
      id: nextId(), type: 'image', name, source: source(ni), box: toPage(box), opacity: 1, paintOrder: 0,
      src, radius: corners(box), objectFit: 'fill', ...more,
    });
    const clipped = (child: IRNode) => helperFrame(ni, name, toPage(area), { clip: true, radius: corners(area), children: [child] });
    const boxes = copies(t, area, 1);
    if (boxes) {
      if (boxes.length === 0) return [];
      const [b] = boxes;
      const shown = overlap(b, area)!;
      const whole = sameBox(shown, b, 0.01);
      if (svg) {
        const node: IRSvg = {
          id: nextId(), type: 'svg', name, source: source(ni), box: toPage(b), opacity: 1, paintOrder: 0,
          markup: sizeSvg(svg, b.width, b.height), position: 'absolute',
        };
        return [whole ? node : clipped(node)];
      }
      if (whole) return [image(b, {})];
      // Centred "cover" keeps its meaning in Figma when the layer is resized.
      const sizes = splitTop(st['background-size'] || '', ',');
      const centred = Math.abs(shown.x - b.x - (b.x + b.width - shown.x - shown.width)) < 0.5 && Math.abs(shown.y - b.y - (b.y + b.height - shown.y - shown.height)) < 0.5;
      if (sizes[i % sizes.length] === 'cover' && centred && sameBox(shown, area)) return [image(area, { objectFit: 'cover' })];
      return [image(shown, { crop: { x: (shown.x - b.x) / b.width, y: (shown.y - b.y) / b.height, width: shown.width / b.width, height: shown.height / b.height } })];
    }
    // Repeated: one layer that starts on the edge of a copy and reaches over the area.
    const start = (first: number, size: number, repeat: boolean, from: number) => (repeat ? first + Math.floor((from - first) / size + 1e-6) * size : first);
    const x = start(t.x, t.width, t.repeatX, area.x);
    const y = start(t.y, t.height, t.repeatY, area.y);
    const box = {
      x, y,
      width: (t.repeatX ? area.x + area.width : t.x + t.width) - x,
      height: (t.repeatY ? area.y + area.height : t.y + t.height) - y,
    };
    const shown = overlap(box, area);
    if (!shown) return [];
    const node = image(box, { objectFit: 'auto', tile: t.width });
    return [sameBox(shown, box, 0.01) ? node : clipped(node)];
  }

  /** Paint for text with background-clip: text. */
  function textBackground(st: Style, li: number, ni: number): IRText['background'] {
    const box = snap.bounds(li);
    const paints: Paint[] = [];
    const bg = color(st['background-color'], ni, 'background');
    if (bg && bg.a > 0) paints.push({ type: 'solid', color: bg });
    const img = st['background-image'];
    for (const layer of img && img !== 'none' ? splitTop(img, ',').reverse() : []) {
      const p = /gradient\(/.test(layer) ? parseGradient(layer, box.width, box.height, (m) => warn('gradient', m, ni)) : null;
      if (p) paints.push(p);
      else if (layer !== 'none') warn('background-clip-text', 'Only gradients and colours can fill text; this background is dropped', ni);
    }
    return paints.length && box.width > 0 && box.height > 0 ? { paints, box } : undefined;
  }

  function absUrl(u: string): string {
    try {
      return new URL(u, input.baseUrl).href;
    } catch {
      return u;
    }
  }

  /** The rectangle left by clip-path: inset(), for an upright element. */
  function insetOf(st: Style, b: Box): { box: Box; radius: IRFrame['radius'] } | null {
    const m = /^inset\(([^]*)\)$/.exec((st['clip-path'] || '').trim());
    const t = parseTransform(st.transform)?.m;
    if (!m || (t && (Math.abs(t[0] - 1) > 1e-6 || Math.abs(t[3] - 1) > 1e-6 || Math.abs(t[1]) > 1e-6 || Math.abs(t[2]) > 1e-6))) return null;
    const [sides, round] = m[1].split(/\bround\b/);
    const s = splitTop(sides.trim(), ' ');
    const [top, right, bottom, left] = [s[0], s[1] ?? s[0], s[2] ?? s[0], s[3] ?? s[1] ?? s[0]].map((v, i) => lengthPct(v, i % 2 ? b.width : b.height));
    if (![top, right, bottom, left].every(Number.isFinite)) return null;
    const box = { x: b.x + left, y: b.y + top, width: b.width - left - right, height: b.height - top - bottom };
    const r = round ? splitTop(round.split('/')[0].trim(), ' ').map((v) => Math.min(lengthPct(v, b.width) || 0, Math.max(0, box.width) / 2, Math.max(0, box.height) / 2)) : [0];
    return { box, radius: [r[0], r[1] ?? r[0], r[2] ?? r[0], r[3] ?? r[1] ?? r[0]] };
  }

  /** Common checks for properties without a Figma equivalent. */
  function unsupported(st: Style, ni: number, masked = false) {
    const filter = parseFilter(st.filter).rest;
    if (filter.length) warn('filter', `filter "${filter.join(' ')}" is not supported`, ni);
    if (st['clip-path'] && st['clip-path'] !== 'none' && !insetOf(st, { x: 0, y: 0, width: 0, height: 0 })) warn('clip-path', `clip-path "${st['clip-path']}" is not supported`, ni);
    const mask = maskOf(st);
    if (mask && mask !== 'none' && !masked) warn('mask', 'CSS masks are not supported', ni);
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
    const masked = visible && children.length === 0 ? maskedFill(st, ni, li) : null;
    unsupported(st, ni, !!masked);
    const bg = masked ? { fills: [], layers: masked } : visible ? backgroundOf(st, ni, li) : { fills: [], layers: [] };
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
      children: [...bg.layers, ...children],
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
    if (d !== 'none' && parseColor(st['text-decoration-color'])?.a === 0) return inherited;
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

  function makeText(pieces: Piece[], containerNi: number, alignStyle: Style | null, background?: IRText['background']): IRText | null {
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
    if (background && runsOut.some((r) => r.color.a < 1)) text.background = background;
    return text;
  }

  // ---------------------------------------------------------------- tree

  function buildChildren(ni: number, ctx: Ctx, alignStyle: Style | null): IRNode[] {
    const out: { node: IRNode; order: number; seq: number }[] = [];
    let flow: Piece[] = [];
    let seq = 0;
    const flush = () => {
      if (flow.length === 0) return;
      const t = makeText(flow, ni, alignStyle, ctx.textBackground);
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
    const li = snap.layout(ni);
    const st = snap.nodeType(ni) === 1 && li !== undefined && ni !== input.rootNi ? snap.style(li) : null;
    const cut = /absolute|fixed/.test(st?.position || '') ? /^rect\(([^)]*)\)$/.exec(st!.clip || '')?.[1].split(/[\s,]+/).map(px) : undefined;
    if (cut && (cut[1] - cut[3] <= 0 || cut[2] - cut[0] <= 0)) return [];
    // A shape without area is a common way to hide text from view.
    const polygon = /^polygon\((?:(?:evenodd|nonzero),)?([^]*)\)$/.exec(st?.['clip-path'] || '');
    if (polygon) {
      const points = splitTop(polygon[1], ',').map((p) => p.split(/\s+/).join(' '));
      if (points.every((p) => p === points[0])) return [];
    }
    const isInset = !!st && /^inset\(/.test(st['clip-path'] || '');
    // Clipped to nothing: hidden, whatever its transform.
    const none = isInset ? insetOf({ ...st!, transform: 'none' }, snap.bounds(li!)) : null;
    if (none && (none.box.width <= 0 || none.box.height <= 0)) return [];
    const nodes = filtered(buildElement(ni, ctx), st);
    const rotated = isInset && ROTATION_ATTR in snap.attrs(ni);
    if (rotated) warn('clip-path', 'clip-path on a rotated element is not supported', ni);
    const clip = isInset && !rotated ? insetOf(st!, snap.bounds(li!)) : null;
    if (!clip || nodes.length === 0) return nodes;
    const [n] = nodes;
    const wrap = helperFrame(ni, n.name, clip.box, { clip: true, radius: clip.radius, children: nodes });
    wrap.layoutHints.position = st!.position || 'static';
    if (n.blendMode) {
      wrap.blendMode = n.blendMode;
      delete n.blendMode;
    }
    return [wrap];
  }

  /** Apply an element's filter to the layer it became. */
  function filtered(nodes: IRNode[], st: Style | null): IRNode[] {
    if (!st?.filter || st.filter === 'none' || nodes.length !== 1) return nodes;
    const f = parseFilter(st.filter);
    const [n] = nodes;
    filterNode(n, f, (i) => stills.has(i as IRImage));
    n.opacity *= f.opacity;
    // Pictures of an element already show its blur.
    if (f.blur > 0 && !stills.has(n as IRImage)) n.blur = f.blur;
    return nodes;
  }

  function buildElement(ni: number, ctx: Ctx): IRNode[] {
    const t = snap.nodeType(ni);
    if (t === 11) return kids(ni).flatMap((c) => buildNode(c, ctx));
    if (t === 3) {
      const pieces: Piece[] = [];
      collect(ni, ctx, pieces);
      const txt = makeText(pieces, snap.parent(ni), styleOfNode(snap.parent(ni)), ctx.textBackground);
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

    const hidden = !!st.visibility && st.visibility !== 'visible';
    if (tag === 'svg' && !pseudo) return hidden ? [] : [boxed(ni, li, st, makeSvg(ni, li, st))];
    if (tag === 'img' && !pseudo) {
      if (hidden || b.width <= 0 || b.height <= 0) return [];
      return [boxed(ni, li, st, makeImg(ni, li, st))];
    }
    if (snap.blanked.has(ni)) return [];
    if (PLACEHOLDER_TAGS.has(tag)) {
      if (hidden || b.width <= 1 || b.height <= 1) return [];
      warn(tag, `<${tag}> becomes a still picture`, ni, 'info');
      return [still(ni, li, st)];
    }

    if (tag === 'input' && !hidden && b.width > 1 && b.height > 1 && parseFloat(st.opacity) > 0 && NATIVE_CONTROLS.test((snap.attrs(ni).type || '').toLowerCase()) && st.appearance !== 'none') {
      return [still(ni, li, st)];
    }

    const childCtx: Ctx = {
      decoration: /inline-block|inline-flex|inline-grid/.test(st.display) || /absolute|fixed/.test(st.position) ? 'NONE' : decorationOf(st, ctx.decoration),
      href: tag === 'a' && snap.attrs(ni).href ? absUrl(snap.attrs(ni).href) : ctx.href,
      textBackground: clipsToText(st) ? textBackground(st, li, ni) : ctx.textBackground,
    };

    let children: IRNode[];
    if (pseudo) {
      const pieces: Piece[] = [];
      collect(ni, childCtx, pieces);
      const txt = makeText(pieces, ni, st, childCtx.textBackground);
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

  function still(ni: number, li: number, st: Style): IRImage {
    const src = snap.attrs(ni).src;
    const node = placeholder(ni, li, st, src ? absUrl(src) : '');
    stills.set(node, snap.backendId(ni));
    return node;
  }

  /** Border and padding of an element, [top, right, bottom, left]. */
  const insets = (st: Style) => (['top', 'right', 'bottom', 'left'] as const).map((s) => (px(st[`border-${s}-width`]) || 0) + (px(st[`padding-${s}`]) || 0));

  /** An image or SVG with a border, shadow or padding of its own sits in a frame that has them. */
  function boxed(ni: number, li: number, st: Style, n: IRNode): IRNode {
    const [top, right, bottom, left] = insets(st);
    const frame = makeFrame(ni, li, st, []);
    const { borders: b } = frame;
    const lined = [b.top, b.right, b.bottom, b.left].some((s) => s.width > 0 && s.color.a > 0);
    const backed = (frame.fills.length > 0 || frame.children.length > 0) && (n.type === 'svg' || top + right + bottom + left > 0);
    const box = { x: n.box.x + left, y: n.box.y + top, width: Math.max(0, n.box.width - left - right), height: Math.max(0, n.box.height - top - bottom) };
    if (!lined && !backed && frame.shadows.length === 0) {
      if (n.transformOrigin) n.transformOrigin = { x: n.transformOrigin.x - left, y: n.transformOrigin.y - top };
      return Object.assign(n, { box });
    }
    delete n.transform;
    delete n.transformOrigin;
    delete n.blendMode;
    if (n.type === 'image') n.radius = n.radius.map((r) => Math.max(0, r - Math.max(top, left))) as IRImage['radius'];
    Object.assign(n, { box, opacity: 1 });
    frame.name = n.name;
    frame.children.push(n);
    return frame;
  }

  function placeholder(ni: number, li: number, st: Style, src: string): IRImage {
    const box = snap.bounds(li);
    return {
      id: nextId(),
      type: 'image',
      name: imageName({ ...nameInput(ni), src }) === 'image' ? snap.tag(ni) : imageName({ ...nameInput(ni), src }),
      source: source(ni),
      box,
      opacity: parseFloat(st.opacity || '1'),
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
          markup: sizeSvg(markup, geo.box.width - insets(st)[1] - insets(st)[3], geo.box.height - insets(st)[0] - insets(st)[2]), ...outOfFlow(st),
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
    if (st['object-fit'] === 'cover' && st['object-position'] !== '50% 50%') positions.set(img, st['object-position']);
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
    if (st.visibility && st.visibility !== 'visible') return null;
    const shown = input.controls.get(snap.backendId(ni));
    if (shown) {
      value = shown.text;
      st = { ...st, ...shown.style };
    }
    if (!value) return null;
    if (st['text-transform'] === 'uppercase') value = value.toUpperCase();
    else if (st['text-transform'] === 'lowercase') value = value.toLowerCase();
    if (/^password$/i.test(a.type || '') && !shown) value = '•'.repeat(value.length);
    warn('form-control', 'Form control text position is approximated', ni, 'info');
    const b = snap.bounds(li);
    // Chrome insets the text of a menu it draws itself.
    const own = tag === 'select' && st.appearance !== 'none' ? 4 : 0;
    const left = b.x + own + (px(st['border-left-width']) || 0) + (px(st['padding-left']) || 0);
    const right = b.x + b.width - (px(st['border-right-width']) || 0) - (px(st['padding-right']) || 0);
    const top = b.y + (px(st['border-top-width']) || 0) + (px(st['padding-top']) || 0);
    const bottom = b.y + b.height - (px(st['border-bottom-width']) || 0) - (px(st['padding-bottom']) || 0);
    const [asc, desc] = metricsFor(st);
    const run = runFor(st, { li, ownerNi: ni, style: st, decoration: ctx.decoration }, ni);
    if (shown) run.color = { ...run.color, a: run.color.a * shown.opacity };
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

  return { root, warnings, fontUses, runs: allRuns, stills, positions };
}

/** Intrinsic size of an SVG file: its px size, else the shape of its viewBox. */
export function svgSize(markup: string): { width?: number; height?: number; ratio?: number } {
  const root = /<svg\b[^>]*>/i.exec(markup)?.[0] ?? '';
  const attr = (n: string) => new RegExp(`\\s${n}\\s*=\\s*["']([^"']*)["']`, 'i').exec(root)?.[1].trim();
  const length = (n: string) => {
    const v = attr(n);
    return v && /^[\d.]+(px)?$/.test(v) ? parseFloat(v) : undefined;
  };
  const [, , vw, vh] = (attr('viewBox') || '').split(/[\s,]+/).map(Number);
  const [width, height] = [length('width'), length('height')];
  const ratio = width && height ? width / height : vw > 0 && vh > 0 ? vw / vh : undefined;
  return {
    ...(width || (height && ratio) ? { width: width || height! * ratio! } : {}),
    ...(height || (width && ratio) ? { height: height || width! / ratio! } : {}),
    ...(ratio ? { ratio } : {}),
  };
}

/** Set width/height on a fetched SVG file's root element. */
export function sizeSvg(markup: string, w: number, h: number): string {
  const own = svgSize(markup);
  const cleaned = markup.replace(/<\?xml[^>]*>/, '').replace(/<!DOCTYPE[^>]*>/i, '').trim();
  return cleaned.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
    let a = attrs.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, '');
    // Without a viewBox the drawing would keep its size inside the resized frame.
    if (!/\sviewBox\s*=/i.test(a) && own.width && own.height) a += ` viewBox="0 0 ${own.width} ${own.height}"`;
    if (!/xmlns=/.test(a)) a += ' xmlns="http://www.w3.org/2000/svg"';
    return `<svg${a} width="${w}" height="${h}">`;
  });
}
