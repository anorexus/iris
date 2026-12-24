import { describe, expect, it } from 'vitest';
import { indexFonts, matchFont, parseStyle, pickWeight, fontLink } from '../packages/plugin/src/fonts';
import { MAC_FONTS } from './figma-mock';

const idx = indexFonts(MAC_FONTS);

describe('font matching', () => {
  it('parses Figma style names', () => {
    expect(parseStyle('Semi Bold Italic')).toMatchObject({ weight: 600, italic: true });
    expect(parseStyle('ExtraBold')).toMatchObject({ weight: 800, italic: false });
    expect(parseStyle('Regular')).toMatchObject({ weight: 400 });
    expect(parseStyle('Condensed Bold')).toMatchObject({ weight: 700, width: true });
    expect(parseStyle('Bold Oblique')).toMatchObject({ weight: 700, italic: true });
  });
  it('follows the CSS weight fallback order', () => {
    expect(pickWeight(600, [400, 700])).toBe(700);
    expect(pickWeight(500, [400, 700])).toBe(400);
    expect(pickWeight(400, [300, 500])).toBe(500);
    expect(pickWeight(300, [400, 700])).toBe(400);
    expect(pickWeight(300, [200, 400])).toBe(200);
    expect(pickWeight(900, [400, 700])).toBe(700);
  });
  it('reports exact, substitute and missing', () => {
    expect(matchFont({ family: 'Georgia', weight: 700, style: 'italic' }, idx)).toMatchObject({ font: { family: 'Georgia', style: 'Bold Italic' }, status: 'exact' });
    expect(matchFont({ family: 'Arial', weight: 600, style: 'normal' }, idx)).toMatchObject({ font: { family: 'Arial', style: 'Bold' }, status: 'substitute' });
    expect(matchFont({ family: 'Helvetica', weight: 400, style: 'italic' }, idx)).toMatchObject({ font: { style: 'Oblique' }, status: 'exact' });
    expect(matchFont({ family: 'Helvetica Neue', weight: 700, style: 'normal' }, idx).font.style).toBe('Bold'); // not "Condensed Bold"
    const m = matchFont({ family: 'Inter Web', weight: 700, style: 'normal' }, idx, { cssFamily: '"Inter Web", Verdana, sans-serif' });
    expect(m).toMatchObject({ font: { family: 'Verdana', style: 'Bold' }, status: 'missing' });
    expect(matchFont({ family: 'Nope', weight: 400, style: 'normal' }, idx)).toMatchObject({ font: { family: 'Inter', style: 'Regular' }, status: 'missing' });
  });
  it('recognises a variable font that Chrome names after its default instance', () => {
    const fonts = indexFonts(['Light', 'Regular', 'Medium'].flatMap((style) => [{ family: 'Manrope', style }, { family: 'Space Grotesk', style }]).concat(MAC_FONTS));
    const match = (family: string, weight: number, cssFamily?: string) => matchFont({ family, weight, style: 'normal' }, fonts, { cssFamily });
    expect(match('Manrope ExtraLight Medium', 500, 'Manrope, sans-serif')).toEqual({ font: { family: 'Manrope', style: 'Medium' }, status: 'exact', note: '' });
    expect(match('Manrope ExtraLight', 400, 'Manrope, sans-serif')).toMatchObject({ font: { style: 'Regular' }, status: 'exact' });
    expect(match('Space Grotesk Light Light', 300, '"Space Grotesk", sans-serif')).toMatchObject({ font: { family: 'Space Grotesk', style: 'Light' }, status: 'exact' });
    expect(match('Manrope ExtraLight Bold', 700, 'Manrope')).toMatchObject({ font: { family: 'Manrope' }, status: 'substitute' });
    // A different family that only starts with the same words is still missing.
    expect(match('Manrope Display', 400, 'Manrope')).toMatchObject({ status: 'missing' });
    const noBlack = indexFonts(MAC_FONTS.filter((x) => x.family !== 'Arial Black'));
    expect(matchFont({ family: 'Arial Black', weight: 400, style: 'normal' }, noBlack, { cssFamily: '"Arial Black", Arial' })).toMatchObject({ font: { family: 'Arial' }, status: 'missing' });
  });
  it('maps generic families to a concrete font of the same kind', () => {
    // Chrome reports a textarea's default font as the generic "monospace".
    expect(matchFont({ family: 'monospace', weight: 400, style: 'normal' }, idx, { cssFamily: 'monospace' }).font).toEqual({ family: 'Menlo', style: 'Regular' });
    expect(matchFont({ family: 'Nope', weight: 700, style: 'normal' }, idx, { cssFamily: 'Nope, serif' }).font).toEqual({ family: 'Times', style: 'Bold' });
    expect(matchFont({ family: 'Nope', weight: 400, style: 'normal' }, idx, { cssFamily: 'Nope, ui-monospace' }).font.family).toBe('Menlo');
  });
});

describe('fontLink', () => {
  it('links families that are on Google Fonts', () => {
    expect(fontLink('Open Sans')).toBe('https://fonts.google.com/specimen/Open+Sans');
    expect(fontLink('inter variable')).toBe('https://fonts.google.com/specimen/Inter');
  });
  it('gives no link for other fonts', () => {
    expect(fontLink('Segoe UI')).toBeUndefined();
    expect(fontLink('constructor')).toBeUndefined();
  });
});
