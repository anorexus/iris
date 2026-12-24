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

type Triple = [number, number, number];
const mul = (m: number[], [x, y, z]: Triple): Triple => [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** The sRGB transfer function, mirrored for negative values. */
const encode = (v: number) => Math.sign(v) * (Math.abs(v) <= 0.0031308 ? 12.92 * Math.abs(v) : 1.055 * Math.abs(v) ** (1 / 2.4) - 0.055);
const decode = (v: number) => Math.sign(v) * (Math.abs(v) <= 0.04045 ? Math.abs(v) / 12.92 : ((Math.abs(v) + 0.055) / 1.055) ** 2.4);

// Matrices from CSS Color 4.
const XYZ_TO_RGB = [3.2409699419045226, -1.537383177570094, -0.4986107602930034, -0.9692436362808796, 1.8759675015077202, 0.04155505740717559, 0.05563007969699366, -0.20397695888897652, 1.0569715142428786];
const D50_TO_D65 = [0.955473421488075, -0.02309845494876471, 0.06325924320057072, -0.0283697093338637, 1.0099953980813041, 0.021041441191917323, 0.012314014864481998, -0.020507649298898964, 1.330365926242124];
const P3_TO_XYZ = [0.4865709486482162, 0.26566769316909306, 0.1982172852343625, 0.2289745640697488, 0.6917385218365064, 0.079286914093745, 0, 0.04511338185890264, 1.043944368900976];

function oklabToLinear([l, a, b]: Triple): Triple {
  const [x, y, z] = mul([1, 0.3963377774, 0.2158037573, 1, -0.1055613458, -0.0638541728, 1, -0.0894841775, -1.291485548], [l, a, b]);
  return mul([4.0767416621, -3.3077115913, 0.2309699292, -1.2684380046, 2.6097574011, -0.3413193965, -0.0041960863, -0.7034186147, 1.7076147010], [x ** 3, y ** 3, z ** 3]);
}

function labToLinear([l, a, b]: Triple): Triple {
  const fy = (l + 16) / 116;
  const f = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const xyz: Triple = [f(fy + a / 500) * (0.3457 / 0.3585), l > 8 ? fy ** 3 : l / (24389 / 27), f(fy - b / 200) * ((1 - 0.3457 - 0.3585) / 0.3585)];
  return mul(XYZ_TO_RGB, mul(D50_TO_D65, xyz));
}

/** hsl() and hwb(): Chrome keeps these as written when a channel is "none". */
function parseHue(s: string): RGBA | null {
  const m = /^(hsla?|hwb)\(([^()]*)\)$/.exec(s);
  if (!m) return null;
  const [h, p, q, alpha] = m[2].split(/[\s,/]+/).filter(Boolean);
  if (q === undefined) return null;
  const hue = ((num(h) % 360) + 360) % 360;
  // Percentages may be written without the sign.
  const [x, y] = [p, q].map((t) => clamp01(num(t.replace('%', '')) / 100));
  const hsl = (sat: number, l: number) => [0, 8, 4].map((n) => {
    const k = (n + hue / 30) % 12;
    return l - sat * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  });
  const [r, g, b] = m[1] !== 'hwb' ? hsl(x, y) : x + y >= 1 ? [0, 0, 0].map(() => x / (x + y)) : hsl(1, 0.5).map((c) => c * (1 - x - y) + x);
  const a = alpha === undefined ? 1 : clamp01(num(alpha));
  return [r, g, b, a].every(Number.isFinite) ? { r, g, b, a } : null;
}

/** Wide-gamut colour functions, converted to sRGB. Colours outside sRGB are clipped per channel. */
function parseWideColor(s: string): RGBA | null {
  const m = /^(oklab|oklch|lab|lch|color)\(([^()]*)\)$/.exec(s);
  if (!m) return null;
  const [body, alpha] = m[2].split('/');
  const toks = body.trim().split(/\s+/);
  const space = m[1] === 'color' ? toks.shift()! : m[1];
  if (toks.length !== 3) return null;
  const ok = space.startsWith('ok');
  const polar = space.endsWith('lch');
  const isLab = polar || space.endsWith('lab');
  // What 100% stands for in each channel.
  const scale: Triple = !isLab ? [1, 1, 1] : ok ? [1, 0.4, polar ? 360 : 0.4] : [100, polar ? 150 : 125, polar ? 360 : 125];
  const v = toks.map((t, i) => num(t, scale[i])) as Triple;
  if (polar) {
    const h = (v[2] * Math.PI) / 180;
    [v[1], v[2]] = [v[1] * Math.cos(h), v[1] * Math.sin(h)];
  }
  let linear: Triple;
  if (isLab) linear = ok ? oklabToLinear(v) : labToLinear(v);
  else if (space === 'srgb-linear') linear = v;
  else if (space === 'display-p3') linear = mul(XYZ_TO_RGB, mul(P3_TO_XYZ, v.map(decode) as Triple));
  else if (space === 'xyz' || space === 'xyz-d65') linear = mul(XYZ_TO_RGB, v);
  else if (space === 'xyz-d50') linear = mul(XYZ_TO_RGB, mul(D50_TO_D65, v));
  else return null;
  const [r, g, b] = linear.map((c) => clamp01(encode(c)));
  const a = alpha === undefined ? 1 : clamp01(num(alpha));
  return [r, g, b, a].every(Number.isFinite) ? { r, g, b, a } : null;
}

/** Rewrite wide-gamut colours as rgb(), for SVG markup (Figma's reader is not a CSS engine). */
export function plainColors(markup: string): string {
  return markup.replace(/\b(?:oklab|oklch|lab|lch|color|hsla?|hwb)\([^()]*\)/g, (t) => {
    const c = parseColor(t);
    if (!c) return t;
    const rgb = [c.r, c.g, c.b].map((x) => Math.round(x * 255)).join(', ');
    return c.a === 1 ? `rgb(${rgb})` : `rgba(${rgb}, ${c.a})`;
  });
}

/** Parse a computed colour as sRGB. Returns null for colour spaces we cannot convert. */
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
    return { r: clamp01(r), g: clamp01(g), b: clamp01(b), a: alpha !== undefined ? num(alpha) : 1 };
  }
  return parseHue(s) ?? parseWideColor(s);
}

/** Parse a px length. Returns NaN for anything else. */
export function px(s: string | undefined): number {
  if (!s) return NaN;
  const t = s.trim();
  if (t === '0') return 0;
  if (t.endsWith('px')) return parseFloat(t);
  return NaN;
}

/** calc(), min(), max() and clamp() over px, % and plain numbers. NaN for anything else. */
function evalMath(s: string, basis: number): number {
  const toks = s.match(/[a-z]+\(|[\d.]+(?:e[-+]?\d+)?(?:px|%)?|[-+*/(),]|\S/gi) || [];
  let i = 0;
  const sum = (): number => {
    let v = product();
    while (toks[i] === '+' || toks[i] === '-') v = toks[i++] === '+' ? v + product() : v - product();
    return v;
  };
  const product = (): number => {
    let v = value();
    while (toks[i] === '*' || toks[i] === '/') v = toks[i++] === '*' ? v * value() : v / value();
    return v;
  };
  const value = (): number => {
    const t = toks[i++] ?? '';
    if (t === '-') return -value();
    if (t === '+') return value();
    if (t.endsWith('(')) {
      const args = [sum()];
      while (toks[i] === ',') i++, args.push(sum());
      if (toks[i++] !== ')') return NaN;
      if (t === '(' || t === 'calc(') return args.length === 1 ? args[0] : NaN;
      if (t === 'min(') return Math.min(...args);
      if (t === 'max(') return Math.max(...args);
      if (t === 'clamp(' && args.length === 3) return Math.max(args[0], Math.min(args[1], args[2]));
      return NaN;
    }
    if (!/^[\d.]+(e[-+]?\d+)?(px|%)?$/i.test(t)) return NaN;
    return t.endsWith('%') ? (parseFloat(t) / 100) * basis : parseFloat(t);
  };
  const v = sum();
  return i === toks.length ? v : NaN;
}

/** Length, percentage or calc() resolved against `basis`. */
export function lengthPct(s: string, basis: number): number {
  const t = s.trim();
  if (/^(calc|min|max|clamp)\(/.test(t)) return evalMath(t, basis);
  if (t.endsWith('%')) return (parseFloat(t) / 100) * basis;
  return px(t);
}

const COLOR_RE = /^((?!calc|min|max|clamp)[a-z-]+\(|#|transparent$|currentcolor$|[a-z]+$)/i;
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
  if (raw.some((s) => s.pos !== undefined && !Number.isFinite(s.pos))) {
    warn('unsupported gradient stop position');
    return null;
  }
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

/** Fraction of a gradient line; a box with no area has no line to measure against. */
const fraction = (v: number, length: number) => (length > 0 ? v / length : Number.isNaN(v) ? NaN : 0);

function parsePosition(toks: string[], w: number, h: number): { x: number; y: number } {
  // Computed values serialize as "x y" (keywords or lengths/percentages).
  const kw: Record<string, number> = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 };
  let x = 0.5;
  let y = 0.5;
  const vals = toks.filter(Boolean);
  if (vals.length === 1) {
    const t = vals[0];
    if (t === 'top' || t === 'bottom') y = kw[t];
    else x = t in kw ? kw[t] : fraction(lengthPct(t, w), w);
  } else if (vals.length >= 2) {
    let [a, b] = vals;
    if (a === 'top' || a === 'bottom') [a, b] = [b, a];
    x = a in kw ? kw[a] : fraction(lengthPct(a, w), w);
    y = b in kw ? kw[b] : fraction(lengthPct(b, h), h);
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
  // "to right in oklab": keep the direction, blend in sRGB.
  const space = /(?:^|\s)in [a-z0-9-]+(?: (?:shorter|longer|increasing|decreasing) hue)?/;
  if (space.test(args[0])) {
    warn('gradient colour interpolation spaces are not supported');
    args[0] = args[0].replace(space, '').trim();
    if (!args[0]) args.shift();
    if (args.length === 0) return null;
  }
  const first = args[0];
  const firstIsStop = isColorToken(splitTop(first, ' ')[0]) && !/^(to |from |at |circle|ellipse|closest|farthest)/.test(first);

  if (kind === 'linear') {
    let angle = 180;
    if (!firstIsStop) {
      const a = sideAngle(first, w, h);
      if (a !== null) angle = a;
      else if (/^-?[\d.]+(deg|rad|grad|turn)$/.test(first)) angle = angleDeg(first);
    }
    const rad = (angle * Math.PI) / 180;
    const len = Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad));
    const stops = parseStops(firstIsStop ? args : args.slice(1), (t) => fraction(lengthPct(t, len), len), warn);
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
    const stops = parseStops(firstIsStop ? args : args.slice(1), (t) => fraction(lengthPct(t, rx), rx), warn);
    if (![rx, ry, pos.x, pos.y].every(Number.isFinite)) {
      warn('unsupported radial gradient size or position');
      return null;
    }
    // A shape with no size paints only its last colour.
    if (stops && (rx <= 0 || ry <= 0)) return { type: 'solid', color: stops[stops.length - 1].color };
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
    (t) => (/^-?[\d.]+%$/.test(t) ? parseFloat(t) / 100 : /^-?[\d.]/.test(t) ? angleDeg(t) / 360 : lengthPct(t, 1)),
    warn,
  );
  if (![from, pos.x, pos.y].every(Number.isFinite)) {
    warn('unsupported conic gradient angle or position');
    return null;
  }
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
