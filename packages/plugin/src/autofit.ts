/// <reference types="@figma/plugin-typings/plugin-api" />
/** Nudge a built text layer until it lays out like the browser. Figma measures; we compare. */
import type { IRText } from '@iris/ir/types';

/** Largest correction, as a fraction of the captured width. */
const LIMIT = 0.05;
const STEP = 0.005;

function lineHeight(ir: IRText, start: number, end: number): number {
  let lh = 0;
  for (const r of ir.runs) if (r.start < end && r.end > start) lh = Math.max(lh, r.lineHeight);
  return lh || ir.runs[0].lineHeight;
}

/**
 * The text with the browser's soft wraps made explicit (space -> U+2028, so offsets do not move).
 * Null when there is nothing to pin, or a line wraps with no space to replace (e.g. after a hyphen).
 */
export function pinLines(ir: IRText): string | null {
  if (ir.lines.length < 2 || ir.align === 'JUSTIFIED') return null;
  const chars = ir.characters.split('');
  for (const line of ir.lines.slice(1)) {
    const at = chars[line.start - 1] === ' ' || chars[line.start - 1] === '\n' ? line.start - 1 : line.start;
    if (chars[at] === ' ') chars[at] = '\u2028';
    else if (chars[at] !== '\n') return null;
  }
  return chars.join('');
}

/** Returns false when the text still differs from the browser. */
export function fitText(t: TextNode, ir: IRText): boolean {
  const anchor = ir.align === 'CENTER' ? 0.5 : ir.align === 'RIGHT' ? 1 : 0;

  if (t.textAutoResize === 'WIDTH_AND_HEIGHT') {
    // No wrapping: spread the widest line's width difference over its letters.
    const widest = ir.lines.reduce((a, b) => (b.width > a.width ? b : a));
    const want = widest.width;
    const off = want - t.width;
    if (Math.abs(off) <= 1) return true;
    if (Math.abs(off) > want * LIMIT) return false;
    const each = off / (ir.lines.length > 1 ? widest.end - widest.start : ir.characters.length);
    const before = t.width;
    for (const r of ir.runs) {
      if (r.end > r.start) t.setRangeLetterSpacing(r.start, r.end, { unit: 'PIXELS', value: r.letterSpacing + each });
    }
    t.x -= (t.width - before) * anchor;
    return true;
  }

  // Several lines: change the box width until the text is as tall as in the browser.
  const want = ir.lines.reduce((s, l) => s + lineHeight(ir, l.start, l.end), 0);
  const half = lineHeight(ir, ir.lines[0].start, ir.lines[0].end) / 2;
  const matches = () => Math.abs(t.height - want) < half;
  if (matches()) return true;
  const width = t.width;
  const x = t.x;
  const direction = t.height > want ? 1 : -1; // too many lines: widen
  for (let k = STEP; k <= LIMIT + 1e-9; k += STEP) {
    const w = width * (1 + direction * k);
    t.resize(w, t.height);
    t.textAutoResize = 'HEIGHT';
    if (matches()) {
      t.x = x - (w - width) * anchor;
      return true;
    }
  }
  t.resize(width, t.height);
  t.textAutoResize = 'HEIGHT';
  return false;
}
