/// <reference types="@figma/plugin-typings/plugin-api" />
/**
 * Turn a built frame into a fixed-size auto layout row or column, when one reproduces the layout.
 * Geometry decides (most rows and columns on the web are not flex); CSS picks between equal answers.
 */
import type { IRFrame, IRNode, LayoutHints } from '@iris/ir/types';

/** Largest shift auto layout may cause, in px. */
const TOLERANCE = 0.5;
/** Within this, a value counts as exact (Chrome lays out in 1/64 px steps). */
const EXACT = 0.1;

export type Rect = { x: number; y: number; width: number; height: number };
type Sides = [top: number, right: number, bottom: number, left: number];
type Align = 'MIN' | 'CENTER' | 'MAX';

export type Layout = {
  mode: 'HORIZONTAL' | 'VERTICAL';
  primary: Align | 'SPACE_BETWEEN';
  counter: Align;
  gap: number;
  /** Excludes strokes. */
  padding: Sides;
};

type Item = { at: number; size: number };
type Pads = [start: number, end: number];

const ALIGN: Record<string, Align> = { center: 'CENTER', 'flex-end': 'MAX', end: 'MAX', right: 'MAX' };

/** Largest distance between where auto layout would put the items and where they are. */
function shift(items: Item[], positions: number[]): number {
  return items.reduce((m, it, i) => Math.max(m, Math.abs(it.at - positions[i])), 0);
}

/** Space taken by padding on one axis: the CSS value first, then what is left around the items. */
function padOptions(items: Item[], size: number, strokes: Pads, css: Pads): { pad: Pads; fromCss: boolean }[] {
  const start = Math.min(...items.map((i) => i.at)) - strokes[0];
  const end = size - strokes[1] - Math.max(...items.map((i) => i.at + i.size));
  if (start < -TOLERANCE) return []; // Figma has no negative padding
  const room = size - strokes[0] - strokes[1];
  // A frame is never smaller than its padding, so end padding gives way.
  return [css, [Math.max(0, start), Math.max(0, end)] as Pads]
    .map(([s, e], i) => ({ pad: [s, Math.min(Math.max(0, e), room - s)] as Pads, fromCss: i === 0 }))
    .filter(({ pad: [s] }) => s >= 0 && s <= room);
}

function primaryAxis(items: Item[], size: number, strokes: Pads, css: Pads, cssGap: number, aligns: Layout['primary'][], tolerance: number) {
  const total = items.reduce((s, i) => s + i.size, 0);
  const last = items[items.length - 1];
  const measured = items.length > 1 ? (last.at - items[0].at - (total - last.size)) / (items.length - 1) : 0;
  if (measured < -TOLERANCE) return null; // overlapping
  const gaps = items.length > 1 ? [cssGap, Math.max(0, measured)] : [0];
  for (const align of aligns) {
    for (const { pad, fromCss } of padOptions(items, size, strokes, css)) {
      const room = size - strokes[0] - strokes[1] - pad[0] - pad[1];
      for (const gap of gaps) {
        const between = align === 'SPACE_BETWEEN';
        const free = room - total - (between ? 0 : gap * (items.length - 1));
        // Figma's layout versions disagree about overflowing content unless it is aligned to the start.
        if (align !== 'MIN' && free < -EXACT) continue;
        let at = strokes[0] + pad[0] + (align === 'CENTER' ? free / 2 : align === 'MAX' ? free : 0);
        const step = between ? free / (items.length - 1) : gap;
        const positions = items.map((i) => {
          const p = at;
          at += i.size + step;
          return p;
        });
        // Text is a little wider or narrower in Figma, so what CSS asks for need not match exactly.
        const limit = align !== 'MIN' && fromCss ? TOLERANCE : tolerance;
        if (shift(items, positions) <= limit) return { align, pad, gap: between ? 0 : gap };
      }
    }
  }
  return null;
}

function counterAxis(items: Item[], size: number, strokes: Pads, css: Pads, aligns: Align[], hinted: Align | undefined, tolerance: number) {
  for (const align of aligns) {
    for (const { pad, fromCss } of padOptions(items, size, strokes, css)) {
      const room = size - strokes[0] - strokes[1] - pad[0] - pad[1];
      if (align !== 'MIN' && items.some((i) => i.size > room + EXACT)) continue;
      const k = align === 'CENTER' ? 0.5 : align === 'MAX' ? 1 : 0;
      const positions = items.map((i) => strokes[0] + pad[0] + (room - i.size) * k);
      if (shift(items, positions) <= (align === hinted && fromCss ? TOLERANCE : tolerance)) return { align, pad };
    }
  }
  return null;
}

/**
 * The row or column that puts `items` (relative to the frame, in layer order) where they are, or null.
 * `cssPadding` is the CSS padding plus any border not drawn as a stroke.
 */
export function inferLayout(size: { width: number; height: number }, items: Rect[], strokes: Sides, cssPadding: Sides, hints: LayoutHints): Layout | null {
  if (items.length === 0) return null;
  const flex = /flex/.test(hints.display);
  const flexRow = flex && !/^column/.test(hints.flexDirection || 'row');
  const modes: Layout['mode'][] = flexRow ? ['HORIZONTAL', 'VERTICAL'] : ['VERTICAL', 'HORIZONTAL'];
  const [rowGap, columnGap] = hints.gap || [0, 0];
  // An exact answer on either axis beats an approximate one.
  for (const tolerance of [EXACT, TOLERANCE]) {
    for (const mode of modes) {
      const row = mode === 'HORIZONTAL';
      const xs = items.map((r) => ({ at: r.x, size: r.width }));
      const ys = items.map((r) => ({ at: r.y, size: r.height }));
      const horizontal = (s: Sides): Pads => [s[3], s[1]];
      const vertical = (s: Sides): Pads => [s[0], s[2]];
      const [main, cross] = row ? [horizontal, vertical] : [vertical, horizontal];

      const cssAxis = flex && row === flexRow;
      const justify = hints.justifyContent || '';
      const primaryAligns: Layout['primary'][] = ['MIN'];
      if (cssAxis && ALIGN[justify]) primaryAligns.unshift(ALIGN[justify]);
      if (cssAxis && justify === 'space-between' && items.length > 1) primaryAligns.unshift('SPACE_BETWEEN');
      const hinted = cssAxis ? ALIGN[hints.alignItems || ''] : undefined;
      const counterAligns: Align[] = hinted ? [hinted, 'MIN', 'CENTER', 'MAX'] : ['MIN', 'CENTER', 'MAX'];

      const p = primaryAxis(row ? xs : ys, row ? size.width : size.height, main(strokes), main(cssPadding), row ? columnGap : rowGap, primaryAligns, tolerance);
      const c = p && counterAxis(row ? ys : xs, row ? size.height : size.width, cross(strokes), cross(cssPadding), counterAligns, hinted, tolerance);
      if (!p || !c) continue;
      const [h, v] = row ? [p.pad, c.pad] : [c.pad, p.pad];
      return { mode, primary: p.align, counter: c.align, gap: p.gap, padding: [v[0], h[1], v[1], h[0]] };
    }
  }
  return null;
}

type Child = { ir: IRNode; node: FrameNode | TextNode };

/** Children outside the CSS flow, including a frame's own background images. */
function isAbsolute(ir: IRNode, parent: IRFrame): boolean {
  if (ir.type === 'image') return ir.source.selector === parent.source.selector;
  return ir.type === 'frame' && /absolute|fixed/.test(ir.layoutHints.position);
}

function restoreSize(node: FrameNode | TextNode, width: number, height: number) {
  if (node.width === width && node.height === height) return;
  const mode = node.type === 'TEXT' ? node.textAutoResize : null;
  node.resize(width, height);
  if (mode && node.type === 'TEXT') node.textAutoResize = mode;
}

/** Returns false, with everything where it was, when the frame cannot be a plain row or column. */
export function applyLayout(f: FrameNode, ir: IRFrame, children: Child[]): boolean {
  const flow = children.filter((c) => !isAbsolute(c.ir, ir));
  if (flow.some((c) => c.ir.transform)) return false; // Figma would lay out the rotated bounds
  const hasStroke = f.strokes.length > 0;
  const strokes: Sides = hasStroke ? [f.strokeTopWeight, f.strokeRightWeight, f.strokeBottomWeight, f.strokeLeftWeight] : [0, 0, 0, 0];
  const border = [ir.borders.top, ir.borders.right, ir.borders.bottom, ir.borders.left];
  const cssPadding = ir.layoutHints.padding.map((p, i) => p + border[i].width - strokes[i]) as Sides;
  const { width, height } = f;
  const before = children.map(({ ir: c, node }) => ({
    node, absolute: isAbsolute(c, ir), transform: node.relativeTransform, x: node.x, y: node.y, width: node.width, height: node.height,
  }));
  const layout = inferLayout({ width, height }, before.filter((b) => !b.absolute), strokes, cssPadding, ir.layoutHints);
  if (!layout) return false;

  const ok = (a: number, b: number) => Math.abs(a - b) <= TOLERANCE + 0.01; // Figma stores 32-bit floats
  try {
    f.layoutMode = layout.mode;
    f.primaryAxisSizingMode = 'FIXED';
    f.counterAxisSizingMode = 'FIXED';
    f.strokesIncludedInLayout = hasStroke;
    [f.paddingTop, f.paddingRight, f.paddingBottom, f.paddingLeft] = layout.padding;
    f.itemSpacing = layout.gap;
    f.primaryAxisAlignItems = layout.primary;
    f.counterAxisAlignItems = layout.counter;
    // Turning auto layout on hugs the content first.
    f.resize(width, height);
    for (const b of before) {
      if (!b.absolute) continue;
      b.node.layoutPositioning = 'ABSOLUTE';
      restoreSize(b.node, b.width, b.height);
      b.node.relativeTransform = b.transform;
    }
    // Trust Figma, not the prediction.
    if (
      ok(f.width, width) && ok(f.height, height) &&
      before.every((b) => ok(b.node.x, b.x) && ok(b.node.y, b.y) && ok(b.node.width, b.width) && ok(b.node.height, b.height))
    ) return true;
  } catch {
    // Fall through to the exact, absolute layout.
  }
  for (const b of before) if (b.absolute && f.layoutMode !== 'NONE') b.node.layoutPositioning = 'AUTO';
  f.layoutMode = 'NONE';
  restoreSize(f, width, height);
  for (const b of before) {
    restoreSize(b.node, b.width, b.height);
    b.node.relativeTransform = b.transform;
  }
  return false;
}
