import { describe, expect, it } from 'vitest';
import { parseColor, parseGradient, parseShadows, splitTop } from '../packages/extension/src/capture/css';

describe('css parsers', () => {
  it('colours', () => {
    expect(parseColor('rgb(255, 0, 0)')).toEqual({ r: 1, g: 0, b: 0, a: 1 });
    expect(parseColor('rgba(0, 0, 0, 0.35)')).toEqual({ r: 0, g: 0, b: 0, a: 0.35 });
    expect(parseColor('rgb(0 0 0 / 50%)')).toEqual({ r: 0, g: 0, b: 0, a: 0.5 });
    expect(parseColor('color(srgb 1 0.5 0 / 0.2)')).toEqual({ r: 1, g: 0.5, b: 0, a: 0.2 });
    expect(parseColor('oklch(0.7 0.1 200)')).toBeNull();
  });
  it('shadows', () => {
    const s = parseShadows('rgba(0, 0, 0, 0.2) 0px 4px 6px 0px, rgb(255, 0, 0) 1px 2px 3px 4px inset', () => undefined);
    expect(s).toEqual([
      { inset: false, x: 0, y: 4, blur: 6, spread: 0, color: { r: 0, g: 0, b: 0, a: 0.2 } },
      { inset: true, x: 1, y: 2, blur: 3, spread: 4, color: { r: 1, g: 0, b: 0, a: 1 } },
    ]);
  });
  it('gradients', () => {
    const lin = parseGradient('linear-gradient(135deg, rgb(238, 242, 255) 0%, rgb(253, 242, 248) 100%)', 100, 100, () => undefined);
    expect(lin).toMatchObject({ type: 'linear', angle: 135, stops: [{ position: 0 }, { position: 1 }] });
    const def = parseGradient('linear-gradient(rgb(0, 0, 0), rgb(255, 255, 255), rgb(0, 0, 0))', 10, 10, () => undefined);
    expect(def && 'stops' in def && def.stops.map((s) => s.position)).toEqual([0, 0.5, 1]);
    const corner = parseGradient('linear-gradient(to right bottom, rgb(255, 0, 0), rgb(0, 0, 255))', 100, 100, () => undefined);
    expect(corner).toMatchObject({ angle: 135 });
    const rad = parseGradient('radial-gradient(circle at 30% 30%, rgb(253, 230, 138), rgb(249, 115, 22) 70%)', 100, 100, () => undefined);
    expect(rad).toMatchObject({ type: 'radial', shape: 'circle', center: { x: 0.3, y: 0.3 } });
    const warns: string[] = [];
    expect(parseGradient('repeating-linear-gradient(red, blue 10px)', 10, 10, (w) => warns.push(w))).toBeNull();
    expect(warns.length).toBe(1);
  });
  it('splitTop', () => {
    expect(splitTop('a(b, c), d', ',')).toEqual(['a(b, c)', 'd']);
  });
});
