/** CSS filter functions. Colour functions are worked out per colour; blur() maps to a layer blur. Pure. */
import type { IRNode, Paint, RGBA } from '@iris/ir/types';
import { parseColor, splitTop } from './css';

/** Rows of a 3x4 colour matrix: r, g, b and a constant, applied to sRGB channels. */
type Matrix = number[];
export type Filter = {
  /** The colour functions, as CSS. Empty when there are none. */
  css: string;
  steps: Matrix[];
  opacity: number;
  /** Standard deviation in px. */
  blur: number;
  /** Functions with no equivalent. */
  rest: string[];
};

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const gain = (k: number, c: number): Matrix => [k, 0, 0, c, 0, k, 0, c, 0, 0, k, c];
/** Matrices from the Filter Effects spec. */
const saturate = (s: number): Matrix => [
  0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0,
  0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0,
  0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s, 0,
];
const grayscale = (a: number): Matrix => {
  const s = 1 - a;
  return [
    0.2126 + 0.7874 * s, 0.7152 - 0.7152 * s, 0.0722 - 0.0722 * s, 0,
    0.2126 - 0.2126 * s, 0.7152 + 0.2848 * s, 0.0722 - 0.0722 * s, 0,
    0.2126 - 0.2126 * s, 0.7152 - 0.7152 * s, 0.0722 + 0.9278 * s, 0,
  ];
};
const sepia = (a: number): Matrix => {
  const s = 1 - a;
  return [
    0.393 + 0.607 * s, 0.769 - 0.769 * s, 0.189 - 0.189 * s, 0,
    0.349 - 0.349 * s, 0.686 + 0.314 * s, 0.168 - 0.168 * s, 0,
    0.272 - 0.272 * s, 0.534 - 0.534 * s, 0.131 + 0.869 * s, 0,
  ];
};
const hueRotate = (deg: number): Matrix => {
  const c = Math.cos((deg * Math.PI) / 180);
  const s = Math.sin((deg * Math.PI) / 180);
  return [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928, 0,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283, 0,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072, 0,
  ];
};

export function parseFilter(value: string | undefined): Filter {
  const out: Filter = { css: '', steps: [], opacity: 1, blur: 0, rest: [] };
  if (!value || value === 'none') return out;
  const css: string[] = [];
  for (const f of splitTop(value, ' ')) {
    const [, name, arg] = /^([\w-]+)\(([^]*)\)$/.exec(f) || [];
    const n = parseFloat(arg) / (arg?.trim().endsWith('%') ? 100 : 1);
    let m: Matrix | null = null;
    if (name === 'blur' && Number.isFinite(n)) out.blur = Math.hypot(out.blur, n);
    else if (name === 'opacity' && Number.isFinite(n)) out.opacity *= clamp(n);
    else if (name === 'brightness') m = gain(n, 0);
    else if (name === 'contrast') m = gain(n, 0.5 - n / 2);
    else if (name === 'invert') m = gain(1 - 2 * clamp(n), clamp(n));
    else if (name === 'saturate') m = saturate(n);
    else if (name === 'grayscale') m = grayscale(clamp(n));
    else if (name === 'sepia') m = sepia(clamp(n));
    else if (name === 'hue-rotate' && /deg$/.test(arg)) m = hueRotate(n);
    else out.rest.push(f);
    if (!m) continue;
    if (!m.every(Number.isFinite)) out.rest.push(f);
    else if (m.some((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) > 1e-3)) {
      out.steps.push(m);
      css.push(f);
    }
  }
  out.css = css.join(' ');
  return out;
}

export function filterColor(c: RGBA, steps: Matrix[]): RGBA {
  let { r, g, b } = c;
  for (const m of steps) [r, g, b] = [0, 4, 8].map((i) => clamp(m[i] * r + m[i + 1] * g + m[i + 2] * b + m[i + 3]));
  return { r, g, b, a: c.a };
}

const toCss = (c: RGBA) => {
  const rgb = [c.r, c.g, c.b].map((v) => Math.round(v * 255)).join(', ');
  return c.a === 1 ? `rgb(${rgb})` : `rgba(${rgb}, ${c.a})`;
};

const NOT_COLORS = /^(none|inherit|initial|unset|context-fill|context-stroke|url\(.*)$/i;
const SVG_NAMED: Record<string, string> = { red: '#f00', green: '#008000', blue: '#00f', gray: '#808080', grey: '#808080', yellow: '#ff0', orange: '#ffa500' };

/** Change every colour in SVG markup, including the black a shape has when it names no fill. */
export function mapSvgColors(markup: string, map: (c: RGBA) => RGBA): string {
  const one = (v: string): string => {
    const t = v.trim();
    if (NOT_COLORS.test(t)) return v;
    const c = /^currentcolor$/i.test(t) ? { r: 0, g: 0, b: 0, a: 1 } : parseColor(SVG_NAMED[t.toLowerCase()] ?? t);
    return c ? toCss(map(c)) : v;
  };
  const PROPS = 'fill|stroke|stop-color|flood-color';
  return markup
    .replace(new RegExp(`(\\s(?:${PROPS})\\s*=\\s*)("|')(.*?)\\2`, 'gi'), (_m, pre: string, q: string, v: string) => `${pre}${q}${one(v)}${q}`)
    .replace(new RegExp(`((?:^|[;{"'\\s])(?:${PROPS})\\s*:\\s*)([^;}"'!]+)`, 'gi'), (_m, pre: string, v: string) => `${pre}${one(v)}`)
    .replace(/<svg\b[^>]*>/i, (tag) => (/\sfill\s*=/i.test(tag) ? tag : tag.replace(/^<svg/i, `<svg fill="${toCss(map({ r: 0, g: 0, b: 0, a: 1 }))}"`)));
}

const FILTER_MARK = '#iris-filter=';
/** An image changed by a filter is an asset of its own. */
export const filteredSrc = (src: string, css: string) => {
  const { url, filter } = splitFilteredSrc(src);
  return `${url}${FILTER_MARK}${filter ? `${filter} ` : ''}${css}`;
};
export function splitFilteredSrc(src: string): { url: string; filter: string } {
  const i = src.lastIndexOf(FILTER_MARK);
  return i < 0 ? { url: src, filter: '' } : { url: src.slice(0, i), filter: src.slice(i + FILTER_MARK.length) };
}

/** Apply colour functions to all that a node paints. `skip`: nodes that are photographed with the filter on. */
export function filterNode(n: IRNode, f: Filter, skip: (n: IRNode) => boolean): void {
  if (!f.steps.length) return;
  const color = (c: RGBA) => filterColor(c, f.steps);
  const paint = (p: Paint): Paint => (p.type === 'solid' ? { ...p, color: color(p.color) } : { ...p, stops: p.stops.map((s) => ({ ...s, color: color(s.color) })) });
  if (n.type === 'frame') {
    n.fills = n.fills.map(paint);
    for (const s of ['top', 'right', 'bottom', 'left'] as const) n.borders[s].color = color(n.borders[s].color);
    n.shadows = n.shadows.map((s) => ({ ...s, color: color(s.color) }));
    n.children.forEach((c) => filterNode(c, f, skip));
  } else if (n.type === 'text') {
    // In place: the capture keeps references to the runs.
    for (const r of n.runs) r.color = color(r.color);
    n.textShadows = n.textShadows.map((s) => ({ ...s, color: color(s.color) }));
    if (n.background) n.background = { ...n.background, paints: n.background.paints.map(paint) };
  } else if (n.type === 'svg') n.markup = mapSvgColors(n.markup, color);
  else if (n.src && !skip(n)) n.src = filteredSrc(n.src, f.css);
}
