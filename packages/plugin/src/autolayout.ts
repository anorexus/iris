/// <reference types="@figma/plugin-typings/plugin-api" />
/**
 * Turn a built frame into auto layout (row, column, wrapped row, grid, or nested rows and columns)
 * when that reproduces the layout, and let it hug its content and its children fill it as on the page.
 * Geometry decides (most rows and columns on the web are not flex); CSS picks between equal answers.
 */
import type { IRFrame, IRNode, LayoutHints } from '@iris/ir/types';

/** Largest shift auto layout may cause, in px. */
const TOLERANCE = 0.5;
/** Within this, a value counts as exact (Chrome lays out in 1/64 px steps). */
const EXACT = 0.1;
/** Space beyond the CSS padding up to this size is a margin; more is free space. */
const MARGIN = 48;
/** Text may be this much off in Figma: its width in a frame that hugs it, or its place on a line. */
const SLACK = 1;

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
  const room = size - strokes[0] - strokes[1];
  // Figma has no negative padding, and a frame is never smaller than its padding: end padding gives way.
  return [css, [Math.max(0, start), Math.max(0, end)] as Pads]
    .map(([s, e], i) => ({ pad: [s, Math.min(Math.max(0, e), room - s)] as Pads, fromCss: i === 0 }))
    .filter(({ pad: [s] }) => s >= 0 && s <= room);
}

function primaryAxis(items: Item[], size: number, strokes: Pads, css: Pads, cssGap: number, aligns: Layout['primary'][], cssBetween: boolean, tolerance: number) {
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
        if ((align === 'MAX' || align === 'SPACE_BETWEEN') && free < -EXACT) continue;
        let at = strokes[0] + pad[0] + (align === 'CENTER' ? free / 2 : align === 'MAX' ? free : 0);
        const step = between ? free / (items.length - 1) : gap;
        const positions = items.map((i) => {
          const p = at;
          at += i.size + step;
          return p;
        });
        // A wide gap CSS did not ask for is free space, if the ends touch the padding.
        if (between && !cssBetween && !fromCss) continue;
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
      if (align === 'MAX' && items.some((i) => i.size > room + EXACT)) continue;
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
 * `prefer` aligns across a column when CSS does not say (centred text, a centred container).
 */
export function inferLayout(size: { width: number; height: number }, items: Rect[], strokes: Sides, cssPadding: Sides, hints: LayoutHints, prefer?: Align): Layout | null {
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
      // A line of text taller than its frame sticks out on both sides.
      if (items.length === 1 && !row) primaryAligns.push('CENTER');
      const cssBetween = cssAxis && justify === 'space-between' && items.length > 1;
      const wide = row && items.length > 1 && items[1].x - items[0].x - items[0].width > Math.max(MARGIN, columnGap + TOLERANCE);
      if (cssBetween || wide) primaryAligns.unshift('SPACE_BETWEEN');
      let hinted = cssAxis ? ALIGN[hints.alignItems || ''] : undefined;
      if (!row && !flex) {
        const free = Math.min(...items.map((r) => r.x)) - strokes[3] - cssPadding[3];
        hinted = prefer ?? (free > MARGIN ? 'CENTER' : undefined);
      }
      const counterAligns: Align[] = hinted ? [hinted, 'MIN', 'CENTER', 'MAX'] : ['MIN', 'CENTER', 'MAX'];

      const p = primaryAxis(row ? xs : ys, row ? size.width : size.height, main(strokes), main(cssPadding), row ? columnGap : rowGap, primaryAligns, cssBetween, tolerance);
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
export function isAbsolute(ir: IRNode, parent: IRFrame): boolean {
  if (ir.type === 'image' && ir.source.selector === parent.source.selector) return true;
  return /absolute|fixed/.test((ir.type === 'frame' ? ir.layoutHints.position : ir.type === 'text' ? '' : ir.position) || '');
}

function restoreSize(node: FrameNode | TextNode, width: number, height: number) {
  if (node.width === width && node.height === height) return;
  const mode = node.type === 'TEXT' ? node.textAutoResize : null;
  node.resize(width, height);
  if (mode && node.type === 'TEXT') node.textAutoResize = mode;
}

/** True when the browser broke the text to fit, not only at its own line breaks. */
const softWraps = (ir: IRNode) => ir.type === 'text' && ir.lines.length > ir.characters.split('\n').length;

/** True when CSS sizes the frame's width from its content. */
export function shrinks(ir: IRFrame, parent: IRFrame | null): boolean {
  // Text that had to wrap did not decide how wide its frame is.
  const flow = ir.children.filter((c) => !isAbsolute(c, ir));
  if (flow.length === 1 && softWraps(flow[0])) return false;
  const { display, position, flexGrow } = ir.layoutHints;
  if (/^inline/.test(display) || /absolute|fixed/.test(position)) return true;
  if (!parent || !/flex/.test(parent.layoutHints.display)) return false;
  const { flexDirection, alignItems } = parent.layoutHints;
  if (/^column/.test(flexDirection || 'row')) return !/^(normal|stretch)?$/.test(alignItems || '');
  return !flexGrow;
}

type Axis = 'Horizontal' | 'Vertical';
const sizeOf = (r: { width: number; height: number }, axis: Axis) => (axis === 'Horizontal' ? r.width : r.height);
const near = (a: number, b: number, by = EXACT) => Math.abs(a - b) <= by;

/** Layer types that can be stretched sideways without looking different. */
const stretchable = (c: Child) => c.ir.type !== 'svg' && !(c.node.type === 'TEXT' && c.node.textAutoResize !== 'HEIGHT');

function fillWidth(c: Child) {
  const max = maxWidthOf(c);
  if (c.node.minWidth !== null) c.node.minWidth = null;
  if (max !== undefined) c.node.maxWidth = max;
  c.node.layoutSizingHorizontal = 'FILL';
}

/** Let the frame hug `content` along one axis if that keeps its size, or with its size as the minimum. */
function hug(f: FrameNode, ir: IRFrame, axis: Axis, content: number, align: Layout['primary'], strokes: Sides, margins: boolean): void {
  const [start, end, s, e] = axis === 'Horizontal' ? (['paddingLeft', 'paddingRight', 3, 1] as const) : (['paddingTop', 'paddingBottom', 0, 2] as const);
  if (align === 'SPACE_BETWEEN') return;
  const size = sizeOf(f, axis);
  const free = size - strokes[s] - strokes[e] - f[start] - f[end] - content;
  const [ds, de] = align === 'CENTER' ? [free / 2, free / 2] : align === 'MAX' ? [free, 0] : [0, free];
  if (Math.abs(free) <= (margins && free > 0 ? MARGIN : SLACK) && f[start] + ds >= 0 && f[end] + de >= 0) {
    f[start] += ds;
    f[end] += de;
  } else if (free > 0 && !ir.clip && (axis === 'Vertical' || align === 'CENTER' || ir.source.tag === 'button')) {
    // Taller than its content, or a button wider than its label: never smaller, but free to grow.
    if (axis === 'Vertical') f.minHeight = size;
    else f.minWidth = size;
  } else return;
  if (axis === 'Horizontal') f.layoutSizingHorizontal = 'HUG';
  else f.layoutSizingVertical = 'HUG';
}

/** Hug and fill, set only where the current sizes come out the same. Sizes that do not fit stay fixed. */
function sizeStack(f: FrameNode, ir: IRFrame, parent: IRFrame | null, flow: Child[], layout: Layout, strokes: Sides) {
  const flex = /flex/.test(ir.layoutHints.display);
  const css = ir.layoutHints.padding;
  for (const axis of ['Horizontal', 'Vertical'] as const) {
    const [start, end, s, e] = axis === 'Horizontal' ? (['paddingLeft', 'paddingRight', 3, 1] as const) : (['paddingTop', 'paddingBottom', 0, 2] as const);
    const primary = (layout.mode === 'HORIZONTAL') === (axis === 'Horizontal');
    const room = sizeOf(f, axis) - strokes[s] - strokes[e] - f[start] - f[end];
    const sizes = flow.map((c) => sizeOf(c.node, axis));
    const gaps = primary ? layout.gap * (flow.length - 1) : 0;

    let fill: Child[] = [];
    if (primary && flex) {
      // Growing children share what the others leave; Figma can only share it equally.
      const grow = flow.filter((c) => c.ir.type === 'frame' && c.ir.layoutHints.flexGrow);
      const rest = flow.reduce((t, c, i) => (grow.includes(c) ? t : t + sizes[i]), 0);
      const share = (room - gaps - rest) / grow.length;
      // A child that hugs its own height did not grow.
      const grew = axis === 'Horizontal' || grow.some((c) => c.node.layoutSizingVertical !== 'HUG' || c.node.minHeight !== null);
      if (grew && grow.every((c) => near(sizeOf(c.node, axis), share))) fill = grow;
    } else if (!primary && axis === 'Horizontal' && f[start] - css[3] <= MARGIN && f[end] - css[1] <= MARGIN) {
      fill = flow.filter((c) => {
        const max = maxWidthOf(c);
        return stretchable(c) && (near(c.node.width, room) || (max !== undefined && near(c.node.width, max) && max < room));
      });
    }

    const mayHug = axis === 'Vertical' ? !(primary && fill.length) : parent !== null && (fill.length === 0 || shrinks(ir, parent));
    if (mayHug) {
      const content = primary ? sizes.reduce((t, v) => t + v, gaps) : Math.max(...sizes);
      // The last child's margin sits below a column.
      hug(f, ir, axis, content, primary ? layout.primary : layout.counter, strokes, primary && axis === 'Vertical' && layout.primary === 'MIN');
      if ((axis === 'Horizontal' ? f.layoutSizingHorizontal : f.layoutSizingVertical) === 'HUG') continue;
    }
    for (const c of fill) {
      if (axis === 'Horizontal') fillWidth(c);
      else {
        if (c.node.minHeight !== null) c.node.minHeight = null;
        c.node.layoutSizingVertical = 'FILL';
      }
    }
  }
}

function maxWidthOf(c: Child): number | undefined {
  const max = c.ir.type === 'frame' ? c.ir.layoutHints.maxWidth : undefined;
  return max !== undefined && max > 0 && max >= c.node.width - EXACT ? max : undefined;
}

// ---------------------------------------------------------------- wrapped rows

export type Wrap = { primary: Align; counter: Align; gap: number; lineGap: number; padding: Sides; lines: number[] };

/** Several lines of items that Figma would break in the same places, or null. */
export function inferWrap(size: { width: number; height: number }, items: Rect[], strokes: Sides, cssPadding: Sides, hints: LayoutHints): Wrap | null {
  const lines: Rect[][] = [];
  items.forEach((r, i) => {
    const prev = items[i - 1];
    if (!prev || r.x < prev.x + prev.width - TOLERANCE) lines.push([]);
    lines[lines.length - 1].push(r);
  });
  const long = lines.find((l) => l.length > 1);
  if (lines.length < 2 || !long) return null;
  const css = /flex|grid/.test(hints.display) ? hints.gap || [0, 0] : [0, 0];
  const spaced = (gap: number, l: Rect[]) => l.reduce((t, r) => t + r.width, gap * (l.length - 1));
  const heights = lines.map((l) => Math.max(...l.map((r) => r.height)));
  const flex = /flex/.test(hints.display);
  const primary: Align[] = [(flex && ALIGN[hints.justifyContent || '']) || 'MIN', 'MIN', 'CENTER'];
  const counter: Align[] = [(flex && ALIGN[hints.alignItems || '']) || 'MIN', 'MIN', 'CENTER', 'MAX'];
  const factor = (a: Align) => (a === 'CENTER' ? 0.5 : a === 'MAX' ? 1 : 0);

  for (const gap of [css[1], Math.max(0, long[1].x - long[0].x - long[0].width)]) {
    const widest = Math.max(...lines.map((l) => spaced(gap, l)));
    // Each line's first item must not fit on the line before.
    const limit = Math.min(...lines.slice(1).map((l, i) => spaced(gap, lines[i]) + gap + l[0].width));
    const left = cssPadding[3] >= 0 ? cssPadding[3] : 0;
    const available = size.width - strokes[3] - strokes[1] - left;
    let right = Math.max(0, cssPadding[1]);
    if (available - right >= limit - 0.01) right = available - widest;
    const room = available - right;
    if (right < 0 || room < widest - 0.02) continue;
    for (const p of primary) {
      for (const c of counter) {
        const tops = lines.map((l, i) => l[0].y - (heights[i] - l[0].height) * factor(c));
        const lineGap = near(tops[1] - tops[0] - heights[0], css[0], TOLERANCE) ? css[0] : tops[1] - tops[0] - heights[0];
        const top = tops[0] - strokes[0];
        if (lineGap < 0 || top < -TOLERANCE) continue;
        let y = tops[0];
        const fits = lines.every((l, i) => {
          let x = strokes[3] + left + (room - spaced(gap, l)) * factor(p);
          const ok = l.every((r) => {
            const good = near(r.x, x, TOLERANCE) && near(r.y, y + (heights[i] - r.height) * factor(c), TOLERANCE);
            x += r.width + gap;
            return good;
          });
          y += heights[i] + lineGap;
          return ok;
        });
        if (!fits) continue;
        const used = size.height - strokes[0] - strokes[2] - Math.max(0, top);
        if (used < 0) continue;
        return { primary: p, counter: c, gap, lineGap, padding: [Math.max(0, top), right, Math.min(Math.max(0, cssPadding[2]), used), left], lines: heights };
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------- grids

type Cell = { row: number; column: number; rowSpan: number; columnSpan: number; h: Align; v: Align; fill: boolean };
export type Grid = { columns: number[]; rows: number[]; gap: [row: number, column: number]; padding: Sides; cells: Cell[]; flexible: boolean[]; hugRow: boolean[] };

/** The track range an item sits in, and how it is aligned there. */
function span(at: number, size: number, tracks: number[], gap: number, origin: number): { from: number; count: number; align: Align; fill: boolean } | null {
  const starts: number[] = [];
  tracks.reduce((p, t) => (starts.push(p), p + t + gap), origin);
  let from = -1;
  starts.forEach((p, i) => p <= at + TOLERANCE && (from = i));
  const to = starts.findIndex((p, i) => i >= from && p + tracks[i] >= at + size - TOLERANCE);
  if (from < 0 || to < 0) return null;
  const before = at - starts[from];
  const after = starts[to] + tracks[to] - at - size;
  const align = near(before, 0, TOLERANCE) ? 'MIN' : near(before, after, TOLERANCE) ? 'CENTER' : near(after, 0, TOLERANCE) ? 'MAX' : null;
  return align && { from, count: to - from + 1, align, fill: near(before, 0) && near(after, 0) };
}

/** A CSS grid of two or more columns, from its resolved track sizes. */
export function inferGrid(size: { width: number; height: number }, items: Rect[], strokes: Sides, cssPadding: Sides, hints: LayoutHints): Grid | null {
  const { gridColumns: columns, gridRows: rows, gap = [0, 0] } = hints;
  if (!columns || !rows || columns.length < 2 || !rows.length || [...columns, ...rows].some((t) => t <= 0) || cssPadding.some((p) => p < 0)) return null;
  const taken = new Set<string>();
  const cells: Cell[] = [];
  for (const r of items) {
    const h = span(r.x, r.width, columns, gap[1], strokes[3] + cssPadding[3]);
    const v = span(r.y, r.height, rows, gap[0], strokes[0] + cssPadding[0]);
    if (!h || !v) return null;
    for (let i = 0; i < v.count; i++) {
      for (let j = 0; j < h.count; j++) {
        const k = `${v.from + i},${h.from + j}`;
        if (taken.has(k)) return null; // Figma allows one layer per cell
        taken.add(k);
      }
    }
    cells.push({ row: v.from, column: h.from, rowSpan: v.count, columnSpan: h.count, h: h.align, v: v.align, fill: h.fill });
  }
  // The capture has pixels, not "1fr": when the tracks fill the grid, the widest ones are the flexible ones.
  const room = size.width - strokes[1] - strokes[3] - cssPadding[1] - cssPadding[3];
  const full = near(columns.reduce((t, c) => t + c, gap[1] * (columns.length - 1)), room, TOLERANCE);
  const widest = Math.max(...columns);
  return {
    columns, rows, gap, padding: cssPadding, cells,
    flexible: columns.map((c) => full && near(c, widest)),
    hugRow: rows.map((t, i) => items.some((r, k) => cells[k].row === i && cells[k].rowSpan === 1 && near(r.height, t))),
  };
}

// ---------------------------------------------------------------- uneven gaps

type Tree = { items: (number | Tree)[] };
const MAX_DEPTH = 3;

/** Split at the largest gap, again and again, until every group is evenly spaced. */
function group(indices: number[], gaps: number[], depth = 0): Tree | null {
  const inner = indices.slice(1).map((i) => gaps[i - 1]);
  const largest = Math.max(...inner);
  if (inner.every((g) => near(g, largest, TOLERANCE))) return { items: indices };
  if (depth === MAX_DEPTH) return null;
  const parts: number[][] = [[]];
  indices.forEach((i, k) => {
    if (k > 0 && near(gaps[i - 1], largest, TOLERANCE)) parts.push([]);
    parts[parts.length - 1].push(i);
  });
  const items = parts.map((p) => (p.length === 1 ? p[0] : group(p, gaps, depth + 1)));
  return items.some((t) => t === null) ? null : { items: items as (number | Tree)[] };
}

// ---------------------------------------------------------------- applying

/** What an absolute child follows when its frame is resized. */
function constraint(at: number, size: number, frame: number): ConstraintType {
  const end = frame - at - size;
  if (near(at, 0) && near(end, 0)) return 'STRETCH';
  if (near(at, end, TOLERANCE)) return 'CENTER';
  return Math.abs(end) < Math.abs(at) ? 'MAX' : 'MIN';
}

type Snapshot = Rect & { node: FrameNode | TextNode; absolute: boolean; transform: Transform };
type Plan = {
  /** Turn auto layout on. Sizes are fixed afterwards. */
  set(): void;
  /** Hug and fill. */
  size(): void;
  padding: Sides;
};

/** Apply a plan and keep it only if Figma puts everything where it was. */
function attempt(f: FrameNode, before: Snapshot[], hasStroke: boolean, plan: Plan): boolean {
  const { width, height } = f;
  const ok = (a: number, b: number) => near(a, b, TOLERANCE + 0.01); // Figma stores 32-bit floats
  const inPlace = () =>
    ok(f.width, width) && ok(f.height, height) &&
    before.every((b) => ok(b.node.x, b.x) && ok(b.node.y, b.y) && ok(b.node.width, b.width) && ok(b.node.height, b.height));
  const fix = () => {
    f.minWidth = null;
    f.minHeight = null;
    f.layoutSizingHorizontal = 'FIXED';
    f.layoutSizingVertical = 'FIXED';
    [f.paddingTop, f.paddingRight, f.paddingBottom, f.paddingLeft] = plan.padding;
  };
  try {
    plan.set();
    fix();
    f.strokesIncludedInLayout = hasStroke;
    // Turning auto layout on hugs the content first.
    f.resize(width, height);
    for (const b of before) {
      if (!b.absolute) continue;
      b.node.layoutPositioning = 'ABSOLUTE';
      restoreSize(b.node, b.width, b.height);
      b.node.relativeTransform = b.transform;
      b.node.constraints = { horizontal: constraint(b.x, b.width, width), vertical: constraint(b.y, b.height, height) };
    }
    // Trust Figma, not the prediction.
    if (inPlace()) {
      const sizing = before.filter((b) => !b.absolute).map(({ node: n }) => ({
        n, h: n.layoutSizingHorizontal, v: n.layoutSizingVertical, width: n.width, height: n.height, minWidth: n.minWidth, minHeight: n.minHeight,
      }));
      try {
        plan.size();
        if (inPlace()) return true;
      } catch {
        // Fixed sizes still work.
      }
      fix();
      for (const s of sizing) {
        s.n.maxWidth = null;
        s.n.layoutSizingHorizontal = s.h;
        s.n.layoutSizingVertical = s.v;
        s.n.minWidth = s.minWidth;
        s.n.minHeight = s.minHeight;
        if (s.h !== 'HUG' || s.v !== 'HUG') restoreSize(s.n, s.width, s.height);
      }
      f.resize(width, height);
      if (inPlace()) return true;
    }
  } catch {
    // Fall through to the exact, absolute layout.
  }
  if (f.layoutMode !== 'NONE') {
    for (const b of before) if (b.absolute && b.node.parent === f) b.node.layoutPositioning = 'AUTO';
    f.minWidth = null;
    f.minHeight = null;
  }
  f.layoutMode = 'NONE';
  restoreSize(f, width, height);
  for (const b of before) {
    if (b.node.parent !== f) f.appendChild(b.node);
    restoreSize(b.node, b.width, b.height);
    b.node.relativeTransform = b.transform;
  }
  return false;
}

const NO_SIDE = { width: 0, style: 'none' as const, color: { r: 0, g: 0, b: 0, a: 0 } };

/** applyLayout, but an error from Figma puts the frame back as it was instead of ending the import. */
export function tryLayout(createFrame: () => FrameNode, f: FrameNode, ir: IRFrame, children: Child[], parent: IRFrame | null, onError: (e: unknown) => void): boolean {
  const { width, height } = f;
  const before = children.map(({ node }) => ({ node, width: node.width, height: node.height, transform: node.relativeTransform }));
  const made: FrameNode[] = [];
  const create = () => {
    const g = createFrame();
    made.push(g);
    return g;
  };
  try {
    return applyLayout(create, f, ir, children, parent);
  } catch (e) {
    onError(e);
    const safely = (step: () => void) => {
      try {
        step();
      } catch {
        // Keep restoring the rest.
      }
    };
    safely(() => (f.layoutMode = 'NONE'));
    safely(() => restoreSize(f, width, height));
    for (const b of before) {
      safely(() => f.appendChild(b.node));
      safely(() => restoreSize(b.node, b.width, b.height));
      safely(() => (b.node.relativeTransform = b.transform));
    }
    for (const g of made) safely(() => !g.removed && g.remove());
    return false;
  }
}

/**
 * Figma rounds a text layer's height up to a whole pixel, so text with a fractional line height is a
 * little taller than its frame, which then could not hug it and would not grow when the text rewraps.
 * Takes the excess (under 1px in all) out of the line height. Returns how to undo that.
 */
function settleText(f: FrameNode, ir: IRFrame, children: Child[]): () => void {
  const flow = children.filter((c) => !isAbsolute(c.ir, ir));
  const text = flow[0]?.ir;
  const t = flow[0]?.node;
  if (flow.length !== 1 || text.type !== 'text' || t.type !== 'TEXT' || t.textAutoResize !== 'HEIGHT') return () => {};
  const { padding } = ir.layoutHints;
  const room = f.height - ir.borders.top.width - ir.borders.bottom.width - padding[0] - padding[2];
  const over = t.height - room;
  const target = Math.floor(room + 0.001);
  if (over <= 0.001 || over > SLACK || target < 1) return () => {};
  const { x, y } = t;
  const scaleTo = (k: number, top: number) => {
    for (const r of text.runs) if (r.end > r.start) t.setRangeLineHeight(r.start, r.end, { unit: 'PIXELS', value: r.lineHeight * k });
    t.x = x;
    t.y = top;
  };
  const total = text.lines.reduce((s, l) => s + Math.max(0, ...text.runs.filter((r) => r.start < l.end && r.end > l.start).map((r) => r.lineHeight)), 0);
  if (!(total > target)) return () => {};
  // Just under the target: a 32-bit rounding error must not add a pixel.
  // It fits now, so it starts where the content does: browsers round where a line sits, by up to a pixel.
  const top = ir.borders.top.width + padding[0];
  scaleTo((target - 0.01) / total, near(y, top, SLACK) ? top : y);
  return () => scaleTo(1, y);
}

/**
 * Returns false, with everything where it was, when the frame has no auto layout equivalent.
 * `parent` is null for the root, which keeps the page width.
 */
export function applyLayout(createFrame: () => FrameNode, f: FrameNode, ir: IRFrame, children: Child[], parent: IRFrame | null): boolean {
  const undo = settleText(f, ir, children);
  if (applyFlow(createFrame, f, ir, children, parent, new Set())) return true;
  undo();

  // Layers are in paint order; a positioned one (a sticky header) can come after what it stands before.
  const flow = children.filter((c) => !isAbsolute(c.ir, ir));
  if (flow.length > 1 && !flow.some((c, i) => flow.some((d, j) => j > i && overlaps(c.node, d.node)))) {
    const row = /flex/.test(ir.layoutHints.display) && !/^column/.test(ir.layoutHints.flexDirection || 'row');
    const sorted = [...flow].sort((a, b) => (row ? a.node.x - b.node.x || a.node.y - b.node.y : a.node.y - b.node.y || a.node.x - b.node.x));
    const moved = sorted.filter((c, i) => c !== flow[i]);
    // Layers that do not touch can change order unseen, unless they cast a shadow on each other.
    if (moved.length && !moved.some((c) => c.ir.type === 'frame' && c.ir.shadows.length)) {
      let k = 0;
      const next = children.map((c) => (flow.includes(c) ? sorted[k++] : c));
      reorder(f, next);
      if (applyFlow(createFrame, f, ir, next, parent, new Set())) return true;
      reorder(f, children);
    }
  }

  // Last resort: lay out what can be, and keep the layers that lie over it or stick out where they are.
  const pulled = new Set<Child>();
  const kept: Child[] = [];
  for (const c of flow) {
    const n = c.node;
    if (c.ir.transform || n.x < -SLACK || n.y < -SLACK || kept.some((k) => overlaps(k.node, n))) pulled.add(c);
    else kept.push(c);
  }
  return pulled.size > 0 && kept.length > 0 && applyFlow(createFrame, f, ir, children, parent, pulled);
}

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width - TOLERANCE && b.x < a.x + a.width - TOLERANCE && a.y < b.y + b.height - TOLERANCE && b.y < a.y + a.height - TOLERANCE;

/** Only for a frame without auto layout: appending keeps x and y. */
function reorder(f: FrameNode, children: Child[]) {
  for (const c of children) {
    const { x, y } = c.node;
    f.appendChild(c.node);
    c.node.x = x;
    c.node.y = y;
  }
}

function applyFlow(createFrame: () => FrameNode, f: FrameNode, ir: IRFrame, children: Child[], parent: IRFrame | null, pulled: Set<Child>): boolean {
  const out = (c: Child) => pulled.has(c) || isAbsolute(c.ir, ir);
  const flow = children.filter((c) => !out(c));
  if (flow.length === 0 || flow.some((c) => c.ir.transform)) return false; // Figma would lay out the rotated bounds
  const hasStroke = f.strokes.length > 0;
  const strokes: Sides = hasStroke ? [f.strokeTopWeight, f.strokeRightWeight, f.strokeBottomWeight, f.strokeLeftWeight] : [0, 0, 0, 0];
  const border = [ir.borders.top, ir.borders.right, ir.borders.bottom, ir.borders.left];
  const cssPadding = ir.layoutHints.padding.map((p, i) => p + border[i].width - strokes[i]) as Sides;
  const size = { width: f.width, height: f.height };
  const snapshot = (list: Child[]): Snapshot[] => list.map((c) => ({
    node: c.node, absolute: out(c), transform: c.node.relativeTransform, x: c.node.x, y: c.node.y, width: c.node.width, height: c.node.height,
  }));
  const before = snapshot(children);
  const items = before.filter((b) => !b.absolute);
  const hints = ir.layoutHints;
  const text = flow.length === 1 && flow[0].ir.type === 'text' ? flow[0].ir.align : undefined;
  const prefer = text === 'CENTER' || flow.some((c) => near(maxWidthOf(c) ?? -1, c.node.width)) ? 'CENTER' : text === 'RIGHT' ? 'MAX' : undefined;

  const stack = (list: Child[], layout: Layout, wraps = false): Plan => ({
    padding: layout.padding,
    set() {
      f.layoutMode = layout.mode;
      f.layoutWrap = wraps ? 'WRAP' : 'NO_WRAP';
      if (wraps) f.counterAxisSpacing = hints.gap?.[0] ?? 0;
      f.itemSpacing = layout.gap;
      f.primaryAxisAlignItems = layout.primary;
      f.counterAxisAlignItems = layout.counter;
    },
    size() {
      sizeStack(f, ir, parent, list, layout, strokes);
      // A row as wide as its content has nothing to wrap to.
      if (wraps && f.layoutSizingHorizontal === 'HUG') f.layoutWrap = 'NO_WRAP';
    },
  });

  const grid = /grid/.test(hints.display) ? inferGrid(size, items, strokes, cssPadding, hints) : null;
  if (grid) {
    // Built from empty: Figma refuses to move a layer into a taken cell.
    const holder = createFrame();
    const done = attempt(f, before, hasStroke, {
      padding: grid.padding,
      set() {
        for (const c of children) holder.appendChild(c.node);
        f.layoutMode = 'GRID';
        f.gridColumnCount = grid.columns.length;
        f.gridRowCount = grid.rows.length;
        [f.gridRowGap, f.gridColumnGap] = grid.gap;
        f.gridColumnSizes.forEach((t, i) => {
          t.type = grid.flexible[i] ? 'FLEX' : 'FIXED';
          t.value = grid.flexible[i] ? 1 : grid.columns[i];
        });
        f.gridRowSizes.forEach((t, i) => {
          t.type = 'FIXED';
          t.value = grid.rows[i];
        });
        let k = 0;
        for (const c of children) {
          if (!flow.includes(c)) {
            f.appendChild(c.node);
            c.node.layoutPositioning = 'ABSOLUTE';
            if (f.gridRowCount > grid.rows.length) f.gridRowCount = grid.rows.length;
            continue;
          }
          const cell = grid.cells[k++];
          f.appendChildAt(c.node, cell.row, cell.column);
          if (cell.rowSpan > 1) c.node.gridRowSpan = cell.rowSpan;
          if (cell.columnSpan > 1) c.node.gridColumnSpan = cell.columnSpan;
          c.node.gridChildHorizontalAlign = cell.h;
          c.node.gridChildVerticalAlign = cell.v;
        }
      },
      size() {
        flow.forEach((c, i) => grid.cells[i].fill && stretchable(c) && fillWidth(c));
        f.gridRowSizes.forEach((t, i) => grid.hugRow[i] && (t.type = 'HUG'));
        const content = grid.rows.reduce((t, r) => t + r, grid.gap[0] * (grid.rows.length - 1));
        const free = size.height - strokes[0] - strokes[2] - grid.padding[0] - grid.padding[2] - content;
        if (near(free, 0, TOLERANCE)) f.layoutSizingVertical = 'HUG';
      },
    });
    holder.remove();
    if (done) return true;
  }

  let layout = inferLayout(size, items, strokes, cssPadding, hints, prefer);
  const only = flow[0].ir;
  if (!layout && flow.length === 1 && (only.type === 'text' || (only.type === 'frame' && only.layoutHints.display === 'inline'))) {
    // Browsers round where a line of text sits, up to a pixel outside its frame. Put it inside.
    if (items[0].x < 0 && items[0].x >= -SLACK) items[0].x = 0;
    if (items[0].y < 0 && items[0].y >= -SLACK) items[0].y = 0;
    layout = inferLayout(size, items, strokes, cssPadding, hints, prefer);
  }
  if (layout) {
    // All on one line now, but CSS lets the row wrap when it gets narrower.
    const wraps = /flex/.test(hints.display) && hints.flexWrap === 'wrap' && layout.mode === 'HORIZONTAL' && layout.primary !== 'SPACE_BETWEEN' &&
      flow.length > 1 && !flow.some((c) => c.ir.type === 'frame' && c.ir.layoutHints.flexGrow);
    if (wraps && attempt(f, before, hasStroke, stack(flow, layout, true))) return true;
    return attempt(f, before, hasStroke, stack(flow, layout));
  }

  const wrap = inferWrap(size, items, strokes, cssPadding, hints);
  if (wrap) {
    const done = attempt(f, before, hasStroke, {
      padding: wrap.padding,
      set() {
        f.layoutMode = 'HORIZONTAL';
        f.layoutWrap = 'WRAP';
        f.itemSpacing = wrap.gap;
        f.counterAxisSpacing = wrap.lineGap;
        f.primaryAxisAlignItems = wrap.primary;
        f.counterAxisAlignItems = wrap.counter;
      },
      size: () => hug(f, ir, 'Vertical', wrap.lines.reduce((t, h) => t + h, wrap.lineGap * (wrap.lines.length - 1)), 'MIN', strokes, true),
    });
    if (done) return true;
  }

  return applyGroups();

  /** Uneven gaps: nest evenly spaced runs in frames of their own. */
  function applyGroups(): boolean {
    if (flow.length < 3) return false;
    const column = /flex/.test(hints.display) ? /^column/.test(hints.flexDirection || 'row') : true;
    for (const vertical of column ? [true, false] : [false, true]) {
      const [at, length] = vertical ? (['y', 'height'] as const) : (['x', 'width'] as const);
      const gaps = items.slice(1).map((r, i) => r[at] - items[i][at] - items[i][length]);
      if (gaps.some((g) => g < -TOLERANCE)) continue;
      const tree = group(items.map((_, i) => i), gaps);
      if (tree && build(tree, vertical)) return true;
    }
    return false;
  }

  function build(tree: Tree, vertical: boolean): boolean {
    const left = strokes[3] + cssPadding[3];
    const right = size.width - strokes[1] - cssPadding[1];
    const inside = items.every((r) => r.x >= left - EXACT && r.x + r.width <= right + EXACT);
    const boxOf = (t: number | Tree): Rect => {
      if (typeof t === 'number') return items[t];
      const boxes = t.items.map(boxOf);
      const x = Math.min(...boxes.map((b) => b.x));
      const y = Math.min(...boxes.map((b) => b.y));
      const r = { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) - x, height: Math.max(...boxes.map((b) => b.y + b.height)) - y };
      // A group in a column is as wide as the column, so what is inside can fill it.
      return vertical && inside ? { ...r, x: left, width: right - left } : r;
    };
    const outer = inferLayout(size, tree.items.map(boxOf), strokes, cssPadding, hints, prefer);
    if (!outer || (outer.mode === 'VERTICAL') !== vertical) return false;

    const groups: FrameNode[] = [];
    const wrapUp = (t: Tree, into: FrameNode, origin: { x: number; y: number }, owner: IRFrame): Child[] | null => {
      const out: Child[] = [];
      for (const item of t.items) {
        if (typeof item === 'number') {
          out.push(flow[item]);
          continue;
        }
        const box = boxOf(item);
        const leaves = (n: number | Tree): number[] => (typeof n === 'number' ? [n] : n.items.flatMap(leaves));
        const nodes = leaves(item).map((i) => flow[i]);
        const from = into.children.indexOf(nodes[0].node);
        // A layer painted between them would change place in the stack.
        if (nodes.some((c, i) => into.children[from + i] !== c.node)) return null;
        const g = createFrame();
        groups.push(g);
        g.name = vertical ? 'stack' : 'row';
        g.fills = [];
        g.strokes = [];
        g.clipsContent = false;
        into.insertChild(from, g);
        g.resize(Math.max(0.01, box.width), Math.max(0.01, box.height));
        g.x = box.x - origin.x;
        g.y = box.y - origin.y;
        for (const i of leaves(item)) {
          g.appendChild(flow[i].node);
          flow[i].node.x = items[i].x - box.x;
          flow[i].node.y = items[i].y - box.y;
        }
        const gIr: IRFrame = {
          ...ir,
          box: { x: ir.box.x + box.x, y: ir.box.y + box.y, width: box.width, height: box.height },
          borders: { top: NO_SIDE, right: NO_SIDE, bottom: NO_SIDE, left: NO_SIDE },
          clip: false,
          source: { ...ir.source, tag: 'div' },
          layoutHints: vertical
            ? { display: shrinks(ir, parent) ? 'inline-block' : 'block', position: 'static', padding: [0, 0, 0, 0] }
            : { display: 'flex', flexDirection: 'row', alignItems: hints.alignItems, position: 'static', padding: [0, 0, 0, 0] },
          children: nodes.map((c) => c.ir),
        };
        const kids = wrapUp(item, g, box, gIr);
        if (!kids || !applyLayout(createFrame, g, gIr, kids, owner)) return null;
        out.push({ ir: gIr, node: g });
      }
      return out;
    };
    const kids = wrapUp(tree, f, { x: 0, y: 0 }, ir);
    if (kids) {
      const list = children.filter((c) => !flow.includes(c) || kids.includes(c)).concat(kids.filter((k) => !children.includes(k)));
      const after = snapshot(list);
      const again = inferLayout(size, snapshot(kids), strokes, cssPadding, hints, prefer);
      if (again && attempt(f, after, hasStroke, stack(kids, again))) return true;
    }
    // Undo: the original children, in their order, without the groups.
    for (const b of before) {
      f.appendChild(b.node);
      restoreSize(b.node, b.width, b.height);
      b.node.relativeTransform = b.transform;
    }
    for (const g of groups) if (!g.removed) g.remove();
    return false;
  }
}
