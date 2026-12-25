import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { validateCapture, type Capture, type IRFrame, type IRImage, type IRNode, type IRText } from '../packages/ir/src';
import { capture } from '../packages/extension/src/capture';
import { captureFixture, launch } from './browser';
import { filterColor, mapSvgColors, parseFilter } from '../packages/extension/src/capture/filters';
import { buildCapture } from '../packages/plugin/src/builder';
import { fontReport } from '../packages/plugin/src/fonts';
import { MAC_FONTS, MockFigma } from './figma-mock';

let browser: Browser;
let page: Page;
let c: Capture;
let before = '';
const all = (n: IRNode): IRNode[] => [n, ...(n.type === 'frame' ? n.children.flatMap(all) : [])];
const el = (id: string) => all(c.root).find((n) => n.source.id === id);
const text = (s: string) => all(c.root).find((n): n is IRText => n.type === 'text' && n.characters === s);
/** RGBA of a pixel of an asset, by fraction of its size. */
const pixel = (src: string, x: number, y: number, from = c) => page.evaluate(async ([d, x, y]) => {
  const i = new Image();
  i.src = `data:image/png;base64,${d}`;
  await i.decode();
  const cv = document.createElement('canvas');
  cv.width = i.width;
  cv.height = i.height;
  const g = cv.getContext('2d')!;
  g.drawImage(i, 0, 0);
  return [...g.getImageData(Math.floor(i.width * (x as number)), Math.floor(i.height * (y as number)), 1, 1).data];
}, [from.assets![src].data, x, y] as const);

beforeAll(async () => {
  browser = await launch();
  const plain = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  await plain.goto(new URL('../fixtures/media.html', import.meta.url).href);
  before = await plain.evaluate(() => document.documentElement.outerHTML);
  await plain.close();
  ({ page, result: c } = await captureFixture(browser, 'media'));
}, 60_000);
afterAll(async () => browser?.close());

describe('media fixture', () => {
  it('is valid, builds, and leaves the page as it was', async () => {
    const r = validateCapture(JSON.parse(JSON.stringify(c)));
    expect(r.ok ? [] : r.errors).toEqual([]);
    const res = await buildCapture(new MockFigma(MAC_FONTS) as any, c, { fonts: new Map(fontReport(c, MAC_FONTS).map((e) => [e.key, e.font])) });
    expect(res.failed).toBe(0);
    expect(await page.evaluate(() => document.documentElement.outerHTML)).toBe(before);
  });

  it('photographs canvas and iframe on a clear background', async () => {
    const canvas = el('canvas') as IRImage;
    expect(canvas.src).toMatch(/^iris-still:/);
    expect(await pixel(canvas.src, 0.25, 0.5)).toEqual([0, 102, 204, 255]);
    expect((await pixel(canvas.src, 0.9, 0.5))[3]).toBe(0);
    const frame = el('frame') as IRImage;
    expect(await pixel(frame.src, 0.25, 0.5)).toEqual([0, 102, 51, 255]);
    expect(await pixel(frame.src, 0.75, 0.5)).toEqual([255, 204, 0, 255]);
  });

  it('keeps ancestor opacity out of the picture, and leaves hidden media out', async () => {
    expect(await pixel((el('dim') as IRImage).src, 0.5, 0.5)).toEqual([255, 0, 0, 255]);
    expect(el('unseen')).toBeUndefined();
    expect(el('clear')?.opacity).toBe(0);
    expect(el('hiddenimg')).toBeUndefined();
    expect(el('hiddensvg')).toBeUndefined();
    expect(text('Screen reader')).toBeUndefined();
  });

  it('draws native checkboxes and radios', () => {
    for (const id of ['check', 'radio']) expect(c.assets![(el(id) as IRImage).src]).toBeTruthy();
  });

  it('turns an SVG mask over a plain colour into a coloured SVG', () => {
    const mask = el('mask') as IRFrame;
    expect(mask.fills).toEqual([]);
    expect(mask.children).toMatchObject([{ type: 'svg' }]);
    expect((mask.children[0] as any).markup).toContain('rgb(204, 0, 51)');
    const pseudo = (el('pseudo') as IRFrame).children[0] as IRFrame;
    expect((pseudo.children[0] as any).markup).toContain('rgb(0, 80, 200)');
    expect(c.warnings.filter((w) => w.code === 'mask').map((w) => w.selector)).toEqual(['div#fade']);
  });

  it('reads placeholders, chosen options and default labels', () => {
    expect(text('Email address')!.runs[0].color).toMatchObject({ r: 200 / 255, a: 0.5 });
    expect(text('Typed')).toBeTruthy();
    expect(text('Not shown')).toBeUndefined();
    for (const s of ['Your message', 'Second choice', 'Menu text', 'Submit']) expect(text(s), s).toBeTruthy();
  });

  it('applies colour filters, blur and transparent underlines', async () => {
    const [fill] = (el('gray') as IRFrame).fills as any[];
    expect(fill.color.r).toBeCloseTo(0.2126, 3);
    expect(fill.color.g).toBeCloseTo(0.2126, 3);
    expect((el('white') as IRFrame).fills).toMatchObject([{ color: { r: 1, g: 1, b: 1 } }]);
    expect((el('blur') as IRFrame).blur).toBe(4);
    expect(c.assets![(el('sprite') as IRImage).src]).toBeTruthy();
    expect(text('No line')!.runs[0].decoration).toBe('NONE');
  });

  it('keeps padding and borders of images, and object-position', () => {
    const pad = el('pad') as IRFrame;
    expect(pad).toMatchObject({ type: 'frame', box: { width: 60 }, borders: { top: { width: 2 } }, children: [{ type: 'image', box: { width: 36, height: 36 } }] });
    expect(el('svgpad')!.box).toMatchObject({ width: 24, height: 24 });
    expect((el('svgpad') as any).markup).toMatch(/width="24"/);
    expect((el('pos') as IRImage).crop).toEqual({ x: 0, y: 0, width: 1, height: 0.5 });
  });

  it('loads lazy images', () => {
    expect(c.assets![(el('lazy') as IRImage).src]).toBeTruthy();
  });
});

describe('filters', () => {
  it('parses functions and ignores those that do nothing', () => {
    expect(parseFilter('blur(0px) grayscale(0) drop-shadow(rgba(0, 0, 0, 0.1) 0px 4px 3px)')).toMatchObject({ css: '', steps: [], blur: 0, rest: ['drop-shadow(rgba(0, 0, 0, 0.1) 0px 4px 3px)'] });
    expect(filterColor({ r: 0.2, g: 0.4, b: 0.6, a: 0.5 }, parseFilter('invert(1)').steps)).toEqual({ r: 0.8, g: 0.6, b: 0.4, a: 0.5 });
  });
  it('recolours SVG attributes, styles and default black', () => {
    const out = mapSvgColors('<svg><style>.a{fill:#fff;stroke:none}</style><path stroke="black"/><g fill="none"/></svg>', () => ({ r: 1, g: 0, b: 0, a: 1 }));
    expect(out).toBe('<svg fill="rgb(255, 0, 0)"><style>.a{fill:rgb(255, 0, 0);stroke:none}</style><path stroke="rgb(255, 0, 0)"/><g fill="none"/></svg>');
  });
});

describe('what Chrome draws', () => {
  it('leaves out closed <details> and hidden content, also when the page has measured it', async () => {
    const p = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await p.goto(new URL('../fixtures/closed.html', import.meta.url).href);
    const cdp = await p.context().newCDPSession(p);
    const html = await p.evaluate(() => document.documentElement.outerHTML);
    const r = await capture((m, a) => cdp.send(m as never, a as never), { mode: 'full' });
    const texts = all(r.root).filter((n): n is IRText => n.type === 'text').map((n) => n.characters).filter((s) => /[a-z]/i.test(s));
    expect(texts.sort()).toEqual(['auto', 'open answer', 'preview', 'question 1', 'question 2', 'question 3', 'question 4', 'question 5']);
    expect(await p.evaluate(() => document.documentElement.outerHTML)).toBe(html);
    await p.close();
  }, 30_000);

  it('measures the page without its scrollbar, like the screenshot', async () => {
    const own = await chromium.launch({ channel: 'chrome', ignoreDefaultArgs: ['--hide-scrollbars'] });
    const p = await own.newPage({ viewport: { width: 1000, height: 600 } });
    await p.setContent('<body style="margin:0;height:3000px"><div id="r" style="position:absolute;right:0;top:100px;width:50px;height:50px;background:#f00"></div>');
    const width = () => p.evaluate(() => document.documentElement.clientWidth);
    const before = await width();
    expect(before).toBeLessThan(1000);
    const cdp = await p.context().newCDPSession(p);
    const r = await capture((m, a) => cdp.send(m as never, a as never), { mode: 'full' });
    expect(r.root.box.width).toBe(1000);
    expect(all(r.root).find((n) => n.source.id === 'r')!.box.x).toBe(950);
    const shot = { ...r, assets: { shot: { data: r.screenshot!.pngBase64, width: 0, height: 0 } } };
    expect(await pixel('shot', 0.9515, 120 / r.root.box.height, shot)).toEqual([255, 0, 0, 255]);
    expect(await pixel('shot', 0.9485, 120 / r.root.box.height, shot)).toEqual([255, 255, 255, 255]);
    expect(await width()).toBe(before);
    await own.close();
  }, 30_000);
});

describe('videos', () => {
  it('loads videos that wait to be scrolled to, and says when one stays empty', async () => {
    const p = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await p.goto(new URL('../fixtures/videos.html', import.meta.url).href);
    await p.evaluate(() => window.scrollTo({ top: 100, behavior: 'instant' }));
    const cdp = await p.context().newCDPSession(p);
    const r = await capture((m, a) => cdp.send(m as never, a as never), { mode: 'full' });
    for (const id of ['none', 'metadata', 'lazy']) {
      const n = all(r.root).find((x) => x.source.id === id) as IRImage;
      const [red, green, , alpha] = await pixel(n.src, 0.5, 0.5, r);
      expect([red > 200, green < 60, alpha], id).toEqual([true, true, 255]);
    }
    expect(r.warnings.filter((w) => w.code === 'video-blank').map((w) => w.selector)).toEqual(['video#empty']);
    expect(await p.evaluate(() => [window.scrollY, ...['none', 'metadata', 'lazy'].map((id) => document.getElementById(id)!.getAttribute('preload'))])).toEqual([100, 'none', 'metadata', null]);
    await p.close();
  }, 30_000);

  it('a page that reacts to scrolling and to a larger viewport is captured at rest', async () => {
    const p = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await p.goto(new URL('../fixtures/reacts.html', import.meta.url).href);
    const cdp = await p.context().newCDPSession(p);
    const r = await capture((m, a) => cdp.send(m as never, a as never), { mode: 'full' });
    const find = (id: string) => all(r.root).find((x) => x.source.id === id)!;
    expect(find('bar').opacity).toBe(0);
    const shot = { ...r, assets: { shot: { data: r.screenshot!.pngBase64, width: 0, height: 0 } } };
    const at = (id: string) => pixel('shot', 0.5, (find(id).box.y + 20) / r.root.box.height, shot);
    expect(await at('fade')).toEqual([255, 255, 255, 255]);
    expect(await at('after')).toEqual([0, 0, 255, 255]);
    // A repeated SVG file is imported as a picture.
    expect(r.warnings.filter((w) => w.code === 'image-unavailable')).toEqual([]);
    expect(Object.keys(r.assets!).some((src) => src.endsWith('tile.svg'))).toBe(true);
    // Page scripts run again afterwards.
    expect(await p.evaluate(() => new Promise((done) => { setTimeout(() => done('ran'), 10); }))).toBe('ran');
    await p.close();
  }, 30_000);
});
