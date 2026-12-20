/** Parsers for computed CSS values. Pure, no DOM. Never round. */
import type { GradientStop, Paint, RGBA, Shadow } from '@iris/ir/types';

/** Split on `sep` at parenthesis depth 0. */
export function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (depth === 0 && (sep === ' ' ? /\s/.test(ch) : ch === sep)) {
      if (cur.trim() || sep !== ' ') out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter((x) => x !== '');
}

const NAMED: Record<string, RGBA> = {
  transparent: { r: 0, g: 0, b: 0, a: 0 },
  black: { r: 0, g: 0, b: 0, a: 1 },
  white: { r: 1, g: 1, b: 1, a: 1 },
};

function num(s: string, pctScale = 1): number {
  s = s.trim();
  if (s === 'none') return 0;
  if (s.endsWith('%')) return (parseFloat(s) / 100) * pctScale;
  return parseFloat(s);
}

/** Parse a computed colour. Returns null for colour spaces we cannot convert exactly. */
export function parseColor(input: string | undefined): RGBA | null {
  if (!input) return null;
  const s = input.trim().toLowerCase();
  if (NAMED[s]) return { ...NAMED[s] };
  if (s.startsWith('#')) {
    let h = s.slice(1);
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(h)) return null;
    const v = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
    return { r: v(0), g: v(2), b: v(4), a: h.length === 8 ? v(6) : 1 };
  }
  let m = /^rgba?\((.*)\)$/.exec(s);
  if (m) {
    const parts = m[1].includes(',') ? m[1].split(',') : m[1].replace('/', ' / ').split(/\s+/).filter((p) => p && p !== '/');
    if (parts.length < 3) return null;
    const [r, g, b] = parts.slice(0, 3).map((p) => num(p, 255) / 255);
    const a = parts[3] !== undefined ? num(parts[3]) : 1;
    return { r, g, b, a };
  }
  m = /^color\(srgb\s+(.*)\)$/.exec(s);
  if (m) {
    const [rgb, alpha] = m[1].split('/');
    const [r, g, b] = rgb.trim().split(/\s+/).map((p) => num(p));
    return { r, g, b, a: alpha !== undefined ? num(alpha) : 1 };
  }
  return null;
}

/** Parse a px length. Returns NaN for anything else. */
export function px(s: string | undefined): number {
  if (!s) return NaN;
  const t = s.trim();
  if (t === '0') return 0;
  if (t.endsWith('px')) return parseFloat(t);
  return NaN;
}

/** Length or percentage resolved against `basis`. */
export function lengthPct(s: string, basis: number): number {
  const t = s.trim();
  if (t.endsWith('%')) return (parseFloat(t) / 100) * basis;
  return px(t);
}

const COLOR_RE = /^(rgba?\(|color\(|#|transparent$|currentcolor$|[a-z]+$)/i;
const isColorToken = (t: string) => COLOR_RE.test(t) && !/^-?[\d.]/.test(t) && t !== 'inset';

/** box-shadow / text-shadow. `unsupported` gets a reason when a shadow is dropped. */
export function parseShadows(s: string | undefined, unsupported: (why: string) => void): Shadow[] {
  if (!s || s === 'none') return [];
  const out: Shadow[] = [];
  for (const part of splitTop(s, ',')) {
    const toks = splitTop(part, ' ');
    let inset = false;
    let color: RGBA | null = { r: 0, g: 0, b: 0, a: 1 };
    const lens: number[] = [];
    for (const t of toks) {
      if (t === 'inset') inset = true;
      else if (isColorToken(t)) {
        color = parseColor(t);
        if (!color) unsupported(`unsupported shadow colour ${t}`);
      } else lens.push(px(t));
    }
    if (!color || lens.length < 2 || lens.some((v) => Number.isNaN(v))) continue;
    out.push({ inset, x: lens[0], y: lens[1], blur: lens[2] ?? 0, spread: lens[3] ?? 0, color });
  }
  return out;
}

/** Parse `matrix(a,b,c,d,e,f)` / `matrix3d(...)`. Returns null for none. */
export function parseTransform(s: string | undefined): { m: number[]; is3d: boolean } | null {
  if (!s || s === 'none') return null;
  let m = /^matrix\((.*)\)$/.exec(s);
  if (m) return { m: m[1].split(',').map(Number), is3d: false };
  m = /^matrix3d\((.*)\)$/.exec(s);
  if (m) {
    const v = m[1].split(',').map(Number);
    // Project to 2D: a=m11 b=m12 c=m21 d=m22 e=m41 f=m42
    return { m: [v[0], v[1], v[4], v[5], v[12], v[13]], is3d: true };
  }
  return null;
}

function angleDeg(t: string): number {
  const v = parseFloat(t);
  if (t.endsWith('grad')) return (v * 360) / 400;
  if (t.endsWith('rad')) return (v * 180) / Math.PI;
  if (t.endsWith('turn')) return v * 360;
  return v; // deg
}

const SIDE_ANGLES: Record<string, number> = {
  'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270,
};

function sideAngle(dir: string, w: number, h: number): number | null {
  const d = dir.replace(/\s+/g, ' ').trim();
  if (d in SIDE_ANGLES) return SIDE_ANGLES[d];
  const m = /^to (top|bottom) (left|right)$|^to (left|right) (top|bottom)$/.exec(d);
  if (!m) return null;
  const v = m[1] || m[4];
  const hz = m[2] || m[3];
  // Corner angles: the gradient line is perpendicular to the diagonal joining the other two corners.
  const a = (Math.atan2(w, h) * 180) / Math.PI; // angle of "to top right" from up, clockwise
  if (v === 'top' && hz === 'right') return a;
  if (v === 'bottom' && hz === 'right') return 180 - a;
  if (v === 'bottom' && hz === 'left') return 180 + a;
  return 360 - a; // top left
}

type RawStop = { color: RGBA; pos?: number };

function parseStops(parts: string[], toFraction: (t: string) => number, warn: (w: string) => void): GradientStop[] | null {
  const raw: RawStop[] = [];
  for (const p of parts) {
    const toks = splitTop(p, ' ');
    const ci = toks.findIndex(isColorToken);
    if (ci < 0) {
      warn('gradient interpolation hints are not supported; ignored');
      continue;
    }
    const color = parseColor(toks[ci]);
    if (!color) {
      warn(`unsupported gradient colour ${toks[ci]}`);
      return null;
    }
    const posToks = toks.filter((_, i) => i !== ci);
    if (posToks.length === 0) raw.push({ color });
    for (const pt of posToks) raw.push({ color, pos: toFraction(pt) });
  }
  if (raw.length === 0) return null;
  // CSS fix-up: first defaults to 0, last to 1, positions are monotonic, gaps distributed evenly.
  if (raw[0].pos === undefined) raw[0].pos = 0;
  if (raw[raw.length - 1].pos === undefined) raw[raw.length - 1].pos = 1;
  let max = -Infinity;
  for (const s of raw) if (s.pos !== undefined) s.pos = max = Math.max(max, s.pos);
  for (let i = 1; i < raw.length; i++) {
    if (raw[i].pos !== undefined) continue;
    let j = i;
    while (raw[j].pos === undefined) j++;
    const a = raw[i - 1].pos!;
    const b = raw[j].pos!;
    for (let k = i; k < j; k++) raw[k].pos = a + ((b - a) * (k - i + 1)) / (j - i + 1);
  }
  return raw.map((s) => ({ position: s.pos!, color: s.color }));
}

function parsePosition(toks: string[], w: number, h: number): { x: number; y: number } {
  // Computed values serialize as "x y" (keywords or lengths/percentages).
  const kw: Record<string, number> = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 };
  let x = 0.5;
  let y = 0.5;
  const vals = toks.filter(Boolean);
  if (vals.length === 1) {
    const t = vals[0];
    if (t === 'top' || t === 'bottom') y = kw[t];
    else x = t in kw ? kw[t] : lengthPct(t, w) / w;
  } else if (vals.length >= 2) {
    let [a, b] = vals;
    if (a === 'top' || a === 'bottom') [a, b] = [b, a];
    x = a in kw ? kw[a] : lengthPct(a, w) / w;
    y = b in kw ? kw[b] : lengthPct(b, h) / h;
  }
  return { x, y };
}

/** Parse one background-image layer that is a gradient. */
export function parseGradient(layer: string, w: number, h: number, warn: (w: string) => void): Paint | null {
  const m = /^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/s.exec(layer.trim());
  if (!m) return null;
  if (m[1]) {
    warn('repeating gradients are not supported');
    return null;
  }
  const kind = m[2];
  const args = splitTop(m[3], ',');
  if (args.length === 0) return null;
  const first = args[0];
  const firstIsStop = splitTop(first, ' ').some(isColorToken) && !/^(to |from |at |circle|ellipse|closest|farthest|in )/.test(first);

  if (kind === 'linear') {
    let angle = 180;
    if (!firstIsStop) {
      const a = sideAngle(first, w, h);
      if (a !== null) angle = a;
      else if (/^-?[\d.]+(deg|rad|grad|turn)$/.test(first)) angle = angleDeg(first);
      else if (/^in /.test(first)) warn('gradient colour interpolation spaces are not supported');
    }
    const rad = (angle * Math.PI) / 180;
    const len = Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad));
    const stops = parseStops(firstIsStop ? args : args.slice(1), (t) => lengthPct(t, len) / len, warn);
    return stops ? { type: 'linear', angle, stops } : null;
  }

  if (kind === 'radial') {
    let shape: 'circle' | 'ellipse' = 'ellipse';
    let sizeKw = 'farthest-corner';
    let explicit: number[] = [];
    let pos = { x: 0.5, y: 0.5 };
    if (!firstIsStop) {
      const [shapePart, posPart] = first.split(/\bat\b/);
      if (posPart) pos = parsePosition(splitTop(posPart.trim(), ' '), w, h);
      for (const t of splitTop(shapePart.trim(), ' ')) {
        if (t === 'circle' || t === 'ellipse') shape = t;
        else if (/^(closest|farthest)-(side|corner)$/.test(t)) sizeKw = t;
        else explicit.push(lengthPct(t, explicit.length === 0 ? w : h));
      }
      if (explicit.length === 1) shape = 'circle';
      if (explicit.length >= 1 && shape === 'ellipse' && explicit.length < 2) explicit = [];
    }
    const cx = pos.x * w;
    const cy = pos.y * h;
    const sx = [cx, w - cx];
    const sy = [cy, h - cy];
    let rx: number;
    let ry: number;
    if (explicit.length >= 1) {
      rx = explicit[0];
      ry = explicit[1] ?? explicit[0];
    } else if (shape === 'circle') {
      const corners = [0, 1].flatMap((i) => [0, 1].map((j) => Math.hypot(sx[i], sy[j])));
      const sides = [...sx, ...sy].map(Math.abs);
      const r =
        sizeKw === 'closest-side' ? Math.min(...sides)
        : sizeKw === 'farthest-side' ? Math.max(...sides)
        : sizeKw === 'closest-corner' ? Math.min(...corners)
        : Math.max(...corners);
      rx = ry = r;
    } else {
      const fx = sizeKw.startsWith('closest') ? Math.min(...sx.map(Math.abs)) : Math.max(...sx.map(Math.abs));
      const fy = sizeKw.startsWith('closest') ? Math.min(...sy.map(Math.abs)) : Math.max(...sy.map(Math.abs));
      const k = sizeKw.endsWith('corner') ? Math.SQRT2 : 1;
      rx = fx * k;
      ry = fy * k;
    }
    const stops = parseStops(firstIsStop ? args : args.slice(1), (t) => lengthPct(t, rx) / rx, warn);
    return stops ? { type: 'radial', shape, center: pos, radius: { x: rx, y: ry }, stops } : null;
  }

  // conic
  let from = 0;
  let pos = { x: 0.5, y: 0.5 };
  if (!firstIsStop) {
    const fm = /from\s+(\S+)/.exec(first);
    if (fm) from = angleDeg(fm[1]);
    const am = /at\s+(.*)$/.exec(first);
    if (am) pos = parsePosition(splitTop(am[1], ' '), w, h);
  }
  const stops = parseStops(
    firstIsStop ? args : args.slice(1),
    (t) => (t.endsWith('%') ? parseFloat(t) / 100 : angleDeg(t) / 360),
    warn,
  );
  return stops ? { type: 'conic', from, center: pos, stops } : null;
}

/** First family in a computed font-family list, unquoted. */
export function firstFamily(list: string): string {
  const f = splitTop(list, ',')[0] || '';
  return f.replace(/^["']|["']$/g, '').trim();
}

export function fontWeight(s: string | undefined): number {
  if (!s) return 400;
  if (s === 'normal') return 400;
  if (s === 'bold') return 700;
  const v = parseFloat(s);
  return Number.isFinite(v) ? v : 400;
}
