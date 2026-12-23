import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import type { Capture, LayoutHints } from '../packages/ir/src';
import { inferLayout, type Rect } from '../packages/plugin/src/autolayout';
import { buildCapture } from '../packages/plugin/src/builder';
import { fontReport } from '../packages/plugin/src/fonts';
import { launch, captureFixture } from './browser';
import { MAC_FONTS, MockFigma, MockNode } from './figma-mock';

const block: LayoutHints = { display: 'block', padding: [0, 0, 0, 0], position: 'static' };
const flex = (o: Partial<LayoutHints>): LayoutHints => ({ ...block, display: 'flex', flexDirection: 'row', ...o });
const box = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const infer = (w: number, h: number, items: Rect[], hints = block, strokes: [number, number, number, number] = [0, 0, 0, 0]) =>
  inferLayout({ width: w, height: h }, items, strokes, hints.padding, hints);

describe('inferLayout', () => {
  it('plain blocks become a column with measured gap and padding', () => {
    expect(infer(200, 120, [box(10, 10, 180, 40), box(10, 60, 180, 40)])).toEqual({
      mode: 'VERTICAL', primary: 'MIN', counter: 'MIN', gap: 10, padding: [10, 10, 20, 10],
    });
  });

  it('flex centring keeps the CSS padding instead of the leftover space', () => {
    expect(infer(200, 100, [box(80, 40, 40, 20)], flex({ justifyContent: 'center', alignItems: 'center', padding: [8, 16, 8, 16] }))).toEqual({
      mode: 'HORIZONTAL', primary: 'CENTER', counter: 'CENTER', gap: 0, padding: [8, 16, 8, 16],
    });
  });

  it('text measured slightly wider by Figma still gets the CSS padding', () => {
    expect(infer(200, 100, [box(80, 40, 40.8, 20)], flex({ justifyContent: 'center', alignItems: 'center', padding: [8, 16, 8, 16] }))).toMatchObject({
      primary: 'CENTER', counter: 'CENTER', padding: [8, 16, 8, 16],
    });
  });

  it('space-between and mixed heights', () => {
    const l = infer(300, 60, [box(20, 10, 50, 40), box(230, 20, 50, 20)], flex({ justifyContent: 'space-between', alignItems: 'center', padding: [10, 20, 10, 20] }));
    expect(l).toMatchObject({ mode: 'HORIZONTAL', primary: 'SPACE_BETWEEN', counter: 'CENTER', padding: [10, 20, 10, 20] });
  });

  it('strokes are not counted as padding', () => {
    expect(infer(100, 100, [box(12, 12, 76, 76)], { ...block, padding: [10, 10, 10, 10] }, [2, 2, 2, 2])!.padding).toEqual([10, 10, 10, 10]);
  });

  it('content may overflow the end, not the start', () => {
    expect(infer(100, 50, [box(0, 0, 80, 50), box(80, 0, 80, 50)], flex({}))).toMatchObject({ mode: 'HORIZONTAL', primary: 'MIN' });
    expect(infer(100, 50, [box(-20, 0, 80, 50)])).toBeNull();
  });

  it.each([
    ['uneven gaps', [box(0, 0, 10, 10), box(0, 20, 10, 10), box(0, 60, 10, 10)]],
    ['overlap', [box(0, 0, 50, 50), box(10, 10, 50, 50)]],
    ['two rows', [box(0, 0, 40, 10), box(50, 0, 40, 10), box(0, 20, 40, 10)]],
    ['layer order against position', [box(0, 50, 10, 10), box(0, 0, 10, 10)]],
    ['nothing', []],
  ])('%s: no auto layout', (_, items) => {
    expect(infer(100, 100, items as Rect[])).toBeNull();
  });
});

const FIXTURES = ['boxes', 'typography', 'fonts-webfont', 'card', 'flex', 'svg-icons', 'pseudo-elements', 'landing', 'table-email', 'broken-input', 'autolayout'];
let browser: Browser;
const caps = new Map<string, Capture>();
beforeAll(async () => {
  browser = await launch();
  await Promise.all(FIXTURES.map(async (f) => {
    const { page, result } = await captureFixture(browser, f);
    caps.set(f, JSON.parse(JSON.stringify(result)));
    await page.close();
  }));
}, 120_000);
afterAll(async () => browser?.close());

async function build(name: string, autoLayout: boolean, figma = new MockFigma(MAC_FONTS)) {
  const c = caps.get(name)!;
  const fonts = new Map(fontReport(c, MAC_FONTS).map((e) => [e.key, e.font]));
  const res = await buildCapture(figma as never, c, { fonts, autoLayout, autoCorrect: true, yieldFn: async () => undefined });
  return { res, root: res.root as unknown as MockNode };
}
const nodes = (n: MockNode): MockNode[] => [n, ...n.children.flatMap(nodes)];
const mode = (n: MockNode) => n.props.layoutMode;
const geometry = (n: MockNode) => [n.x, n.y, n.width, n.height];

describe('auto layout import', () => {
  it.each(FIXTURES)('%s: every layer stays within half a pixel of its parent-relative place', async (name) => {
    const plain = nodes((await build(name, false)).root);
    const { res, root } = await build(name, true);
    const auto = nodes(root);
    expect(res.failed).toBe(0);
    expect(res.autoLayouts).toBeGreaterThan(0);
    expect(auto.filter((n) => n.type === 'FRAME' && mode(n) !== 'NONE')).toHaveLength(res.autoLayouts);
    expect(auto).toHaveLength(plain.length);
    auto.forEach((n, i) => geometry(n).forEach((v, k) => expect(Math.abs(v - geometry(plain[i])[k]), n.name).toBeLessThanOrEqual(0.51)));
  });

  it('is off unless asked for', async () => {
    const { res, root } = await build('flex', false);
    expect(res.autoLayouts).toBe(0);
    expect(nodes(root).every((n) => n.type !== 'FRAME' || mode(n) === 'NONE')).toBe(true);
  });

  it('flex: nav and column become auto layout, the grid does not', async () => {
    const all = nodes((await build('flex', true)).root);
    const find = (cls: string) => all.find((n) => JSON.parse(n.getPluginData('iris')).selector.endsWith(cls))!;
    expect(find('> nav').props).toMatchObject({ layoutMode: 'HORIZONTAL', primaryAxisAlignItems: 'SPACE_BETWEEN', counterAxisAlignItems: 'CENTER', paddingLeft: 24 });
    expect(find('body > div:nth-of-type(2)').props).toMatchObject({ layoutMode: 'VERTICAL', itemSpacing: 8, paddingTop: 16 });
    expect(mode(find('body > div:nth-of-type(3)'))).toBe('NONE');
  });

  it('the manual test page does what its captions say', async () => {
    const all = nodes((await build('autolayout', true)).root);
    const find = (name: string) => all.find((n) => n.name === name)!;
    const row = { layoutMode: 'HORIZONTAL', primaryAxisAlignItems: 'MIN' };
    expect(find('demo-row').props).toMatchObject({ ...row, itemSpacing: 16, paddingLeft: 16, paddingTop: 16 });
    expect(find('demo-column').props).toMatchObject({ layoutMode: 'VERTICAL', itemSpacing: 12, paddingLeft: 20, paddingTop: 20 });
    expect(find('demo-navbar').props).toMatchObject({ layoutMode: 'HORIZONTAL', primaryAxisAlignItems: 'SPACE_BETWEEN', counterAxisAlignItems: 'CENTER' });
    expect(find('demo-button').props).toMatchObject({ primaryAxisAlignItems: 'CENTER', counterAxisAlignItems: 'CENTER', paddingTop: 8, paddingLeft: 16 });
    expect(find('demo-bordered').props).toMatchObject({ ...row, itemSpacing: 12, paddingLeft: 16, strokesIncludedInLayout: true });
    expect(find('demo-badge').props).toMatchObject({ ...row, itemSpacing: 16 });
    expect(find('dot').layoutPositioning).toBe('ABSOLUTE');
    for (const name of ['demo-wrap', 'demo-cells', 'demo-uneven']) expect(mode(find(name)), name).toBe('NONE');
  });

  it('absolute children stay where they are, outside the flow', async () => {
    const { root } = await build('pseudo-elements', true);
    const abs = nodes(root).filter((n) => n.layoutPositioning === 'ABSOLUTE');
    expect(abs.length).toBeGreaterThan(0);
    for (const n of abs) expect(mode(n.parent!)).not.toBe('NONE');
  });

  it('when Figma lays a frame out differently, the exact layout is restored', async () => {
    const plain = nodes((await build('landing', false)).root);
    const original = MockNode.prototype.layout;
    MockNode.prototype.layout = function (this: MockNode) {
      original.call(this);
      if ((this.props.layoutMode ?? 'NONE') !== 'NONE') this.width += 7;
    };
    try {
      const { res, root } = await build('landing', true);
      expect(res.autoLayouts).toBe(0);
      expect(nodes(root).map(geometry)).toEqual(plain.map(geometry));
    } finally {
      MockNode.prototype.layout = original;
    }
  });
});
