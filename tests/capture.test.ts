import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { validateCapture, type Capture, type IRNode, type IRText, type IRFrame, type IRSvg } from '../packages/ir/src';
import { launch, captureFixture } from './browser';
import { capture } from '../packages/extension/src/capture';
import { parseColor } from '../packages/extension/src/capture/css';

const FIXTURES = ['boxes', 'typography', 'fonts-webfont', 'card', 'flex', 'svg-icons', 'pseudo-elements', 'landing', 'table-email', 'broken-input'];

let browser: Browser;
const captures = new Map<string, Capture>();

beforeAll(async () => {
  browser = await launch();
  for (const f of FIXTURES) {
    const { page, result } = await captureFixture(browser, f);
    captures.set(f, result);
    await page.close();
  }
}, 120_000);
afterAll(async () => browser?.close());

function all(n: IRNode, out: IRNode[] = []): IRNode[] {
  out.push(n);
  if (n.type === 'frame') n.children.forEach((c) => all(c, out));
  return out;
}
const texts = (c: Capture) => all(c.root).filter((n): n is IRText => n.type === 'text');
const byText = (c: Capture, s: string) => texts(c).find((t) => t.characters.includes(s));

/** Structural outline for snapshots: stable across machines (no coordinates, no font names). */
function outline(n: IRNode, d = 0): string {
  const pad = '  '.repeat(d);
  if (n.type === 'text') return `${pad}text "${n.characters.slice(0, 40).replace(/\n/g, '\\n')}" lines=${n.lines.length} runs=${n.runs.length}`;
  if (n.type !== 'frame') return `${pad}${n.type} ${n.name}`;
  return [`${pad}frame ${n.name}`, ...n.children.map((c) => outline(c, d + 1))].join('\n');
}

describe.each(FIXTURES)('%s', (name) => {
  it('produces a valid IR (JSON schema)', () => {
    const c = captures.get(name)!;
    const r = validateCapture(JSON.parse(JSON.stringify(c)));
    if (!r.ok) throw new Error(r.errors.join('\n'));
  });

  it('has line boxes and consistent ranges for every text node', () => {
    const c = captures.get(name)!;
    for (const t of texts(c)) {
      expect(t.lines.length, t.name).toBeGreaterThan(0);
      expect(t.lines[0].start).toBe(0);
      expect(t.lines[t.lines.length - 1].end).toBe(t.characters.length);
      for (let i = 1; i < t.lines.length; i++) expect(t.lines[i].start, t.name).toBe(t.lines[i - 1].end);
      expect(t.runs[0].start).toBe(0);
      expect(t.runs[t.runs.length - 1].end).toBe(t.characters.length);
      for (let i = 1; i < t.runs.length; i++) expect(t.runs[i].start).toBe(t.runs[i - 1].end);
      for (const l of t.lines) {
        expect(l.baseline).toBeGreaterThan(l.y);
        expect(l.baseline).toBeLessThanOrEqual(l.y + l.height + 0.01);
      }
    }
  });

  it('has a reference screenshot matching the root box', () => {
    const c = captures.get(name)!;
    expect(c.screenshot.pngBase64.length).toBeGreaterThan(100);
    expect(c.screenshot.width).toBe(c.root.box.width);
    expect(c.screenshot.height).toBe(c.root.box.height);
    expect(c.screenshot.scale).toBeGreaterThan(0);
  });

  it('matches the structural snapshot', () => {
    expect(outline(captures.get(name)!.root)).toMatchSnapshot();
  });
});

describe('details', () => {
  it('boxes: keeps fractional geometry, borders, radius, image placeholder', () => {
    const c = captures.get('boxes')!;
    const nodes = all(c.root);
    const solid = nodes.find((n) => n.name === 'Solid box')!;
    expect(solid.box).toEqual({ x: 30.5, y: 30.5, width: 120.25, height: 80 });
    const sides = nodes.find((n) => n.type === 'frame' && n.source.classes.includes('sides')) as IRFrame;
    expect([sides.borders.top.width, sides.borders.right.width, sides.borders.bottom.width, sides.borders.left.width]).toEqual([1, 4, 2, 6]);
    expect(sides.borders.bottom.style).toBe('dashed');
    const rounded = nodes.find((n) => n.type === 'frame' && n.source.classes.includes('rounded')) as IRFrame;
    expect(rounded.radius).toEqual([12, 4, 20, 0]);
    const pill = nodes.find((n) => n.type === 'frame' && n.source.classes.includes('pill')) as IRFrame;
    expect(pill.radius).toEqual([40, 40, 40, 40]); // 999px scaled down to half the height
    const img = nodes.find((n) => n.type === 'image')!;
    expect(img.name).toBe('Red photo');
    expect(img.type === 'image' && img.src).toMatch(/photo\.png$/);
    expect(nodes.find((n) => n.source.classes.includes('clip'))).toMatchObject({ clip: true });
    expect(nodes.find((n) => n.source.classes.includes('translucent'))!.opacity).toBeCloseTo(0.6);
  });

  it('typography: runs, links, decorations, transforms, alignment, pre, br', () => {
    const c = captures.get('typography')!;
    const p = byText(c, 'This paragraph has')!;
    expect(p.lines.length).toBeGreaterThan(1);
    const at = (s: string) => p.runs.find((r) => r.start <= p.characters.indexOf(s) && r.end > p.characters.indexOf(s))!;
    expect(at('bold').font.weight).toBe(700);
    expect(at('italic').font.style).toBe('italic');
    expect(at('a link').href).toBe('https://example.com/x');
    expect(at('a link').decoration).toBe('UNDERLINE');
    expect(at('underline').decoration).toBe('UNDERLINE');
    expect(at('strikethrough').decoration).toBe('STRIKETHROUGH');
    expect(byText(c, 'OVERLINE LABEL')!.runs[0].letterSpacing).toBe(2);
    expect(byText(c, 'Centered text')!.align).toBe('CENTER');
    expect(byText(c, 'Right aligned')!.align).toBe('RIGHT');
    expect(byText(c, 'Justified')!.align).toBe('JUSTIFIED');
    expect(byText(c, 'preformatted')!.characters).toBe('  preformatted\n    text   keeps   spaces');
    expect(byText(c, 'Explicit')!.characters).toBe('Explicit\nline\nbreaks.');
    expect(byText(c, 'Shadowed')!.textShadows[0]).toMatchObject({ x: 0, y: 2, blur: 4 });
    expect(byText(c, 'The quick')!.runs[0].letterSpacing).toBe(-0.5);
    expect(byText(c, 'The quick')!.runs[0].lineHeight).toBeCloseTo(43.2);
  });

  it('typography: captured baselines match the browser within 0.5px', async () => {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const { fixtureUrl } = await import('./browser');
    await page.goto(fixtureUrl('typography'));
    // Probe: a zero-size inline-block sits exactly on the baseline of the last line.
    const probes = await page.evaluate(() =>
      Array.from(document.querySelectorAll('h1, p')).map((el) => {
        const s = document.createElement('span');
        s.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
        el.appendChild(s);
        const y = s.getBoundingClientRect().bottom + scrollY;
        s.remove();
        return { text: (el.textContent || '').trim().slice(0, 12), y };
      }),
    );
    const c = captures.get('typography')!;
    let checked = 0;
    for (const p of probes) {
      const t = texts(c).find((x) => x.characters.replace(/\s+/g, ' ').toLowerCase().startsWith(p.text.replace(/\s+/g, ' ').toLowerCase().slice(0, 8)));
      if (!t) continue;
      const last = t.lines[t.lines.length - 1];
      expect(Math.abs(last.baseline - p.y), `${p.text}: ${last.baseline} vs ${p.y}`).toBeLessThanOrEqual(0.5);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(8);
    await page.close();
  });

  it('fonts-webfont: reports custom fonts with source URLs', () => {
    const c = captures.get('fonts-webfont')!;
    const inter = c.fonts.filter((f) => f.isCustomFont);
    expect(inter.length).toBe(2);
    expect(inter.every((f) => /inter-\d00\.woff2$/.test(f.sourceUrl || ''))).toBe(true);
    expect(c.fonts.every((f) => f.isCustomFont)).toBe(true);
  });

  it('card: shadows, gradients, backdrop blur, background image', () => {
    const nodes = all(captures.get('card')!.root);
    const card = nodes.find((n) => n.name === 'card') as IRFrame;
    expect(card.shadows.length).toBe(2);
    expect(card.radius).toEqual([16, 16, 16, 16]);
    const btn = nodes.find((n) => n.name === 'btn') as IRFrame;
    expect(btn.shadows[0].inset).toBe(true);
    expect((nodes.find((n) => n.name === 'glass') as IRFrame).backdropBlur).toBe(8);
    expect((nodes.find((n) => n.name === 'ring') as IRFrame).fills[0].type).toBe('radial');
    expect((nodes.find((n) => n.name === 'cone') as IRFrame).fills[0]).toMatchObject({ type: 'conic', from: 45 });
    const body = nodes.find((n) => n.name === 'body') as IRFrame;
    const html = captures.get('card')!.root as IRFrame;
    expect([...html.fills, ...body.fills].some((f) => f.type === 'linear' && f.angle === 135)).toBe(true);
    expect(nodes.some((n) => n.type === 'image' && n.src.endsWith('photo.png'))).toBe(true);
  });

  it('flex: layout hints are recorded', () => {
    const nodes = all(captures.get('flex')!.root);
    const row = nodes.find((n) => n.name === 'row') as IRFrame;
    expect(row.layoutHints).toMatchObject({ display: 'flex', flexWrap: 'wrap', gap: [12, 20], padding: [16, 16, 16, 16] });
    const col = nodes.find((n) => n.name === 'col') as IRFrame;
    expect(col.layoutHints.flexDirection).toBe('column');
  });

  it('svg-icons: inline SVG serialized with computed colours, <use> resolved, file SVG fetched', () => {
    const svgs = all(captures.get('svg-icons')!.root).filter((n): n is IRSvg => n.type === 'svg');
    expect(svgs.map((s) => s.name).sort()).toEqual(['Check', 'Logo file', 'Star', 'badge']);
    const check = svgs.find((s) => s.name === 'Check')!;
    expect(check.markup).toContain('stroke="rgb(225, 29, 72)"');
    expect(check.markup).not.toContain('class=');
    const star = svgs.find((s) => s.name === 'Star')!;
    expect(star.markup).not.toContain('<use');
    expect(star.markup).toContain('rgb(14, 165, 233)');
    expect(svgs.find((s) => s.name === 'Logo file')!.markup).toContain('#6c5ce7');
  });

  it('pseudo-elements: ::before/::after/::marker captured in order', () => {
    const c = captures.get('pseudo-elements')!;
    expect(byText(c, 'Badge')!.characters).toBe('Badge →');
    expect(all(c.root).some((n) => n.name === '::before' && n.type === 'frame' && n.fills.length === 1)).toBe(true);
    expect(texts(c).filter((t) => t.characters === '•').length).toBe(2);
    expect(byText(c, 'Required')!.characters).toBe('Required field*');
  });

  it('table-email: nested tables and <br><br>', () => {
    const c = captures.get('table-email')!;
    expect(byText(c, 'Hello there')!.characters.startsWith('Hello there,\n\nThis')).toBe(true);
    expect(byText(c, 'font tags')!.runs.some((r) => Math.abs(r.color.r - 1) < 1e-6 && Math.abs(r.color.g - 0.4) < 1e-6)).toBe(true);
  });

  it('broken-input: never crashes and warns about every unsupported feature', () => {
    const c = captures.get('broken-input')!;
    const codes = new Set(c.warnings.map((w) => w.code));
    for (const code of ['filter', 'clip-path', 'mask', 'border-image', 'border-dotted', 'border-double', 'transform-skew', 'gradient', 'unsupported-color', 'iframe', 'canvas', 'video']) {
      expect(codes.has(code), code).toBe(true);
    }
    for (const w of c.warnings) expect(w.selector.length).toBeGreaterThan(0);
    expect(byText(c, 'Shadow DOM text')).toBeTruthy();
    expect(byText(c, 'Inside display:contents')).toBeTruthy();
    expect(byText(c, 'but this is visible')).toBeTruthy();
    expect(byText(c, 'never shown')).toBeFalsy();
    expect(texts(c).some((t) => t.characters.startsWith('hidden'))).toBe(false);
    expect(c.root.box.width).toBe(1024);
  });

  it('selection mode: captures only the chosen element', async () => {
    const { page, result } = await captureFixture(browser, 'card', { selector: '.card' });
    await page.close();
    expect(result.mode).toBe('selection');
    expect(result.root.name).toBe('card');
    expect(result.root.box).toMatchObject({ x: 40, y: 40, width: 320 });
    expect(result.screenshot).toMatchObject({ x: 40, y: 40, width: 320 });
    expect(validateCapture(JSON.parse(JSON.stringify(result))).ok).toBe(true);
    // Root marker is removed afterwards.
    expect(all(result.root).length).toBeGreaterThan(5);
  });

  it('refuses to capture when the browser is zoomed', async () => {
    await expect(captureFixture(browser, 'boxes', { zoom: 1.25 })).rejects.toThrow(/zoom/i);
  });

  it('keeps fractional pixels for a scrolled page in selection mode', async () => {
    const page = await browser.newPage({ viewport: { width: 800, height: 300 } });
    const { fixtureUrl } = await import('./browser');
    await page.goto(fixtureUrl('landing'));
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.locator('.features').evaluate((el) => el.setAttribute('data-iris-root', ''));
    const expected = await page.locator('.features').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
    });
    const cdp = await page.context().newCDPSession(page);
    const { capture } = await import('../packages/extension/src/capture');
    const res = await capture((m, p) => cdp.send(m as never, p as never), { mode: 'selection' });
    expect(res.root.box.x).toBeCloseTo(expected.x, 5);
    expect(res.root.box.y).toBeCloseTo(expected.y, 5);
    expect(res.root.box.width).toBeCloseTo(expected.width, 5);
    expect(await page.evaluate(() => scrollY)).toBe(500);
    expect(await page.evaluate(() => document.querySelectorAll('[data-iris-root]').length)).toBe(0);
    await page.close();
  });
});

it('a clipping 0px-tall body does not clip the page in full mode', async () => {
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body style="overflow:hidden;margin:0"><div style="position:absolute;inset:0;background:red"></div></body>');
  const cdp = await page.context().newCDPSession(page);
  const c = await capture((m, p) => cdp.send(m as never, p as never), { mode: 'full' });
  const body = c.root.type === 'frame' ? c.root.children[0] : undefined;
  expect(body).toMatchObject({ clip: false, box: { height: 0 } });
  await page.close();
});

it('never stores a password, however its type is written', async () => {
  const page = await browser.newPage();
  await page.setContent('<!doctype html><input type="password"><input type="PassWord"><input type="text" value="visible">');
  for (const i of [0, 1]) await page.locator('input').nth(i).fill('hunter2secret');
  const cdp = await page.context().newCDPSession(page);
  const json = JSON.stringify(await capture((m, p) => cdp.send(m as never, p as never), { mode: 'full' }));
  await page.close();
  expect(json).toContain('visible');
  expect(json).toContain('•'.repeat(13));
  expect(json).not.toContain('hunter2secret');
});

describe('stacking and wide-gamut colours', () => {
  let c: Capture;
  beforeAll(async () => {
    const r = await captureFixture(browser, 'stacking');
    c = r.result;
    await r.page.close();
  });
  const section = (id: string) => all(c.root).find((n): n is IRFrame => n.source.id === id)!;
  const last = (id: string) => section(id).children.at(-1)!.source.classes[0];

  it('keeps an element raised from inside a sibling above what it covers', () => {
    expect(last('nested')).toBe('copy');
    expect(last('plain')).toBe('cover');
    expect(last('split')).toBe('cover');
    expect(last('negative')).toBe('copy');
    for (const id of ['nested', 'plain', 'split', 'negative']) expect(section(id).children).toHaveLength(2);
  });

  it('is valid with calc() stops, boxes without height and wide-gamut colours', () => {
    const r = validateCapture(JSON.parse(JSON.stringify(c)));
    if (!r.ok) throw new Error(r.errors.join('\n'));
    expect(c.warnings.filter((w) => w.code === 'unsupported-color')).toEqual([]);
    expect(all(c.root).find((n): n is IRSvg => n.type === 'svg')!.markup).not.toContain('oklch');
  });

  it('converts colours as Chrome paints them', async () => {
    const colors = [
      'oklch(0.7 0.1 200)', 'oklch(0.9796 0.0016 67.01)', 'oklab(0.129999 -0.00404751 -0.027702)', 'lab(47.7841 -0.393182 -10.0268)', 'lab(50 40 -20)',
      'lch(61.803 1.2 272)', 'lch(10.149 0.689 272)', 'lch(50 30 120)', 'color(display-p3 0.5 0.4 0.3)', 'color(srgb-linear 0.2 0.5 0.1)', 'color(xyz 0.3 0.3 0.3)', 'color(xyz-d50 0.3 0.3 0.3)', 'lab(5 1 1)',
      'hsl(none 40% 30%)', 'hsl(210 60% 40%)', 'hwb(none 20% 30%)', 'hwb(120 20% 30%)', 'hwb(40 70% 60%)',
    ];
    const page = await browser.newPage();
    const want = await page.evaluate((list) => {
      const g = document.createElement('canvas').getContext('2d')!;
      return list.map((v) => {
        g.fillStyle = v;
        g.fillRect(0, 0, 1, 1);
        return [...g.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      });
    }, colors);
    await page.close();
    colors.forEach((v, i) => {
      const p = parseColor(v)!;
      [p.r, p.g, p.b].forEach((x, k) => expect(Math.abs(x * 255 - want[i][k]), `${v} channel ${k}`).toBeLessThanOrEqual(1));
    });
  });
});

describe('backgrounds, gradient text and clip-path', () => {
  let c: Capture;
  beforeAll(async () => {
    const r = await captureFixture(browser, 'backgrounds');
    c = r.result;
    await r.page.close();
  });
  const el = (id: string) => all(c.root).find((n): n is IRFrame => n.type === 'frame' && n.source.id === id)!;
  /** Background layers of an element, boxes relative to it. */
  const layers = (id: string) => {
    const f = el(id);
    return f.children.filter((n) => n.source.id === id && n.type !== 'text').map((n) => ({ ...n, box: { ...n.box, x: n.box.x - f.box.x, y: n.box.y - f.box.y } }));
  };

  it('is valid', () => {
    const r = validateCapture(JSON.parse(JSON.stringify(c)));
    if (!r.ok) throw new Error(r.errors.join('\n'));
  });

  it('crops sprites and covers, and places images that do not repeat', () => {
    expect(layers('sprite')).toMatchObject([{ box: { x: 0, y: 0, width: 20, height: 20 }, crop: { x: 0.5, y: 0, width: 0.5, height: 0.5 } }]);
    expect(layers('corner')).toMatchObject([{ box: { x: 75, y: 30, width: 20, height: 20 }, objectFit: 'fill' }]);
    expect(layers('top')).toMatchObject([{ box: { width: 100, height: 60 }, crop: { x: 0, y: 0, width: 1, height: 0.6 } }]);
    expect(layers('centre')).toMatchObject([{ box: { width: 100, height: 60 }, objectFit: 'cover' }]);
    expect(layers('contain')).toMatchObject([{ box: { x: 20, y: 0, width: 60, height: 60 } }]);
  });

  it('repeats from the right corner', () => {
    expect(layers('tiled')).toMatchObject([{ box: { x: 0, y: 0, width: 100, height: 60 }, tile: 20 }]);
    expect(layers('shifted')).toMatchObject([{ type: 'frame', clip: true, box: { x: 0, y: 0, width: 100, height: 60 } }]);
    expect(layers('strip')).toMatchObject([{ box: { x: 0, y: 40, width: 100, height: 20 }, tile: 20 }]);
  });

  it('an image that did not load leaves no placeholder', () => {
    expect(all(c.root).some((n) => n.type === 'image' && n.src.includes('nothing'))).toBe(false);
    expect(c.warnings.filter((w) => w.code === 'background-image')).toHaveLength(1);
  });

  it('puts an SVG icon at the end of a link that wraps', () => {
    const link = all(c.root).find((n): n is IRFrame => n.type === 'frame' && n.source.id === 'icon')!;
    const icon = link.children.find((n) => n.type === 'svg')!;
    const text = link.children.find((n): n is IRText => n.type === 'text')!;
    expect(text.lines).toHaveLength(2);
    expect(icon.box).toMatchObject({ width: 12, height: 12 });
    expect(icon.box.y).toBeGreaterThan(text.lines[0].y + text.lines[0].height - 1);
    expect(icon.box.x).toBeCloseTo(text.lines[1].x + text.lines[1].width + 4, 1);
  });

  it('reads an SVG written into the stylesheet', () => {
    expect(layers('data')).toMatchObject([{ type: 'svg', box: { x: 30, y: 20, width: 40, height: 20 } }]);
  });

  it('gradients keep their size', () => {
    expect(layers('underline')).toMatchObject([{ box: { x: 0, y: 58, width: 100, height: 2 }, fills: [{ type: 'linear' }] }]);
    expect(el('underline').fills).toEqual([]);
    expect(layers('hover')).toEqual([]);
    expect(layers('grid')).toHaveLength(8); // 5 columns and 3 rows of lines
    expect(layers('wide')).toMatchObject([{ clip: true, children: [{ box: { width: 200 } }] }]);
    expect(layers('over').map((n) => n.type)).toEqual(['image', 'frame']); // the gradient stays on top
  });

  it('gradient text carries its background', () => {
    const t = byText(c, 'Gradient')!;
    expect(t.background).toMatchObject({ box: el('text').box, paints: [{ type: 'linear', angle: 90 }] });
    expect(el('text').fills).toEqual([]);
    expect(byText(c, 'Before')!.background).toBeUndefined();
  });

  it('clip-path: inset() clips, and hides what it clips to nothing', () => {
    const inset = el('inset');
    const wrap = all(c.root).find((n): n is IRFrame => n.type === 'frame' && n.children.some((k) => k.source.id === 'inset' && k.type === 'frame'))!;
    expect(inset.box.width).toBe(60); // the clip is found first: it stands in for the element
    expect(inset).toMatchObject({ clip: true, radius: [8, 8, 8, 8], children: [{ box: { width: 100, height: 60 } }] });
    expect(wrap).toBeTruthy();
    expect(byText(c, 'Gone')).toBeUndefined();
    expect(byText(c, 'Point')).toBeUndefined();
    expect(c.warnings.some((w) => w.code === 'clip-path')).toBe(false);
  });
});
