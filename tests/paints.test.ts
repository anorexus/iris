import { describe, expect, it } from 'vitest';
import { clampStops, gradientTransform, shadowEffects } from '../packages/plugin/src/paints';

/** Gradient-space position of the point (u, v) of the node, both 0..1. */
const at = (m: number[][], u: number, v: number) => m.map(([a, b, c]) => a * u + b * v + c);
const near = (got: number[], want: number[]) => got.forEach((g, i) => expect(g).toBeCloseTo(want[i], 9));
const red = { r: 1, g: 0, b: 0, a: 1 };
const blue = { r: 0, g: 0, b: 1, a: 1 };

describe('gradient transforms', () => {
  it('linear: position runs along the CSS angle', () => {
    const m = gradientTransform({ type: 'linear', angle: 180, stops: [] }, 200, 100); // to bottom
    expect(at(m, 0.3, 0)[0]).toBeCloseTo(0, 9);
    expect(at(m, 0.7, 1)[0]).toBeCloseTo(1, 9);
    near(at(gradientTransform({ type: 'linear', angle: 90, stops: [] }, 200, 100), 0.25, 0.75), [0.25, 0.75]); // identity
    const d = gradientTransform({ type: 'linear', angle: 135, stops: [] }, 100, 100);
    expect(at(d, 0, 0)[0]).toBeCloseTo(0, 9);
    expect(at(d, 1, 1)[0]).toBeCloseTo(1, 9);
  });
  it('radial: centre and ending radius', () => {
    const m = gradientTransform({ type: 'radial', shape: 'circle', center: { x: 0.3, y: 0.3 }, radius: { x: 50, y: 50 }, stops: [] }, 200, 100);
    near(at(m, 0.3, 0.3), [0.5, 0.5]);
    near(at(m, 0.55, 0.3), [1, 0.5]); // 50px right of the centre
    near(at(m, 0.3, 0.8), [0.5, 1]); // 50px below
  });
  it('conic: starts at 12 o\'clock plus `from`, clockwise, with true angles', () => {
    const conic = (from: number) => gradientTransform({ type: 'conic', from, center: { x: 0.5, y: 0.5 }, stops: [] }, 200, 100);
    near(at(conic(0), 0.5, 0), [0.75, 0.5]); // up -> Figma's start (+x)
    near(at(conic(0), 0.75, 0.5), [0.5, 0.75]); // right -> a quarter turn on
    near(at(conic(90), 0.75, 0.5), [0.75, 0.5]);
  });
});

describe('stops and shadows', () => {
  it('cuts stops outside 0..1 with interpolated colours', () => {
    const s = clampStops([{ position: -1, color: red }, { position: 3, color: blue }]);
    expect(s.map((x) => x.position)).toEqual([0, 1]);
    expect(s[0].color.r).toBeCloseTo(0.75, 9);
    expect(s[1].color.b).toBeCloseTo(0.5, 9);
    expect(clampStops([{ position: 1.2, color: red }, { position: 1.5, color: blue }])).toHaveLength(2);
  });
  it('fading to transparent keeps the neighbour colour', () => {
    const s = clampStops([{ position: 0, color: red }, { position: 1, color: { r: 0, g: 0, b: 0, a: 0 } }]);
    expect(s[1].color).toEqual({ ...red, a: 0 });
  });
  it('reverses the CSS order and keeps spread only when asked', () => {
    const sh = [
      { inset: false, x: 0, y: 1, blur: 2, spread: 3, color: red },
      { inset: true, x: 0, y: 0, blur: 4, spread: 0, color: blue },
    ];
    expect(shadowEffects(sh, true)).toMatchObject([{ type: 'INNER_SHADOW', radius: 4 }, { type: 'DROP_SHADOW', spread: 3 }]);
    expect(shadowEffects(sh, false)[1]).not.toHaveProperty('spread');
  });
});
