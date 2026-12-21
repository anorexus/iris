/**
 * Minimal in-memory stand-in for the Figma plugin API, enough for the builder.
 * It enforces the real API's rules that matter to us: fonts must be loaded before text is
 * written, ranges must be valid, sizes must be >= 0.01.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export type RangeCall = { prop: string; start: number; end: number; value: any };

let nextId = 1;

export class MockNode {
  id = `m${nextId++}`;
  type: string;
  name = '';
  x = 0;
  y = 0;
  width = 100;
  height = 100;
  opacity = 1;
  parent: MockNode | null = null;
  children: MockNode[] = [];
  pluginData = new Map<string, string>();
  props: Record<string, any> = {};
  removed = false;
  constructor(type: string, readonly api: MockFigma) {
    this.type = type;
  }
  set relativeTransform(m: number[][]) {
    const [[a, c, x], [b, d, y]] = m;
    if (Math.abs(a * a + b * b - 1) > 1e-3 || Math.abs(a * c + b * d) > 1e-3) throw new Error('relativeTransform: only rotation and translation');
    this.props.relativeTransform = m;
    this.x = x;
    this.y = y;
  }
  get relativeTransform() {
    return this.props.relativeTransform;
  }
  resize(w: number, h: number) {
    if (!(w >= 0.01) || !(h >= 0.01)) throw new Error(`resize: size must be >= 0.01 (got ${w}x${h})`);
    this.width = w;
    this.height = h;
    if (this.type === 'TEXT') this.props.textAutoResize = 'NONE';
  }
  appendChild(c: MockNode) {
    if (this.type !== 'FRAME') throw new Error('appendChild on non-frame');
    if (c.parent) c.parent.children = c.parent.children.filter((x) => x !== c);
    c.parent = this;
    this.children.push(c);
  }
  remove() {
    this.removed = true;
    if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this);
  }
  setPluginData(k: string, v: string) {
    this.pluginData.set(k, v);
  }
  getPluginData(k: string) {
    return this.pluginData.get(k) ?? '';
  }
  /** Absolute canvas position. */
  abs(): { x: number; y: number } {
    let x = this.x;
    let y = this.y;
    for (let p = this.parent; p; p = p.parent) (x += p.x), (y += p.y);
    return { x, y };
  }
}

const FRAME_PROPS = ['fills', 'strokes', 'strokeAlign', 'strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight',
  'dashPattern', 'topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius', 'clipsContent', 'effects'];

function checkPaints(paints: any[]) {
  for (const p of paints) {
    if (!p.type.startsWith('GRADIENT_')) continue;
    const [[a, b], [c, d]] = p.gradientTransform;
    if (!(Math.abs(a * d - b * c) > 1e-12)) throw new Error('fills: gradientTransform is not invertible');
    if (p.gradientStops.length < 2) throw new Error('fills: a gradient needs two stops');
    for (const s of p.gradientStops) if (!(s.position >= 0 && s.position <= 1)) throw new Error(`fills: stop position ${s.position}`);
  }
}

function checkSpread(n: MockNode, effects: any[]) {
  if (effects.some((e) => e.spread) && !(n.props.clipsContent && n.props.fills.length)) {
    throw new Error('effects: spread needs visible fills and clipsContent');
  }
}

function frame(api: MockFigma): any {
  const n = new MockNode('FRAME', api);
  n.props.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }]; // Figma's default white fill
  n.props.clipsContent = true; // Figma's default
  return new Proxy(n, {
    get: (t, k: string) => (FRAME_PROPS.includes(k) ? t.props[k] : (t as any)[k]),
    set: (t, k: string, v) => {
      if (k === 'fills') checkPaints(v);
      if (k === 'effects') checkSpread(t, v);
      if (FRAME_PROPS.includes(k)) t.props[k] = v;
      else (t as any)[k] = v;
      return true;
    },
  });
}

export class MockText extends MockNode {
  ranges: RangeCall[] = [];
  private _chars = '';
  fontName: { family: string; style: string } = { family: 'Inter', style: 'Regular' };
  textAlignHorizontal = 'LEFT';
  textAlignVertical = 'TOP';
  constructor(api: MockFigma) {
    super('TEXT', api);
    this.props.textAutoResize = 'WIDTH_AND_HEIGHT';
  }
  get characters() {
    return this._chars;
  }
  set characters(v: string) {
    if (!this.api.isLoaded(this.fontName)) throw new Error(`Cannot write to node with unloaded font "${this.fontName.family} ${this.fontName.style}"`);
    this._chars = v;
    this.relayout();
  }
  get textAutoResize() {
    return this.props.textAutoResize;
  }
  set textAutoResize(v: string) {
    this.props.textAutoResize = v;
    this.relayout();
  }
  private relayout() {
    const size = this.sizeAt(0);
    if (this.props.textAutoResize === 'WIDTH_AND_HEIGHT') this.width = Math.max(1, this._chars.length * size * 0.5);
  }
  sizeAt(i: number): number {
    const r = [...this.ranges].reverse().find((c) => c.prop === 'fontSize' && c.start <= i && c.end > i);
    return r ? r.value : 12;
  }
  private range(prop: string, start: number, end: number, value: any) {
    if (!(start >= 0 && end <= this._chars.length && start < end)) throw new Error(`${prop}: bad range ${start}-${end} of ${this._chars.length}`);
    if (this.api.failRange === prop) throw new Error(`${prop}: forced failure`);
    if (prop === 'fontName' && !this.api.isLoaded(value)) throw new Error(`unloaded font ${value.family} ${value.style}`);
    this.ranges.push({ prop, start, end, value });
    if (prop === 'fontSize') this.relayout();
  }
  setRangeFontName(s: number, e: number, v: any) { this.range('fontName', s, e, v); }
  setRangeFontSize(s: number, e: number, v: any) { this.range('fontSize', s, e, v); }
  setRangeLineHeight(s: number, e: number, v: any) { this.range('lineHeight', s, e, v); }
  setRangeLetterSpacing(s: number, e: number, v: any) { this.range('letterSpacing', s, e, v); }
  setRangeFills(s: number, e: number, v: any) { this.range('fills', s, e, v); }
  setRangeTextDecoration(s: number, e: number, v: any) { this.range('textDecoration', s, e, v); }
  setRangeHyperlink(s: number, e: number, v: any) {
    // Real Figma rejects non-web URLs such as file:///page.html#.
    if (v && !/^(https?:|mailto:)/i.test(v.value)) throw new Error('in setRangeHyperlink: Unsupported or invalid hyperlink url');
    this.range('hyperlink', s, e, v);
  }
  /** Value of a range property at character i (last write wins). */
  at(prop: string, i: number): any {
    return [...this.ranges].reverse().find((c) => c.prop === prop && c.start <= i && c.end > i)?.value;
  }
}

export class MockFigma {
  loaded = new Set<string>();
  created: MockNode[] = [];
  failLoad = new Set<string>();
  /** Throw from createText/createFrame on the Nth call (1-based), to test isolation. */
  failOn?: { kind: 'text' | 'frame'; nth: number };
  /** Throw from this setRange* property on every text node, to test cleanup after a partial build. */
  failRange?: string;
  private counts = { text: 0, frame: 0 };
  constructor(public fonts: { family: string; style: string }[]) {}
  isLoaded(f: { family: string; style: string }) {
    return this.loaded.has(`${f.family}|${f.style}`);
  }
  createNodeFromSvg(markup: string) {
    if (!markup.startsWith('<svg')) throw new Error('createNodeFromSvg: not SVG');
    const n = frame(this);
    n.width = Number(/ width="([\d.]+)"/.exec(markup)?.[1] ?? 100);
    n.height = Number(/ height="([\d.]+)"/.exec(markup)?.[1] ?? 100);
    n.setPluginData('mockSvg', markup);
    this.created.push(n);
    return n;
  }
  base64Decode(data: string) {
    return new Uint8Array(Buffer.from(data, 'base64'));
  }
  createImage(bytes: Uint8Array) {
    const magic = Buffer.from(bytes.slice(0, 3)).toString('hex');
    if (!['89504e', 'ffd8ff', '474946'].includes(magic)) throw new Error('createImage: not PNG, JPEG or GIF');
    return { hash: `img${bytes.length}` };
  }
  async loadFontAsync(f: { family: string; style: string }) {
    const k = `${f.family}|${f.style}`;
    if (this.failLoad.has(k) || !this.fonts.some((x) => x.family === f.family && x.style === f.style)) throw new Error(`font not found ${k}`);
    this.loaded.add(k);
  }
  async listAvailableFontsAsync() {
    return this.fonts.map((fontName) => ({ fontName }));
  }
  createFrame(): any {
    if (this.failOn?.kind === 'frame' && ++this.counts.frame === this.failOn.nth) throw new Error('boom (frame)');
    const f = frame(this);
    this.created.push(f);
    return f;
  }
  createText(): any {
    if (this.failOn?.kind === 'text' && ++this.counts.text === this.failOn.nth) throw new Error('boom (text)');
    const t = new MockText(this);
    this.created.push(t);
    return t;
  }
}

const styles = (family: string, list: string[]) => list.map((style) => ({ family, style }));
/** A font list resembling Figma desktop on macOS. */
export const MAC_FONTS = [
  ...styles('Inter', ['Thin', 'Light', 'Regular', 'Medium', 'Semi Bold', 'Bold', 'Extra Bold', 'Black', 'Italic', 'Bold Italic']),
  ...styles('Georgia', ['Regular', 'Bold', 'Italic', 'Bold Italic']),
  ...styles('Helvetica', ['Regular', 'Bold', 'Oblique', 'Bold Oblique', 'Light']),
  ...styles('Helvetica Neue', ['Regular', 'Medium', 'Bold', 'Light', 'Condensed Bold']),
  ...styles('Arial', ['Regular', 'Bold', 'Italic', 'Bold Italic']),
  ...styles('Menlo', ['Regular', 'Bold', 'Italic', 'Bold Italic']),
  ...styles('Times', ['Regular', 'Bold', 'Italic', 'Bold Italic']),
  ...styles('Verdana', ['Regular', 'Bold', 'Italic', 'Bold Italic']),
  ...styles('Roboto', ['Regular', 'Bold']),
];
