/// <reference types="@figma/plugin-typings/plugin-api" />
/** IR gradients and shadows -> Figma paints and effects. Pure, no figma global. */
import type { Box, ConicPaint, GradientStop, LinearPaint, RadialPaint, RGBA, Shadow } from '@iris/ir/types';

type Gradient = LinearPaint | RadialPaint | ConicPaint;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mix = (a: RGBA, b: RGBA, t: number): RGBA => ({
  r: lerp(a.r, b.r, t),
  g: lerp(a.g, b.g, t),
  b: lerp(a.b, b.b, t),
  a: lerp(a.a, b.a, t),
});

/**
 * CSS interpolates premultiplied colours, Figma does not: a fade to `transparent` (transparent black)
 * would turn grey. Give each fully transparent stop the RGB of its neighbour, one copy per side.
 */
function unpremultiply(stops: GradientStop[]): GradientStop[] {
  const out: GradientStop[] = [];
  stops.forEach((s, i) => {
    if (s.color.a > 0) {
      out.push(s);
      return;
    }
    const near = [stops[i - 1], stops[i + 1]].filter((n) => n && n.color.a > 0);
    if (near.length === 0) out.push(s);
    for (const n of near) out.push({ position: s.position, color: { ...n.color, a: 0 } });
  });
  return out;
}

/** Figma stop positions must be within 0..1: cut the gradient there, interpolating the end colours. */
export function clampStops(input: GradientStop[]): GradientStop[] {
  const stops = unpremultiply(input);
  const at = (p: number): RGBA => {
    const i = stops.findIndex((s) => s.position >= p);
    if (i === -1) return stops[stops.length - 1].color;
    if (i === 0) return stops[0].color;
    const a = stops[i - 1];
    const b = stops[i];
    return mix(a.color, b.color, (p - a.position) / (b.position - a.position));
  };
  const out = stops.filter((s) => s.position >= 0 && s.position <= 1);
  if (stops[0].position < 0 && !out.some((s) => s.position === 0)) out.unshift({ position: 0, color: at(0) });
  if (stops[stops.length - 1].position > 1 && !out.some((s) => s.position === 1)) out.push({ position: 1, color: at(1) });
  if (out.length === 1) out.push({ ...out[0] });
  return out;
}

/** Node space (0..1 on both axes) -> Figma gradient space, for a w x h box. */
export function gradientTransform(p: Gradient, w: number, h: number): Transform {
  if (p.type === 'linear') {
    // Figma reads position along x. CSS: the line through the centre at `angle`, 0 = up, clockwise.
    const rad = (p.angle * Math.PI) / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    const len = Math.abs(w * sin) + Math.abs(h * cos) || 1;
    const across = Math.abs(w * cos) + Math.abs(h * sin) || 1;
    return [
      [(w * sin) / len, (-h * cos) / len, 0.5 - (w * sin - h * cos) / (2 * len)],
      [(w * cos) / across, (h * sin) / across, 0.5 - (w * cos + h * sin) / (2 * across)],
    ];
  }
  const { x: cx, y: cy } = p.center;
  if (p.type === 'radial') {
    // Figma's ending shape is centred on (0.5, 0.5) with radius 0.5.
    const sx = w / (2 * Math.max(p.radius.x, 0.01));
    const sy = h / (2 * Math.max(p.radius.y, 0.01));
    return [
      [sx, 0, 0.5 - cx * sx],
      [0, sy, 0.5 - cy * sy],
    ];
  }
  // Figma's angular gradient starts at 3 o'clock, CSS at 12 o'clock. One scale for both axes keeps angles true.
  const rad = ((p.from - 90) * Math.PI) / 180;
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);
  const s = Math.max(w, h) || 1;
  const a = (cos * w) / s;
  const b = (sin * h) / s;
  const c = (-sin * w) / s;
  const d = (cos * h) / s;
  return [
    [a, b, 0.5 - a * cx - b * cy],
    [c, d, 0.5 - c * cx - d * cy],
  ];
}

const TYPES = { linear: 'GRADIENT_LINEAR', radial: 'GRADIENT_RADIAL', conic: 'GRADIENT_ANGULAR' } as const;

export function gradientPaint(p: Gradient, w: number, h: number): GradientPaint {
  return { type: TYPES[p.type], gradientTransform: gradientTransform(p, w, h), gradientStops: clampStops(p.stops) };
}

/** The same gradient on a node that covers only part (`node`) of the gradient's box (`box`). */
export function gradientWithin(p: Gradient, box: Box, node: Box): GradientPaint {
  const paint = gradientPaint(p, box.width, box.height);
  const [sx, sy] = [node.width / box.width, node.height / box.height];
  const [dx, dy] = [(node.x - box.x) / box.width, (node.y - box.y) / box.height];
  const row = ([a, b, c]: readonly [number, number, number]): [number, number, number] => [a * sx, b * sy, a * dx + b * dy + c];
  return { ...paint, gradientTransform: [row(paint.gradientTransform[0]), row(paint.gradientTransform[1])] };
}

/** CSS lists the top shadow first; Figma draws later effects on top. */
export function shadowEffects(shadows: Shadow[], withSpread: boolean): (DropShadowEffect | InnerShadowEffect)[] {
  return [...shadows].reverse().map((s) => ({
    type: s.inset ? 'INNER_SHADOW' : 'DROP_SHADOW',
    color: s.color,
    offset: { x: s.x, y: s.y },
    radius: s.blur,
    ...(withSpread && s.spread !== 0 ? { spread: s.spread } : {}),
    visible: true,
    blendMode: 'NORMAL',
  }));
}
