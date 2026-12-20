import { describe, expect, it } from 'vitest';
import { elementName, imageName, isMeaningfulClass, svgName, textName } from '../packages/ir/src';

describe('layer naming', () => {
  it('follows the priority order', () => {
    expect(elementName({ tag: 'div', attrs: { 'data-figma-name': 'Hero', id: 'x' }, classes: ['card'] })).toBe('Hero');
    expect(elementName({ tag: 'div', attrs: { id: 'main' }, classes: ['card'] })).toBe('main');
    expect(elementName({ tag: 'div', attrs: {}, classes: ['flex', 'p-4', 'css-1x2y3z', 'card'] })).toBe('card');
    expect(elementName({ tag: 'div', attrs: { role: 'dialog' }, classes: ['mt-2'] })).toBe('dialog');
    expect(elementName({ tag: 'NAV', attrs: {}, classes: [] })).toBe('nav');
    expect(elementName({ tag: 'span', attrs: {}, classes: [] })).toBe('span');
  });
  it('ignores utility and hashed classes', () => {
    for (const c of ['flex', 'p-4', 'md:flex', 'hover:bg-red-500', 'w-[13px]', 'css-1x2y3z', 'sc-abc123', 'jsx-123456', 'Button_root__a1b2c', 'text-sm', 'rounded-lg', 'shadow', 'border']) {
      expect(isMeaningfulClass(c), c).toBe(false);
    }
    for (const c of ['card', 'card__title', 'hero', 'box', 'nav-item', 'btn-primary']) expect(isMeaningfulClass(c), c).toBe(true);
  });
  it('names text, svg and images', () => {
    expect(textName('  Hello   world  ')).toBe('Hello world');
    expect(textName('x'.repeat(60)).length).toBe(40);
    expect(svgName({ tag: 'svg', attrs: {}, classes: [], title: 'Star' })).toBe('Star');
    expect(svgName({ tag: 'svg', attrs: { 'aria-label': 'Close' }, classes: [] })).toBe('Close');
    expect(imageName({ tag: 'img', attrs: { alt: 'Avatar' }, classes: [] })).toBe('Avatar');
    expect(imageName({ tag: 'img', attrs: {}, classes: [], src: 'https://x.com/a/b/photo%201.jpg?x=1' })).toBe('photo 1.jpg');
  });
});
