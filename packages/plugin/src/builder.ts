/// <reference types="@figma/plugin-typings/plugin-api" />
/**
 * IR -> Figma nodes (frames, borders, radius, gradients, shadows, text with runs, SVG, images).
 * The Figma API is injected so the builder can run against a mock in tests.
 */
import type { Capture, IRFrame, IRImage, IRNode, IRSvg, IRText, Paint as IRPaint, RGBA, Side, Warning } from '@iris/ir/types';
import { fitText, pinLines } from './autofit';
import { isAbsolute, tryLayout, shrinks } from './autolayout';
import { fontKey, type FigmaFont } from './fonts';
import { gradientPaint, gradientWithin, shadowEffects } from './paints';

export type BuilderApi = Pick<PluginAPI, 'createFrame' | 'createText' | 'createNodeFromSvg' | 'loadFontAsync' | 'createImage' | 'base64Decode'>;

export type BuildOptions = {
  /** fontKey -> Figma font (from the font report). */
  fonts: Map<string, FigmaFont>;
  /** Canvas position of the root frame. */
  origin?: { x: number; y: number };
  onProgress?: (done: number, total: number) => void;
  /** Yield to the host after this many ms of work, so the UI can repaint. */
  sliceMs?: number;
  yieldFn?: () => Promise<void>;
  /** Adjust text that Figma lays out differently from the browser. */
  autoCorrect?: boolean;
  /** Use auto layout, and let text wrap to its frame, where that keeps every layer in place. */
  autoLayout?: boolean;
};

export type BuildResult = {
  root: FrameNode;
  created: number;
  failed: number;
  /** Frames turned into auto layout. */
  autoLayouts: number;
  warnings: Warning[];
  durationMs: number;
};

export const PLACEHOLDER_GRAY: RGB = { r: 0xd9 / 255, g: 0xd9 / 255, b: 0xd9 / 255 };
export const FALLBACK_FONT: FigmaFont = { family: 'Inter', style: 'Regular' };
export const PLUGIN_DATA_KEY = 'iris';

const solid = (c: RGBA): SolidPaint => ({ type: 'SOLID', color: { r: c.r, g: c.g, b: c.b }, opacity: c.a });
const minSize = (v: number) => (v >= 0.01 ? v : 0.01);
/** Figma hyperlinks accept web URLs only (file:, javascript:, data: are rejected). */
const LINKABLE = /^(https?:|mailto:)/i;

/**
 * Captured markup carries computed CSS values; Figma's SVG reader wants plain numbers. The root
 * opacity is set on the layer instead, so it is not applied twice.
 */
export function figmaSvg(markup: string): string {
  return markup
    .replace(/^<svg\b[^>]*>/, (root) => root.replace(/ opacity="[^"]*"/, ''))
    .replace(/ (stroke-width|stroke-dashoffset|stroke-dasharray|font-size|letter-spacing)="([^"]*)"/g, (_, k, v: string) => ` ${k}="${v.replace(/px/g, '')}"`);
}

const BLEND_MODES: Record<string, BlendMode> = {
  multiply: 'MULTIPLY', screen: 'SCREEN', overlay: 'OVERLAY', darken: 'DARKEN', lighten: 'LIGHTEN',
  'color-dodge': 'COLOR_DODGE', 'color-burn': 'COLOR_BURN', 'hard-light': 'HARD_LIGHT', 'soft-light': 'SOFT_LIGHT',
  difference: 'DIFFERENCE', exclusion: 'EXCLUSION', hue: 'HUE', saturation: 'SATURATION', color: 'COLOR',
  luminosity: 'LUMINOSITY', 'plus-lighter': 'LINEAR_DODGE',
};

const isRotation = ([a, b, c, d]: number[]) => Math.abs(a - d) < 1e-5 && Math.abs(b + c) < 1e-5 && Math.abs(a * a + b * b - 1) < 1e-4;

/** Figma layers cannot be scaled by a matrix: fold a plain scale into the box (children are already scaled). */
function unscale(ir: IRNode): IRNode {
  const t = ir.transform;
  if (!t || isRotation(t)) return ir;
  const [a, b, c, d, e, f] = t;
  if (Math.abs(b) > 1e-9 || Math.abs(c) > 1e-9 || a <= 0 || d <= 0) return ir;
  const o = ir.transformOrigin || { x: ir.box.width / 2, y: ir.box.height / 2 };
  const box = { x: ir.box.x + o.x * (1 - a) + e, y: ir.box.y + o.y * (1 - d) + f, width: ir.box.width * a, height: ir.box.height * d };
  return { ...ir, box, transform: undefined };
}

function countNodes(n: IRNode): number {
  return 1 + (n.type === 'frame' ? n.children.reduce((s, c) => s + countNodes(c), 0) : 0);
}

export async function buildCapture(api: BuilderApi, capture: Capture, opts: BuildOptions): Promise<BuildResult> {
  const t0 = Date.now();
  const warnings: Warning[] = [];
  const seen = new Set<string>();
  const total = countNodes(capture.root);
  const sliceMs = opts.sliceMs ?? 32;
  let sliceStart = Date.now();
  const yieldFn = opts.yieldFn ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
  let done = 0;
  let created = 0;
  let failed = 0;
  let autoLayouts = 0;
  /** Node being built; removed if building it throws partway. */
  let current: SceneNode | null = null;

  const warn = (code: string, message: string, node: IRNode, severity: Warning['severity'] = 'warning') => {
    const k = `${code}|${node.source.selector}`;
    if (seen.has(k)) return;
    seen.add(k);
    warnings.push({ code, message, selector: node.source.selector, severity });
  };

  // Load every font once, before any text is set. Fonts that fail to load fall back to Inter.
  const fonts = new Map(opts.fonts);
  const loaded = new Set<string>();
  const fk = (f: FigmaFont) => `${f.family}|${f.style}`;
  const toLoad = new Map<string, FigmaFont>([[fk(FALLBACK_FONT), FALLBACK_FONT]]);
  for (const f of fonts.values()) toLoad.set(fk(f), f);
  await Promise.all(
    [...toLoad.values()].map(async (f) => {
      try {
        await api.loadFontAsync(f);
        loaded.add(fk(f));
      } catch {
        warnings.push({ code: 'font-load-failed', message: `Could not load ${f.family} ${f.style}; using Inter Regular`, selector: f.family, severity: 'warning' });
      }
    }),
  );
  const figmaFont = (ref: IRText['runs'][number]['font']): FigmaFont => {
    const f = fonts.get(fontKey(ref));
    return f && loaded.has(fk(f)) ? f : FALLBACK_FONT;
  };

  async function tick() {
    done++;
    // By time, not node count: one text or SVG layer can cost as much as hundreds of frames.
    if (Date.now() - sliceStart >= sliceMs) {
      opts.onProgress?.(done, total);
      await yieldFn();
      sliceStart = Date.now();
    }
  }

  function tag(node: SceneNode, ir: IRNode) {
    node.setPluginData(PLUGIN_DATA_KEY, JSON.stringify({ id: ir.id, selector: ir.source.selector, tag: ir.source.tag }));
  }

  // ------------------------------------------------------------------ paints

  function fillsOf(ir: IRFrame): Paint[] {
    const out: Paint[] = [];
    for (const p of ir.fills as IRPaint[]) {
      if (p.type === 'solid') out.push(solid(p.color));
      // Figma rejects a gradient on a box with no area, where it would not show anyway.
      else if (ir.box.width > 0 && ir.box.height > 0) out.push(gradientPaint(p, ir.box.width, ir.box.height));
    }
    return out;
  }

  function applyBorders(f: FrameNode, ir: IRFrame) {
    const sides: [keyof IRFrame['borders'], Side][] = (['top', 'right', 'bottom', 'left'] as const).map((s) => [s, ir.borders[s]]);
    const visible = sides.filter(([, s]) => s.width > 0 && s.style !== 'none' && s.style !== 'hidden' && s.color.a > 0);
    if (visible.length === 0) {
      f.strokes = [];
      return;
    }
    // Figma has one stroke paint per node: use the colour covering the most border length.
    const lengthOf = (side: string) => (side === 'top' || side === 'bottom' ? ir.box.width : ir.box.height);
    const byColor = new Map<string, { c: RGBA; len: number }>();
    for (const [name, s] of visible) {
      const k = `${s.color.r},${s.color.g},${s.color.b},${s.color.a}`;
      const e = byColor.get(k) || { c: s.color, len: 0 };
      e.len += lengthOf(name) * s.width;
      byColor.set(k, e);
    }
    const main = [...byColor.values()].sort((a, b) => b.len - a.len)[0];
    if (byColor.size > 1) warn('border-colors', 'Sides have different colours; Figma supports one stroke colour per layer', ir);
    f.strokes = [solid(main.c)];
    f.strokeAlign = 'INSIDE';
    const w = (s: Side) => (s.width > 0 && s.style !== 'none' && s.style !== 'hidden' && s.color.a > 0 ? s.width : 0);
    f.strokeTopWeight = w(ir.borders.top);
    f.strokeRightWeight = w(ir.borders.right);
    f.strokeBottomWeight = w(ir.borders.bottom);
    f.strokeLeftWeight = w(ir.borders.left);
    const style = visible[0][1].style;
    const width = Math.max(...visible.map(([, s]) => s.width));
    if (style === 'dashed') f.dashPattern = [width * 3, width * 3];
    else if (style === 'dotted') f.dashPattern = [width, width];
  }

  /** True when clipping the frame to its box would hide nothing. */
  function fitsInside(ir: IRFrame, box = ir.box): boolean {
    const e = 0.5;
    return ir.children.every((c) => {
      const b = c.box;
      if (b.x < box.x - e || b.y < box.y - e || b.x + b.width > box.x + box.width + e || b.y + b.height > box.y + box.height + e) return false;
      if (c.type === 'frame') return !c.shadows.some((s) => !s.inset) && fitsInside(c, box);
      return c.type !== 'text' || c.textShadows.length === 0;
    });
  }

  function applyEffects(f: FrameNode, ir: IRFrame) {
    const effects: Effect[] = [];
    if (ir.shadows.length) {
      const filled = ir.fills.length > 0;
      // A box with no background gets an invisible white fill to carry its shadow.
      if (!filled) f.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 }, opacity: 0 }];
      // Figma accepts spread only on a clipping frame with a visible fill.
      let withSpread = false;
      if (ir.shadows.some((s) => s.spread !== 0)) {
        withSpread = filled && (ir.clip || fitsInside(ir));
        if (withSpread) f.clipsContent = true;
        else warn('shadow-spread', 'Shadow spread needs a filled layer that can clip its content; spread dropped', ir);
      }
      effects.push(...shadowEffects(ir.shadows, withSpread));
    }
    // CSS blur() takes a standard deviation; Figma's radius is twice that, as for box-shadow.
    if (ir.backdropBlur !== undefined) effects.push({ type: 'BACKGROUND_BLUR', blurType: 'NORMAL', radius: ir.backdropBlur * 2, visible: true });
    if (effects.length) f.effects = effects;
  }

  function applyRadius(f: FrameNode, r: [number, number, number, number]) {
    f.topLeftRadius = r[0];
    f.topRightRadius = r[1];
    f.bottomRightRadius = r[2];
    f.bottomLeftRadius = r[3];
  }

  function place(node: SceneNode & { resize(w: number, h: number): void }, ir: IRNode, parentAbs: { x: number; y: number }) {
    node.resize(minSize(ir.box.width), minSize(ir.box.height));
    node.x = ir.box.x - parentAbs.x;
    node.y = ir.box.y - parentAbs.y;
  }

  // ------------------------------------------------------------------ nodes

  function makePlaceholder(ir: IRImage | IRSvg, parent: FrameNode | null, parentAbs: { x: number; y: number }, why?: string): FrameNode {
    const f = api.createFrame();
    current = f;
    parent?.appendChild(f);
    f.name = ir.name;
    place(f, ir, parentAbs);
    f.fills = [{ type: 'SOLID', color: PLACEHOLDER_GRAY }];
    f.strokes = [];
    f.clipsContent = false;
    f.opacity = ir.opacity;
    if (ir.type === 'image') {
      applyRadius(f, ir.radius);
      f.setPluginData('src', ir.src);
      f.setPluginData('objectFit', ir.objectFit);
      if (ir.alt) f.setPluginData('alt', ir.alt);
    } else {
      f.setPluginData('svg', ir.markup);
    }
    if (why) f.setPluginData('placeholderReason', why);
    tag(f, ir);
    return f;
  }

  const hashes = new Map<string, string>();

  function imagePaint(ir: IRImage, hash: string): ImagePaint {
    const base = { type: 'IMAGE' as const, imageHash: hash };
    if (ir.crop) return { ...base, scaleMode: 'CROP', imageTransform: [[ir.crop.width, 0, ir.crop.x], [0, ir.crop.height, ir.crop.y]] };
    if (ir.tile) return { ...base, scaleMode: 'TILE', scalingFactor: ir.tile / capture.assets![ir.src].width };
    const fit = ir.objectFit;
    if (fit === 'contain') return { ...base, scaleMode: 'FIT' };
    if (fit === 'cover') return { ...base, scaleMode: 'FILL' };
    // Stretch to the box: the whole image mapped onto the whole layer.
    if (fit === 'fill' || fit === '100% 100%') return { ...base, scaleMode: 'CROP', imageTransform: [[1, 0, 0], [0, 1, 0]] };
    // CSS default for backgrounds: natural size, repeated.
    if (fit === 'auto' || fit === 'auto auto') return { ...base, scaleMode: 'TILE', scalingFactor: 1 };
    warn('image-fit', `Image sizing "${fit}" is approximated as "cover"`, ir, 'info');
    return { ...base, scaleMode: 'FILL' };
  }

  function makeImage(ir: IRImage, parent: FrameNode | null, parentAbs: { x: number; y: number }): FrameNode {
    const asset = capture.assets?.[ir.src];
    const f = makePlaceholder(ir, parent, parentAbs);
    if (!asset) return f;
    try {
      let hash = hashes.get(ir.src);
      if (!hash) hashes.set(ir.src, (hash = api.createImage(api.base64Decode(asset.data)).hash));
      f.fills = [imagePaint(ir, hash)];
    } catch (e) {
      warn('image-failed', `Figma could not read this image; placeholder used (${(e as Error)?.message || e})`, ir);
    }
    return f;
  }

  function makeSvg(ir: IRSvg, parent: FrameNode | null, parentAbs: { x: number; y: number }): FrameNode {
    let f: FrameNode;
    try {
      f = api.createNodeFromSvg(figmaSvg(ir.markup));
    } catch (e) {
      warn('svg-failed', `Figma could not read this SVG; placeholder used (${(e as Error)?.message || e})`, ir);
      return makePlaceholder(ir, parent, parentAbs, 'svg-failed');
    }
    current = f;
    parent?.appendChild(f);
    f.name = ir.name;
    // The markup carries the box size, so a resize is rarely needed.
    if (Math.abs(f.width - ir.box.width) > 0.01 || Math.abs(f.height - ir.box.height) > 0.01) f.resize(minSize(ir.box.width), minSize(ir.box.height));
    f.x = ir.box.x - parentAbs.x;
    f.y = ir.box.y - parentAbs.y;
    f.opacity = ir.opacity;
    f.setPluginData('svg', ir.markup);
    tag(f, ir);
    return f;
  }

  function makeFrame(ir: IRFrame, parent: FrameNode | null, parentAbs: { x: number; y: number }): FrameNode {
    const f = api.createFrame();
    current = f;
    parent?.appendChild(f);
    f.name = ir.name;
    place(f, ir, parentAbs);
    f.fills = fillsOf(ir);
    applyBorders(f, ir);
    applyRadius(f, ir.radius);
    f.clipsContent = ir.clip;
    f.opacity = ir.opacity;
    applyEffects(f, ir);
    tag(f, ir);
    return f;
  }

  function lineHeightAt(ir: IRText, start: number, end: number): number {
    let lh = 0;
    for (const r of ir.runs) if (r.start < end && r.end > start) lh = Math.max(lh, r.lineHeight);
    return lh || ir.runs[0].lineHeight;
  }

  /** Content width of a block with only this text in its flow, so the text can wrap to it. */
  function wrapWidth(ir: IRText, box: IRFrame | null, grandparent: IRFrame | null): number | null {
    if (!opts.autoLayout || !box || box.children.some((c) => c !== ir && !isAbsolute(c, box)) || shrinks(box, grandparent)) return null;
    const { display, padding } = box.layoutHints;
    if (!/^(block|inline-block|list-item|table-cell|flow-root)$/.test(display)) return null;
    const left = box.box.x + box.borders.left.width + padding[3];
    const width = box.box.x + box.box.width - box.borders.right.width - padding[1] - left;
    return ir.box.x >= left - 0.1 && ir.box.x + ir.box.width <= left + width + 0.1 ? width : null;
  }

  function makeText(ir: IRText, parent: FrameNode | null, parentAbs: { x: number; y: number }, box: IRFrame | null, grandparent: IRFrame | null): TextNode {
    const t = layOutText(ir, parent, parentAbs, box, grandparent);
    const bg = ir.background;
    if (!bg) return t;
    // The background spans its element; the text layer has its own box, known only now.
    const at = { x: t.x + parentAbs.x, y: t.y + parentAbs.y, width: t.width, height: t.height };
    const paints = bg.paints.map((p) => (p.type === 'solid' ? solid(p.color) : gradientWithin(p, bg.box, at)));
    for (const r of ir.runs) {
      if (r.end > r.start && r.color.a < 1) t.setRangeFills(r.start, r.end, r.color.a > 0 ? [...paints, solid(r.color)] : paints);
    }
    return t;
  }

  function layOutText(ir: IRText, parent: FrameNode | null, parentAbs: { x: number; y: number }, box: IRFrame | null, grandparent: IRFrame | null): TextNode {
    const t = api.createText();
    current = t;
    parent?.appendChild(t);
    t.fontName = figmaFont(ir.runs[0].font);
    const pinned = opts.autoCorrect ? pinLines(ir) : null;
    const write = (characters: string) => {
      t.characters = characters;
      for (const r of ir.runs) {
        if (r.end <= r.start) continue;
        t.setRangeFontName(r.start, r.end, figmaFont(r.font));
        t.setRangeFontSize(r.start, r.end, r.fontSize);
        t.setRangeLineHeight(r.start, r.end, { unit: 'PIXELS', value: r.lineHeight });
        t.setRangeLetterSpacing(r.start, r.end, { unit: 'PIXELS', value: r.letterSpacing });
        t.setRangeFills(r.start, r.end, [solid(r.color)]);
        t.setRangeTextDecoration(r.start, r.end, r.decoration);
        if (r.href) {
          if (!LINKABLE.test(r.href)) warn('link-skipped', `Link "${r.href}" is not a web URL; kept as plain text`, ir, 'info');
          else {
            try {
              t.setRangeHyperlink(r.start, r.end, { type: 'URL', value: r.href });
            } catch {
              warn('link-skipped', `Figma rejected link "${r.href}"; kept as plain text`, ir, 'info');
            }
          }
        }
      }
    };
    const wrap = wrapWidth(ir, box, grandparent);
    write(wrap === null && pinned !== null ? pinned : ir.characters);
    t.textAlignHorizontal = ir.align;
    t.textAlignVertical = 'TOP';
    t.name = ir.name;
    t.opacity = ir.opacity;
    if (ir.textShadows.length) t.effects = shadowEffects(ir.textShadows, false);

    // Width: browser line boxes. A single line grows freely (never wraps); several lines use the
    // captured width so Figma wraps at the same width. Phase 3 corrects any line that still differs.
    const first = ir.lines[0];
    const lh = lineHeightAt(ir, first.start, first.end);
    const top = first.y - (lh - first.height) / 2 - parentAbs.y;
    if (wrap !== null) {
      t.resize(minSize(wrap), minSize(ir.box.height));
      t.textAutoResize = 'HEIGHT';
      const want = ir.lines.reduce((s, l) => s + lineHeightAt(ir, l.start, l.end), 0);
      if (Math.abs(t.height - want) < lh / 2) {
        t.x = box!.box.x + box!.borders.left.width + box!.layoutHints.padding[3] - parentAbs.x;
        t.y = top;
        tag(t, ir);
        return t;
      }
      if (pinned !== null) write(pinned);
    }
    const singleLine = ir.lines.length === 1 && !ir.characters.includes('\n');
    if ((singleLine || pinned !== null) && ir.align !== 'JUSTIFIED') {
      t.textAutoResize = 'WIDTH_AND_HEIGHT';
      const w = t.width;
      const left = ir.align === 'CENTER' ? ir.box.x + (ir.box.width - w) / 2 : ir.align === 'RIGHT' ? ir.box.x + ir.box.width - w : ir.box.x;
      t.x = left - parentAbs.x;
    } else {
      t.resize(minSize(ir.box.width), minSize(ir.box.height));
      t.textAutoResize = 'HEIGHT';
      t.x = ir.box.x - parentAbs.x;
    }
    // Vertical: Figma centres glyphs in each line's line-height, like CSS half-leading, so the node
    // top is the first line box top: content top minus half the leading.
    t.y = top;
    if (opts.autoCorrect && !fitText(t, ir)) warn('text-wrap', 'Text still lays out differently from the browser (check the font)', ir);
    tag(t, ir);
    return t;
  }

  /** Rotation and blend mode, for any layer built from an element. */
  function applyLook(f: FrameNode, ir: IRNode, parentAbs: { x: number; y: number }) {
    if (ir.blendMode) {
      const mode = BLEND_MODES[ir.blendMode];
      if (mode) f.blendMode = mode;
      else warn('blend-unsupported', `Blend mode "${ir.blendMode}" has no Figma equivalent`, ir);
    }
    // As for backdrop blur, Figma's radius is twice the standard deviation.
    if (ir.blur) f.effects = [...f.effects, { type: 'LAYER_BLUR', blurType: 'NORMAL', radius: ir.blur * 2, visible: true }];
    if (!ir.transform) return;
    const [a, b, c, d, e, g] = ir.transform;
    if (!isRotation(ir.transform)) {
      warn('transform-unsupported', 'Only rotation and scale are supported; shown untransformed', ir);
      return;
    }
    const o = ir.transformOrigin || { x: ir.box.width / 2, y: ir.box.height / 2 };
    // Where the top-left corner lands when rotating about the origin.
    f.relativeTransform = [
      [a, c, ir.box.x - parentAbs.x + o.x - (a * o.x + c * o.y) + e],
      [b, d, ir.box.y - parentAbs.y + o.y - (b * o.x + d * o.y) + g],
    ];
  }

  async function build(input: IRNode, parent: FrameNode | null, parentAbs: { x: number; y: number }, parentIr: IRFrame | null = null, grandparent: IRFrame | null = null): Promise<SceneNode | null> {
    const ir = unscale(input);
    let node: SceneNode | null = null;
    current = null;
    try {
      // Each node is appended to its parent right after creation, so x/y are parent-relative.
      if (ir.type === 'frame') node = makeFrame(ir, parent, parentAbs);
      else if (ir.type === 'text') node = makeText(ir, parent, parentAbs, parentIr, grandparent);
      else if (ir.type === 'image') node = makeImage(ir, parent, parentAbs);
      else node = makeSvg(ir, parent, parentAbs);
      if (ir.type !== 'text') applyLook(node as FrameNode, ir, parentAbs);
      created++;
    } catch (e) {
      failed++;
      warnings.push({
        code: 'build-failed',
        message: `Could not build ${ir.type} "${ir.name}": ${(e as Error)?.message || e}`,
        selector: ir.source.selector,
        severity: 'error',
      });
      (node ?? current)?.remove();
      node = null;
    }
    await tick();
    if (node && ir.type === 'frame') {
      const f = node as FrameNode;
      const children: Parameters<typeof tryLayout>[3] = [];
      for (const c of ir.children) {
        const child = await build(c, f, { x: ir.box.x, y: ir.box.y }, ir, parentIr);
        if (child) children.push({ ir: c, node: child as FrameNode | TextNode });
      }
      const layoutFailed = (e: unknown) => warn('layout-failed', `Auto layout failed; layers keep their exact positions (${(e as Error)?.message || e})`, ir);
      // After the children: their final size decides the layout. A missing child would leave a hole.
      if (opts.autoLayout && children.length === ir.children.length && tryLayout(() => api.createFrame(), f, ir, children, parentIr, layoutFailed)) autoLayouts++;
    } else if (!node && ir.type === 'frame') {
      // Children of a failed frame are skipped, but still count towards progress.
      done += countNodes(ir) - 1;
    }
    return node;
  }

  const origin = opts.origin ?? { x: 0, y: 0 };
  const rootIr = capture.root;
  if (rootIr.type !== 'frame') throw new Error('Capture root must be a frame');
  // Root sits at `origin` on the canvas; children are relative to the root's page box.
  const root = (await build(rootIr, null, { x: rootIr.box.x - origin.x, y: rootIr.box.y - origin.y })) as FrameNode | null;
  if (!root) throw new Error('Could not create the root frame');
  root.name = `${capture.title || rootIr.name} · ${capture.viewport.width}px`;
  root.setPluginData('capture', JSON.stringify({ url: capture.url, capturedAt: capture.capturedAt, mode: capture.mode, viewport: capture.viewport }));
  opts.onProgress?.(total, total);
  return { root, created, failed, autoLayouts, warnings, durationMs: Date.now() - t0 };
}
