import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import type { Capture, LayoutHints } from '../packages/ir/src';
import { inferLayout, type Rect } from '../packages/plugin/src/autolayout';
import { buildCapture } from '../packages/plugin/src/builder';
import { fontReport } from '../packages/plugin/src/fonts';
import { launch, captureFixture } from './browser';
import { MAC_FONTS, MockFigma, MockNode, type MockText } from './figma-mock';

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

  it('text taller than its frame is centred over it', () => {
    expect(infer(60, 17, [box(0, -3.5, 60, 24)])).toMatchObject({ primary: 'CENTER', padding: [0, 0, 0, 0] });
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

const FIXTURES = ['boxes', 'typography', 'fonts-webfont', 'card', 'flex', 'svg-icons', 'pseudo-elements', 'landing', 'table-email', 'broken-input', 'autolayout', 'resize', 'responsive'];
let browser: Browser;
const caps = new Map<string, Capture>();
beforeAll(async () => {
  browser = await launch();
  await Promise.all(FIXTURES.map(async (f) => {
    const { page, result } = await captureFixture(browser, f, { width: f === 'responsive' ? 1280 : 1024 });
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
/** Page boxes by captured element. Text that wraps to its frame has a wider box, so frames only. */
const places = (root: MockNode) => new Map(nodes(root).filter((n) => n.type !== 'TEXT' && n.getPluginData('iris')).map((n) => {
  const { x, y } = n.abs();
  return [JSON.parse(n.getPluginData('iris')).id as string, [x, y, n.width, n.height]];
}));
const geometry = (n: MockNode) => [n.x, n.y, n.width, n.height];

describe('auto layout import', () => {
  it.each(FIXTURES)('%s: every frame stays where it was on the page', async (name) => {
    const plain = (await build(name, false)).root;
    const { res, root } = await build(name, true);
    expect(res.failed).toBe(0);
    expect(res.autoLayouts).toBeGreaterThan(0);
    const [want, got] = [places(plain), places(root)];
    expect([...got.keys()].sort()).toEqual([...want.keys()].sort());
    for (const [id, box] of want) box.forEach((v, k) => expect(Math.abs(v - got.get(id)![k]), id).toBeLessThanOrEqual(1));
  });

  it('hug and fill: the test page follows its frame when resized', async () => {
    const { root } = await build('resize', true);
    const all = nodes(root);
    const find = (name: string) => all.find((n) => n.name === name)!;
    const sizing = (n: MockNode) => [n.layoutSizingHorizontal, n.layoutSizingVertical];
    expect(sizing(root)).toEqual(['FIXED', 'HUG']);
    expect(sizing(find('demo-page'))).toEqual(['FILL', 'HUG']);
    expect(find('demo-page').maxWidth).toBe(960);
    expect(sizing(find('demo-main'))).toEqual(['FILL', 'HUG']);
    expect(sizing(find('demo-side'))).toEqual(['FIXED', 'HUG']);
    expect(sizing(find('demo-tag'))).toEqual(['HUG', 'HUG']);
    const text = all.find((n) => n.name.startsWith('This paragraph'))!;
    expect(sizing(text)).toEqual(['FILL', 'HUG']);
    expect(find('demo-cta').props.primaryAxisAlignItems).toBe('CENTER');

    const before = { page: root.height, text: text.height };
    root.resize(600, root.height);
    root.layoutSizingVertical = 'HUG';
    expect(find('demo-page').width).toBeCloseTo(600 - 48, 1);
    expect(find('demo-side').width).toBe(200);
    expect(find('demo-main').width).toBeCloseTo(600 - 48 - 200 - 24, 1);
    expect(text.height).toBeGreaterThan(before.text);
    expect(root.height).toBeGreaterThan(before.page);
    root.resize(1600, root.height);
    expect(find('demo-page').width).toBe(960); // max-width
    expect(find('demo-page').x).toBeCloseTo((1600 - 960) / 2, 1);
  });

  it('buttons grow, wrapped rows rewrap and grids stretch', async () => {
    const all = nodes((await build('autolayout', true)).root);
    const find = (name: string) => all.find((n) => n.name === name)!;
    const button = find('demo-button');
    const label = button.children[0] as unknown as { characters: string };
    label.characters = 'Get started with a much longer label';
    expect(button.width).toBeGreaterThan(240);
    label.characters = 'Go';
    expect(button.width).toBe(240);

    const wrap = find('demo-wrap');
    const height = wrap.height;
    wrap.resize(600, wrap.height);
    wrap.layoutSizingVertical = 'HUG';
    expect(wrap.children[3].y).toBe(wrap.children[0].y); // four or more fit on the first line now
    expect(wrap.height).toBeLessThan(height);

    const flexible = nodes((await build('flex', true)).root).find((n) => mode(n) === 'GRID')!;
    flexible.resize(632, flexible.height);
    expect(flexible.children[0].width).toBeCloseTo((632 - 32 - 20) / 3, 6);
  });

  it('text rewraps and pushes down what follows, and one-line wrapping rows wrap when narrow', async () => {
    const { root } = await build('responsive', true);
    const all = nodes(root);
    const find = (name: string) => all.find((n) => n.name === name)!;
    const text = (start: string) => all.find((n) => n.name.startsWith(start))! as MockText;
    // No browser line breaks left: in a card with a badge, or in a flex item with a width of its own.
    for (const start of ['Card one', 'Seventy percent']) {
      expect(text(start).characters).not.toContain('\u2028');
      expect(text(start).layoutSizingHorizontal).toBe('FILL');
    }
    const chips = find('u-chips');
    expect(chips.props.layoutWrap).toBe('WRAP');
    const height = chips.height;
    root.resize(390, root.height);
    root.layoutSizingVertical = 'HUG';
    expect(chips.height).toBeGreaterThan(height);
    expect(chips.children[7].y).toBeGreaterThan(chips.children[0].y);
  });

  it('a frame hugs text whose fractional line height Figma rounds up', async () => {
    const { root } = await build('landing', true);
    const texts = nodes(root).filter((n) => n.type === 'TEXT' && n.layoutSizingHorizontal === 'FILL');
    expect(texts.length).toBeGreaterThan(3);
    for (const t of texts.filter((t) => t.name.startsWith('Line boxes') || t.name.startsWith('Pixel-perfect'))) {
      expect(t.parent!.layoutSizingVertical, t.name).toBe('HUG');
      expect(t.height).toBeLessThanOrEqual(t.parent!.height);
    }
    root.resize(390, root.height);
    root.layoutSizingVertical = 'HUG';
    for (const t of texts.filter((t) => t.name.startsWith('Line boxes'))) expect(t.parent!.height).toBeGreaterThanOrEqual(t.height);
  });

  /** Build a hand-made page: a root frame holding `child` boxes. */
  async function custom(kids: { name: string; box: Rect; position?: string; shadows?: unknown[] }[]) {
    const c = structuredClone(caps.get('boxes')!) as any;
    const side = { width: 0, style: 'none', color: { r: 0, g: 0, b: 0, a: 0 } };
    const frame = (name: string, b: Rect, position = 'static', children: unknown[] = [], shadows: unknown[] = []) => ({
      id: name, type: 'frame', name, source: { tag: 'div', classes: [], selector: name }, box: b, opacity: 1, paintOrder: 0, fills: [],
      borders: { top: side, right: side, bottom: side, left: side }, radius: [0, 0, 0, 0], shadows, clip: false,
      layoutHints: { display: 'block', padding: [0, 0, 0, 0], position }, children,
    });
    c.root = frame('root', box(0, 0, 400, 300), 'static', kids.map((k) => frame(k.name, k.box, k.position, [], k.shadows)));
    const res = await buildCapture(new MockFigma(MAC_FONTS) as never, c, { fonts: new Map(), autoLayout: true, yieldFn: async () => undefined });
    return res.root as unknown as MockNode;
  }

  it('a sticky header painted last goes back to the top of the column', async () => {
    const kids = [{ name: 'main', box: box(0, 60, 400, 240) }, { name: 'header', box: box(0, 0, 400, 60), position: 'sticky' }];
    const root = await custom(kids);
    expect(mode(root)).toBe('VERTICAL');
    expect(root.children.map((n) => [n.name, n.y])).toEqual([['header', 0], ['main', 60]]);
    // With a shadow the paint order shows, so it stays.
    const shadow = { inset: false, x: 0, y: 2, blur: 4, spread: 0, color: { r: 0, g: 0, b: 0, a: 0.5 } };
    const kept = await custom([kids[0], { ...kids[1], shadows: [shadow] }]);
    expect(kept.children.map((n) => [n.name, n.y])).toEqual([['main', 60], ['header', 0]]);
    expect(mode(kept)).toBe('NONE');
  });

  it('a layer over the others, or sticking out, is kept in place and the rest is laid out', async () => {
    const root = await custom([
      { name: 'a', box: box(0, 0, 400, 100) }, { name: 'over', box: box(50, 50, 100, 100) },
      { name: 'b', box: box(0, 100, 400, 200) }, { name: 'outside', box: box(-30, 120, 20, 20) },
    ]);
    expect(mode(root)).toBe('VERTICAL');
    expect(root.children.map((n) => [n.name, n.layoutPositioning, n.x, n.y])).toEqual([
      ['a', 'AUTO', 0, 0], ['over', 'ABSOLUTE', 50, 50], ['b', 'AUTO', 0, 100], ['outside', 'ABSOLUTE', -30, 120],
    ]);
  });

  it('is off unless asked for', async () => {
    const { res, root } = await build('flex', false);
    expect(res.autoLayouts).toBe(0);
    expect(nodes(root).every((n) => n.type !== 'FRAME' || mode(n) === 'NONE')).toBe(true);
  });

  it('flex: nav, column and grid', async () => {
    const all = nodes((await build('flex', true)).root);
    const find = (cls: string) => all.find((n) => JSON.parse(n.getPluginData('iris') || '{"selector":""}').selector.endsWith(cls))!;
    expect(find('> nav').props).toMatchObject({ layoutMode: 'HORIZONTAL', primaryAxisAlignItems: 'SPACE_BETWEEN', counterAxisAlignItems: 'CENTER', paddingLeft: 24 });
    expect(find('body > div:nth-of-type(2)').props).toMatchObject({ layoutMode: 'VERTICAL', itemSpacing: 8, paddingTop: 16 });
    const grid = find('body > div:nth-of-type(3)');
    expect(grid.columns.map((c) => c.type)).toEqual(['FLEX', 'FLEX', 'FLEX']);
    expect(grid.children[4].layoutSizingHorizontal).toBe('FILL');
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
    const button = find('demo-button');
    expect([button.layoutSizingHorizontal, button.layoutSizingVertical, button.minWidth, button.minHeight]).toEqual(['HUG', 'HUG', 240, 56]);
    expect(find('demo-wrap').props).toMatchObject({ ...row, layoutWrap: 'WRAP', itemSpacing: 12, counterAxisSpacing: 12, paddingLeft: 16, paddingRight: 16 });
    const grid = find('demo-cells');
    expect(grid.props).toMatchObject({ layoutMode: 'GRID', gridRowGap: 12, gridColumnGap: 12, paddingLeft: 16 });
    expect(grid.columns.map((c) => [c.type, c.value])).toEqual([['FIXED', 96], ['FIXED', 96], ['FIXED', 96]]);
    expect(grid.layoutSizingVertical).toBe('HUG');
    const uneven = find('demo-uneven');
    expect(uneven.props).toMatchObject({ layoutMode: 'VERTICAL', itemSpacing: 40 });
    expect(uneven.children.map((n) => n.name)).toEqual(['stack', 'tile']);
    expect(uneven.children[0].props).toMatchObject({ layoutMode: 'VERTICAL', itemSpacing: 8 });
    // Every section card resizes now: heading and caption are grouped, 16 above the demo.
    for (const s of all.filter((n) => n.name === 'section')) expect(mode(s)).toBe('VERTICAL');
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
      const frames = (all: MockNode[]) => all.filter((n) => n.type !== 'TEXT').map(geometry);
      expect(frames(nodes(root))).toEqual(frames(plain));
    } finally {
      MockNode.prototype.layout = original;
    }
  });
});

it('an error from Figma during auto layout does not end the import', async () => {
  const { page, result } = await captureFixture(browser, 'autolayout');
  await page.close();
  const fonts = new Map(fontReport(result, MAC_FONTS).map((e) => [e.key, e.font]));
  const build = async (autoLayout: boolean, breaks: boolean) => {
    const figma = new MockFigma(MAC_FONTS) as any;
    const createFrame = figma.createFrame.bind(figma);
    figma.createFrame = () => {
      if (breaks && /applyFlow/.test(new Error().stack!)) throw new Error('broken');
      return createFrame();
    };
    return buildCapture(figma, result, { fonts, autoLayout });
  };
  const res = await build(true, true);
  const plain = await build(false, false);
  expect(res.failed).toBe(0);
  expect(res.created).toBe(result.stats.nodes);
  expect(res.warnings.some((w) => w.code === 'layout-failed')).toBe(true);
  // Text may wrap to its box with auto layout on, so compare the frames.
  const places = (n: any): unknown => [n.x, n.y, n.width, n.height, n.children.filter((k: any) => k.type === 'FRAME').map(places)];
  expect(places(res.root)).toEqual(places(plain.root));
}, 60_000);
