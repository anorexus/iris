import { describe, expect, it } from 'vitest';
import { fitText, pinLines } from '../packages/plugin/src/autofit';
import { diffPixels } from '../packages/plugin/src/diff';

const run = { start: 0, end: 10, lineHeight: 20, letterSpacing: 1 };
const line = (width: number) => ({ start: 0, end: 10, width });

describe('auto-correct', () => {
  it('single line: adjusts letter spacing and keeps the right edge', () => {
    let spacing = 0;
    const t = {
      textAutoResize: 'WIDTH_AND_HEIGHT', x: 0, width: 98,
      setRangeLetterSpacing(_s: number, _e: number, v: { value: number }) { spacing = v.value; this.width = 100; },
    };
    expect(fitText(t as never, { align: 'RIGHT', characters: 'abcdefghij', lines: [line(100)], runs: [run] } as never)).toBe(true);
    expect(spacing).toBeCloseTo(1.2, 9);
    expect(t.x).toBe(-2);
  });

  const wrapping = (fitsFrom: number) => ({
    textAutoResize: 'HEIGHT', x: 10, width: 100, height: 60,
    resize(w: number) { this.width = w; this.height = w >= fitsFrom ? 40 : 60; },
  });
  const two = { align: 'CENTER', characters: 'abcdefghij', lines: [line(90), line(90)], runs: [run] } as never;

  it('several lines: widens until the line count matches, around the alignment point', () => {
    const t = wrapping(101);
    expect(fitText(t as never, two)).toBe(true);
    expect(t.width).toBeCloseTo(101, 6);
    expect(t.x).toBeCloseTo(9.5, 6);
  });

  it('gives up beyond 5% and restores the width', () => {
    const t = wrapping(120);
    expect(fitText(t as never, two)).toBe(false);
    expect([t.width, t.x]).toEqual([100, 10]);
  });
});

describe('line pinning', () => {
  const ir = (characters: string, starts: number[], align = 'LEFT') =>
    ({ characters, align, lines: starts.map((start) => ({ start })) }) as never;
  it('turns the browser wraps into soft breaks without moving offsets', () => {
    expect(pinLines(ir('one two three', [0, 4, 8]))).toBe('one\u2028two\u2028three');
    expect(pinLines(ir('one\ntwo', [0, 4]))).toBe('one\ntwo');
  });
  it('leaves single lines, justified text and unspaced wraps to Figma', () => {
    expect(pinLines(ir('one two', [0]))).toBeNull();
    expect(pinLines(ir('one two', [0, 4], 'JUSTIFIED'))).toBeNull();
    expect(pinLines(ir('well-known', [0, 5]))).toBeNull();
  });
});

describe('diff', () => {
  it('scores the share of matching pixels and marks the others', () => {
    const a = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]);
    const b = new Uint8ClampedArray([250, 250, 250, 255, 255, 255, 255, 255]);
    const out = new Uint8ClampedArray(8);
    expect(diffPixels(a, b, out)).toBe(50);
    expect([...out.slice(4)]).toEqual([230, 0, 40, 255]);
  });
});

describe('ignored areas', () => {
  it('leaves ignored pixels out of the score', () => {
    const a = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]);
    const b = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]);
    expect(diffPixels(a, b, new Uint8ClampedArray(8), 2, [{ x: 0, y: 0, width: 1, height: 1 }])).toBe(100);
  });
});
