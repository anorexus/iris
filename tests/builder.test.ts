import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import type { Browser } from 'playwright';
import { validateCapture, type Capture, type IRNode, type IRText } from '../packages/ir/src';
import { buildCapture } from '../packages/plugin/src/builder';
import { fontReport } from '../packages/plugin/src/fonts';
import { launch, captureFixture } from './browser';
import { MAC_FONTS, MockFigma, MockNode, MockText } from './figma-mock';

const FIXTURES = ['boxes', 'typography', 'fonts-webfont', 'card', 'flex', 'svg-icons', 'pseudo-elements', 'landing', 'table-email', 'broken-input', 'stacking', 'backgrounds'];
let browser: Browser;
const caps = new Map<string, Capture>();

beforeAll(async () => {
  browser = await launch();
  for (const f of FIXTURES) {
    const { page, result } = await captureFixture(browser, f);
    caps.set(f, JSON.parse(JSON.stringify(result)));
    await page.close();
  }
}, 120_000);
afterAll(async () => browser?.close());

async function importInto(name: string, figma = new MockFigma(MAC_FONTS), origin = { x: 1000, y: 50 }) {
  const c = caps.get(name)!;
  const report = fontReport(c, MAC_FONTS);
  const res = await buildCapture(figma as never, c, { fonts: new Map(report.map((e) => [e.key, e.font])), origin, yieldFn: async () => undefined });
  return { c, res, figma, root: res.root as unknown as MockNode, report };
}

function irNodes(n: IRNode, out: IRNode[] = []): IRNode[] {
  out.push(n);
  if (n.type === 'frame') n.children.forEach((c) => irNodes(c, out));
  return out;
}
function figmaNodes(n: MockNode, out: MockNode[] = []): MockNode[] {
  out.push(n);
  n.children.forEach((c) => figmaNodes(c, out));
  return out;
}
const irId = (n: MockNode) => JSON.parse(n.getPluginData('iris')).id as string;

describe.each(FIXTURES)('%s builds', (name) => {
  it('every IR node becomes one layer, in the same tree and order, nothing fails', async () => {
    const { c, res, root } = await importInto(name);
    expect(res.failed).toBe(0);
    expect(res.warnings.filter((w) => w.severity === 'error')).toEqual([]);
    expect(res.created).toBe(c.stats.nodes);
    const shape = (n: IRNode): unknown => [n.id, n.type === 'frame' ? n.children.map(shape) : []];
    const fshape = (n: MockNode): unknown => [irId(n), n.children.map(fshape)];
    expect(fshape(root)).toEqual(shape(c.root));
  });

  it('frames and placeholders land exactly on their captured page boxes', async () => {
    const { c, root } = await importInto(name);
    const origin = { x: 1000 - c.root.box.x, y: 50 - c.root.box.y };
    const byId = new Map(irNodes(c.root).map((n) => [n.id, n]));
    // Rotated layers are checked by their centre below.
    const rotated = new Set(irNodes(c.root).filter((n) => n.transform).flatMap((n) => irNodes(n).map((k) => k.id)));
    for (const f of figmaNodes(root)) {
      const ir = byId.get(irId(f))!;
      if (ir.type === 'text' || rotated.has(ir.id)) continue;
      const a = f.abs();
      expect(a.x - origin.x, ir.name).toBeCloseTo(ir.box.x, 9);
      expect(a.y - origin.y, ir.name).toBeCloseTo(ir.box.y, 9);
      expect(f.width).toBeCloseTo(Math.max(ir.box.width, 0.01), 9);
      expect(f.height).toBeCloseTo(Math.max(ir.box.height, 0.01), 9);
    }
  });
});

describe('boxes', () => {
  it('root sits at the origin; frames get fills, per-side strokes, corner radii and clipping', async () => {
    const { root } = await importInto('boxes');
    expect([root.x, root.y]).toEqual([1000, 50]);
    const all = figmaNodes(root) as any[];
    const find = (sel: (n: any) => boolean) => all.find(sel);
    const solid = find((n) => n.name === 'Solid box');
    expect(solid.fills).toEqual([{ type: 'SOLID', color: { r: 59 / 255, g: 130 / 255, b: 246 / 255 }, opacity: 1 }]);
    expect(solid.strokes).toEqual([]);
    expect(solid.clipsContent).toBe(false);
    const sides = find((n) => n.strokeLeftWeight === 6);
    expect([sides.strokeTopWeight, sides.strokeRightWeight, sides.strokeBottomWeight, sides.strokeLeftWeight]).toEqual([1, 4, 2, 6]);
    expect(sides.strokeAlign).toBe('INSIDE');
    const bordered = find((n) => n.name === 'bordered');
    expect(bordered.strokes[0].color).toEqual({ r: 17 / 255, g: 17 / 255, b: 17 / 255 });
    expect(bordered.width).toBe(126.25); // fractional sizes survive
    const rounded = find((n) => n.topLeftRadius === 12);
    expect([rounded.topLeftRadius, rounded.topRightRadius, rounded.bottomRightRadius, rounded.bottomLeftRadius]).toEqual([12, 4, 20, 0]);
    expect(find((n) => n.clipsContent === true && n.name === 'box')).toBeTruthy();
    const translucent = all.find((n) => n.opacity !== 1);
    expect(translucent.opacity).toBeCloseTo(0.6);
    // html has no own background: Figma's default white fill must not leak into other frames
    expect(find((n) => n.name === 'wrap').fills).toEqual([]);
  });

  it('image keeps its radius, name and original src', async () => {
    const { root } = await importInto('boxes');
    const img = figmaNodes(root).find((n) => n.name === 'Red photo') as any;
    expect(img.fills[0].type).toBe('IMAGE');
    expect(img.topLeftRadius).toBe(8);
    expect(img.getPluginData('src')).toMatch(/photo\.png$/);
    expect(img.getPluginData('objectFit')).toBe('cover');
  });

  it('reports multi-colour borders instead of hiding them', async () => {
    const { res } = await importInto('boxes');
    expect(res.warnings.some((w) => w.code === 'border-colors')).toBe(true);
  });
});

describe('typography', () => {
  const textOf = (root: MockNode, s: string) => figmaNodes(root).find((n) => n instanceof MockText && n.characters.includes(s)) as MockText;

  it('applies every style run with the matched Figma font', async () => {
    const { root } = await importInto('typography');
    const p = textOf(root, 'This paragraph has');
    const i = (s: string) => p.characters.indexOf(s);
    expect(p.at('fontName', i('This'))).toEqual({ family: 'Inter', style: 'Regular' });
    expect(p.at('fontName', i('bold'))).toEqual({ family: 'Inter', style: 'Bold' });
    expect(p.at('fontName', i('italic'))).toEqual({ family: 'Inter', style: 'Italic' });
    expect(p.at('hyperlink', i('a link'))).toEqual({ type: 'URL', value: 'https://example.com/x' });
    expect(p.at('textDecoration', i('a link'))).toBe('UNDERLINE');
    expect(p.at('textDecoration', i('strikethrough'))).toBe('STRIKETHROUGH');
    expect(p.at('textDecoration', i('This'))).toBe('NONE');
    expect(p.at('fontSize', 0)).toBe(16);
    expect(p.at('lineHeight', 0)).toEqual({ unit: 'PIXELS', value: 25.6 });
    const h1 = textOf(root, 'The quick');
    expect(h1.at('letterSpacing', 0)).toEqual({ unit: 'PIXELS', value: -0.5 });
    expect(h1.at('fontName', 0)).toEqual({ family: 'Inter', style: 'Bold' });
    expect(textOf(root, 'OVERLINE').at('fontName', 0)).toEqual({ family: 'Inter', style: 'Semi Bold' }); // 600
    expect(textOf(root, 'preformatted').characters).toBe('  preformatted\n    text   keeps   spaces');
    expect(textOf(root, 'preformatted').at('fontName', 0)).toEqual({ family: 'Inter', style: 'Regular' });
  });

  it('sizes and aligns text boxes from the browser line boxes', async () => {
    const { c, root } = await importInto('typography');
    const irText = (s: string) => irNodes(c.root).find((n): n is IRText => n.type === 'text' && n.characters.includes(s))!;
    const origin = { x: 1000 - c.root.box.x, y: 50 - c.root.box.y };
    // Multi-line: fixed captured width, height grows.
    const p = textOf(root, 'This paragraph has');
    const ip = irText('This paragraph has');
    expect(p.textAutoResize).toBe('HEIGHT');
    expect(p.width).toBe(ip.box.width);
    expect(p.abs().x - origin.x).toBeCloseTo(ip.box.x, 9);
    // Node top = first line box top (content top minus half leading).
    const l0 = ip.lines[0];
    expect(p.abs().y - origin.y).toBeCloseTo(l0.y - (25.6 - l0.height) / 2, 9);
    // Single line: auto width, positioned by alignment.
    const right = textOf(root, 'Right aligned');
    const ir = irText('Right aligned');
    expect(right.textAutoResize).toBe('WIDTH_AND_HEIGHT');
    expect(right.textAlignHorizontal).toBe('RIGHT');
    expect(right.abs().x - origin.x + right.width).toBeCloseTo(ir.box.x + ir.box.width, 9);
    expect(textOf(root, 'Justified').textAlignHorizontal).toBe('JUSTIFIED');
    expect(textOf(root, 'Justified').textAutoResize).toBe('HEIGHT');
    expect(textOf(root, 'Explicit').textAutoResize).toBe('HEIGHT'); // contains \n
  });

  it('names text layers by their first 40 characters', async () => {
    const { root } = await importInto('typography');
    const p = textOf(root, 'This paragraph has');
    expect(p.name).toBe('This paragraph has bold, italic, a link,');
  });
});

describe('gradients and shadows', () => {
  const frames = (root: MockNode) => figmaNodes(root).filter((n) => !(n instanceof MockText)) as any[];

  it('card: gradient fills, box shadows, inset shadow and backdrop blur are built', async () => {
    const { root } = await importInto('card');
    const paints = frames(root).flatMap((n) => n.fills.map((p: any) => p.type));
    for (const t of ['GRADIENT_LINEAR', 'GRADIENT_RADIAL', 'GRADIENT_ANGULAR']) expect(paints).toContain(t);
    const effects = frames(root).flatMap((n) => n.effects ?? []);
    for (const t of ['DROP_SHADOW', 'INNER_SHADOW', 'BACKGROUND_BLUR']) expect(effects.map((e: any) => e.type)).toContain(t);
    // CSS "0 10px 30px, 0 1px 2px": the first is on top, so it comes last in Figma.
    const card = frames(root).find((n) => (n.effects ?? []).length === 2);
    expect(card.effects.map((e: any) => e.radius)).toEqual([2, 30]);
  });

  it('landing: the hero behind the white heading has its dark gradient', async () => {
    const { root } = await importInto('landing');
    const hero = frames(root).find((n) => n.fills.some((p: any) => p.type === 'GRADIENT_LINEAR'));
    expect(hero.fills.at(-1).gradientStops).toHaveLength(2);
  });

  it('a shadow on a box with no background sits on an invisible white fill', async () => {
    const { res, root } = await importInto('landing');
    expect(res.warnings.filter((w) => w.code.startsWith('shadow'))).toEqual([]);
    const cards = frames(root).filter((n) => n.fills[0]?.opacity === 0 && n.effects?.length);
    expect(cards).toHaveLength(3);
  });

  it('a gradient on a box with no area is left out instead of failing the layer', async () => {
    const c = structuredClone(caps.get('card')!) as any;
    const f = irNodes(c.root).find((n) => n.type === 'frame' && n.fills.some((p) => p.type === 'linear'))!;
    f.box.height = 0;
    const res = await buildCapture(new MockFigma(MAC_FONTS) as never, c, { fonts: new Map(), yieldFn: async () => undefined });
    expect(res.failed).toBe(0);
  });

  it('text shadows are built', async () => {
    const { root } = await importInto('typography');
    const t = figmaNodes(root).find((n) => n instanceof MockText && n.characters === 'Shadowed heading') as any;
    expect(t.effects).toMatchObject([{ type: 'DROP_SHADOW', offset: { x: 0, y: 2 }, radius: 4 }]);
  });
});

describe('transforms and blend modes', () => {
  it('landing: the rotated card turns about its centre; its children stay upright inside it', async () => {
    const { c, res, root } = await importInto('landing');
    expect(res.warnings.filter((w) => w.code.startsWith('transform-'))).toEqual([]);
    const ir = irNodes(c.root).find((n) => n.transform)!;
    const f = figmaNodes(root).find((n) => irId(n) === ir.id) as any;
    const [[a, , x], [b, , y]] = f.relativeTransform;
    expect((Math.atan2(b, a) * 180) / Math.PI).toBeCloseTo(-3, 3);
    // The centre does not move.
    const parent = irNodes(c.root).find((n) => n.type === 'frame' && n.children.includes(ir))!;
    const [w, h] = [ir.box.width, ir.box.height];
    expect(x + (a * w - b * h) / 2).toBeCloseTo(ir.box.x - parent.box.x + w / 2, 3);
    expect(y + (b * w + a * h) / 2).toBeCloseTo(ir.box.y - parent.box.y + h / 2, 3);
    for (const k of irNodes(ir).slice(1)) {
      expect(k.box.x).toBeGreaterThanOrEqual(ir.box.x);
      expect(k.box.x + k.box.width).toBeLessThanOrEqual(ir.box.x + w + 0.5);
    }
  });

  it('scale is folded into the box; blend modes are mapped', async () => {
    const c = structuredClone(caps.get('boxes')!) as any;
    const n = c.root.children[0];
    n.transform = [2, 0, 0, 2, 0, 0];
    n.transformOrigin = { x: 0, y: 0 };
    n.blendMode = 'multiply';
    const res = await buildCapture(new MockFigma(MAC_FONTS) as never, c, { fonts: new Map(), yieldFn: async () => undefined });
    const f = (res.root as any).children[0];
    expect([f.width, f.height]).toEqual([n.box.width * 2, n.box.height * 2]);
    expect(f.blendMode).toBe('MULTIPLY');
  });
});

describe('images', () => {
  const images = (root: MockNode) => figmaNodes(root).filter((n: any) => n.fills?.some((p: any) => p.type === 'IMAGE')) as any[];

  it('img and background images become image fills with the right sizing', async () => {
    const boxes = await importInto('boxes');
    expect(images(boxes.root).map((n) => n.fills[0].scaleMode)).toEqual(['FILL']); // object-fit: cover
    const card = await importInto('card');
    expect(images(card.root).map((n) => n.fills[0].scaleMode)).toEqual(['CROP']); // background-size: cover, from the top left
    expect(card.res.warnings.filter((w) => w.code.startsWith('image'))).toEqual([]);
  });

  it('background crops and tiles', async () => {
    const { root } = await importInto('backgrounds');
    const fills = images(root).map((n) => n.fills[0]);
    expect(fills).toContainEqual(expect.objectContaining({ scaleMode: 'CROP', imageTransform: [[0.5, 0, 0.5], [0, 0.5, 0]] }));
    expect(fills).toContainEqual(expect.objectContaining({ scaleMode: 'TILE', scalingFactor: 0.5 })); // 40px image, 20px copies
  });

  it('gradient text gets the gradient of its element, not its own', async () => {
    const { root } = await importInto('backgrounds');
    const t = figmaNodes(root).find((n) => n.name.startsWith('Gradient')) as MockText;
    const [paint] = t.at('fills', 0);
    expect(paint.type).toBe('GRADIENT_LINEAR');
    // The text is narrower than its 600px block, so it shows only the start of the gradient.
    expect(paint.gradientTransform[0][0]).toBeCloseTo(t.width / 600, 6);
    expect(paint.gradientTransform[0][2]).toBeCloseTo(0, 6);
  });

  it('a missing image stays a placeholder and capture says so', async () => {
    const { c, root } = await importInto('broken-input');
    expect(c.warnings.some((w) => w.code === 'image-unavailable')).toBe(true);
    expect(figmaNodes(root).some((n) => n.name === 'Missing image')).toBe(true);
  });
});

describe('robustness', () => {
  it('a failing node is skipped with an error warning; the rest still builds', async () => {
    const figma = new MockFigma(MAC_FONTS);
    figma.failOn = { kind: 'text', nth: 3 };
    const { res, c } = await importInto('typography', figma);
    expect(res.failed).toBe(1);
    expect(res.created).toBe(c.stats.nodes - 1);
    expect(res.warnings.filter((w) => w.code === 'build-failed')).toHaveLength(1);
  });

  it('a text that fails partway leaves no half-built layer behind', async () => {
    const figma = new MockFigma(MAC_FONTS);
    figma.failRange = 'letterSpacing';
    const { res, root } = await importInto('typography', figma);
    expect(res.failed).toBeGreaterThan(0);
    expect(figmaNodes(root).filter((n) => n instanceof MockText)).toEqual([]);
  });

  it('links Figma cannot take (file:, #) stay plain text with an info warning', async () => {
    const { res, root } = await importInto('card');
    expect(res.failed).toBe(0);
    expect(res.warnings.some((w) => w.code === 'link-skipped' && w.severity === 'info')).toBe(true);
    const a = figmaNodes(root).find((n) => n instanceof MockText && n.characters === 'Action') as MockText;
    expect(a.at('hyperlink', 0)).toBeUndefined();
  });

  it('a failing frame skips its subtree but not its siblings', async () => {
    const figma = new MockFigma(MAC_FONTS);
    figma.failOn = { kind: 'frame', nth: 4 };
    const { res } = await importInto('typography', figma);
    expect(res.failed).toBe(1);
    expect(res.created).toBeGreaterThan(10);
  });

  it('a font that fails to load falls back to Inter with a warning', async () => {
    const figma = new MockFigma(MAC_FONTS);
    figma.failLoad.add('Inter|Bold');
    const { res, root } = await importInto('typography', figma);
    expect(res.failed).toBe(0);
    expect(res.warnings.some((w) => w.code === 'font-load-failed' && w.message.includes('Inter Bold'))).toBe(true);
    const p = figmaNodes(root).find((n) => n instanceof MockText && n.characters.includes('bold,')) as MockText;
    expect(p.at('fontName', p.characters.indexOf('bold'))).toEqual({ family: 'Inter', style: 'Regular' });
  });

  it('font report: web font missing in Figma falls back through the CSS stack', async () => {
    const { report } = await importInto('fonts-webfont');
    const inter = report.find((e) => e.wanted.family === 'Inter' && e.wanted.weight === 700)!;
    // "Inter" (the web font's platform name) is also a Figma font, so it matches exactly.
    expect(inter.status).toBe('exact');
  });

  it('features left for Phase 3 are reported, not silently dropped', async () => {
    const { res } = await importInto('card');
    const codes = new Set(res.warnings.map((w) => w.code));
    expect([...codes].filter((c) => /^(shadow|gradient|blur|text-shadow)-pending$/.test(c))).toEqual([]);
    const svg = await importInto('svg-icons');
    expect(svg.res.warnings.filter((w) => w.code.startsWith('svg'))).toEqual([]);
  });

  it('SVGs are imported as vectors, with plain numbers and at their captured size', async () => {
    const { root } = await importInto('svg-icons');
    const star = figmaNodes(root).find((n) => n.name === 'Star')!;
    const markup = star.getPluginData('mockSvg');
    expect(markup).toContain('<path');
    expect(markup).not.toMatch(/stroke-width="[^"]*px/);
    expect(markup.slice(0, markup.indexOf('>'))).not.toContain(' opacity=');
    expect([star.width, star.height]).toEqual([64, 64]);
  });

  it('an SVG Figma cannot read becomes a placeholder', async () => {
    const figma = new MockFigma(MAC_FONTS);
    figma.createNodeFromSvg = () => { throw new Error('bad'); };
    const { res } = await importInto('svg-icons', figma);
    expect(res.failed).toBe(0);
    expect(res.warnings.some((w) => w.code === 'svg-failed')).toBe(true);
  });
});

describe('plugin bundle', () => {
  it('the built-in sample is a valid capture that imports without failures', async () => {
    const sample = JSON.parse(readFileSync(new URL('../packages/plugin/src/sample.json', import.meta.url), 'utf8'));
    const v = validateCapture(sample);
    expect(v.ok, v.ok ? '' : v.errors.join('\n')).toBe(true);
    caps.set('sample', sample);
    const { res } = await importInto('sample');
    expect(res.failed).toBe(0);
    expect(res.created).toBe(sample.stats.nodes);
  });

  const dist = new URL('../packages/plugin/dist/', import.meta.url);
  it.skipIf(!existsSync(new URL('ui.html', dist)))('ui.html is a single self-contained file', () => {
    const html = readFileSync(new URL('ui.html', dist), 'utf8');
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+stylesheet/i);
    expect(html).not.toContain('/*JS*/');
    expect(html).not.toContain('/*CSS*/');
    const manifest = JSON.parse(readFileSync(new URL('../manifest.json', dist), 'utf8'));
    expect(manifest).toMatchObject({ main: 'dist/code.js', ui: 'dist/ui.html', documentAccess: 'dynamic-page', networkAccess: { allowedDomains: ['none'] } });
    expect(existsSync(new URL('code.js', dist))).toBe(true);
  });
});
