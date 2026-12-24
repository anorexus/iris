import { describe, expect, it } from 'vitest';
import { sizeSvg, svgSize } from '../packages/extension/src/capture/build';
import { lengthPct, parseColor, parseGradient, parseShadows, plainColors, splitTop } from '../packages/extension/src/capture/css';

describe('css parsers', () => {
  it('colours', () => {
    expect(parseColor('rgb(255, 0, 0)')).toEqual({ r: 1, g: 0, b: 0, a: 1 });
    expect(parseColor('rgba(0, 0, 0, 0.35)')).toEqual({ r: 0, g: 0, b: 0, a: 0.35 });
    expect(parseColor('rgb(0 0 0 / 50%)')).toEqual({ r: 0, g: 0, b: 0, a: 0.5 });
    expect(parseColor('color(srgb 1 0.5 0 / 0.2)')).toEqual({ r: 1, g: 0.5, b: 0, a: 0.2 });
    expect(parseColor('color(prophoto-rgb 0.5 0.4 0.3)')).toBeNull();
    expect(parseColor('oklch(0 0 none / 0.54)')).toEqual({ r: 0, g: 0, b: 0, a: 0.54 });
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
  it('gradient stops always get a position', () => {
    const parse = (g: string, w = 100, h = 100) => parseGradient(g, w, h, () => undefined);
    expect(parse('linear-gradient(rgb(255, 255, 255) calc(100% - 32px), rgba(0, 0, 0, 0) 100%)')).toMatchObject({ stops: [{ position: 0.68 }, { position: 1 }] });
    expect(parse('linear-gradient(to right in oklab, oklch(0.7 0.1 200) 0%, rgb(0, 0, 0) 100%)')).toMatchObject({ angle: 90, stops: [{ position: 0 }, { position: 1 }] });
    expect(parse('linear-gradient(in oklab, rgb(0, 0, 0), rgb(255, 0, 0))')).toMatchObject({ angle: 180, stops: [{ position: 0 }, { position: 1 }] });
    expect(parse('radial-gradient(oklab(0.5 0 0 / 0.5) 1px, rgba(0, 0, 0, 0) 0px)')).toMatchObject({ type: 'radial', stops: [{ color: { a: 0.5 } }, { color: { a: 0 } }] });
    expect(parse('linear-gradient(hsl(none 0% 0% / 0) 10%, rgb(0, 0, 0) 85%)')).toMatchObject({ stops: [{ position: 0.1, color: { a: 0 } }, { position: 0.85 }] });
    const unknown: string[] = [];
    expect(parseGradient('linear-gradient(new-color(1 2 3) 0%, black)', 10, 10, (w) => unknown.push(w))).toBeNull();
    expect(unknown).toEqual(['unsupported gradient colour new-color(1 2 3)']);
    // No size, no gradient line: still valid numbers.
    for (const g of ['linear-gradient(red-ish 1px, black)', 'linear-gradient(black 5px, white)', 'radial-gradient(100% 33% at 0% 100%, black 0%, white)', 'conic-gradient(at 5px 5px, black, white)']) {
      const p = parse(g, 0, 0);
      expect(JSON.stringify(p), g).not.toContain('null,');
      if (p && 'stops' in p) expect(p.stops.every((s) => Number.isFinite(s.position)), g).toBe(true);
    }
    expect(parse('radial-gradient(0px at 50% 50%, black, white)')).toMatchObject({ type: 'solid', color: { r: 1 } });
    const warns: string[] = [];
    expect(parseGradient('linear-gradient(black 2foo, white)', 10, 10, (w) => warns.push(w))).toBeNull();
    expect(warns).toHaveLength(1);
  });
  it('calc lengths', () => {
    expect(lengthPct('calc(50% + 10px)', 200)).toBe(110);
    expect(lengthPct('calc(-1 * (100% - 32px) / 2)', 100)).toBe(-34);
    expect(lengthPct('min(50%, 20px)', 100)).toBe(20);
    expect(lengthPct('clamp(10px, 5%, 30px)', 100)).toBe(10);
    expect(lengthPct('calc(1em + 2px)', 100)).toBeNaN();
  });
  it('rewrites colours in SVG markup', () => {
    expect(plainColors('<path fill="oklch(1 0 0)" stroke="lab(0 0 0 / 0.5)" id="color"/>')).toBe('<path fill="rgb(255, 255, 255)" stroke="rgba(0, 0, 0, 0.5)" id="color"/>');
  });
  it('SVG sizes', () => {
    expect(svgSize('<svg width="12" height="6px" viewBox="0 0 1 1">')).toEqual({ width: 12, height: 6, ratio: 2 });
    expect(svgSize('<svg viewBox="0 0 24 12">')).toEqual({ ratio: 2 });
    expect(svgSize('<svg width="100%" height="10" viewBox="0 0 24 12">')).toEqual({ width: 20, height: 10, ratio: 2 });
    expect(svgSize('<svg>')).toEqual({});
    // Resized without a viewBox: one is added, so the drawing scales too.
    expect(sizeSvg('<svg width="48" height="48"><g/></svg>', 24, 24)).toContain('viewBox="0 0 48 48"');
    expect(sizeSvg('<svg viewBox="0 0 9 9"/>', 24, 24)).not.toContain('0 0 48');
  });
  it('splitTop', () => {
    expect(splitTop('a(b, c), d', ',')).toEqual(['a(b, c)', 'd']);
  });
});
