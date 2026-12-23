/**
 * Minimal in-memory stand-in for the Figma plugin API, enough for the builder.
 * It enforces the real API's rules that matter to us: fonts must be loaded before text is
 * written, ranges must be valid, sizes must be >= 0.01. Auto layout moves and resizes layers as
 * Figma does: turning it on hugs the content, and x/y of children in the flow cannot be set.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export type RangeCall = { prop: string; start: number; end: number; value: any };

let nextId = 1;

export class MockNode {
  id = `m${nextId++}`;
  type: string;
  name = '';
  private pos = { x: 0, y: 0 };
  private positioning = 'AUTO';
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
  get layoutPositioning() {
    return this.positioning;
  }
  set layoutPositioning(v: string) {
    if (v === 'ABSOLUTE' && (this.parent?.props.layoutMode ?? 'NONE') === 'NONE') throw new Error('layoutPositioning: parent has no auto layout');
    this.positioning = v;
    this.parent?.layout();
  }
  private get inFlow() {
    return !!this.parent && (this.parent.props.layoutMode ?? 'NONE') !== 'NONE' && this.layoutPositioning === 'AUTO';
  }
  get x() {
    return this.pos.x;
  }
  set x(v: number) {
    if (!this.inFlow) this.pos.x = v;
  }
  get y() {
    return this.pos.y;
  }
  set y(v: number) {
    if (!this.inFlow) this.pos.y = v;
  }
  /** Figma's auto layout for one row or column (layout version of July 2026). */
  layout() {
    const p = this.props;
    if ((p.layoutMode ?? 'NONE') === 'NONE') return;
    const row = p.layoutMode === 'HORIZONTAL';
    const kids = this.children.filter((c) => c.layoutPositioning === 'AUTO');
    const stroke = (side: string) => (p.strokesIncludedInLayout && p.strokes?.length ? p[`stroke${side}Weight`] ?? 1 : 0);
    const inset = (side: string) => (p[`padding${side}`] ?? 0) + stroke(side);
    const [s, e, S, E] = row ? ['Left', 'Right', 'Top', 'Bottom'].map(inset) : ['Top', 'Bottom', 'Left', 'Right'].map(inset);
    const main = (n: MockNode) => (row ? n.width : n.height);
    const cross = (n: MockNode) => (row ? n.height : n.width);
    const sum = kids.reduce((t, k) => t + main(k), 0);
    let gap = p.itemSpacing ?? 0;
    const setMain = (v: number) => (row ? (this.width = v) : (this.height = v));
    const setCross = (v: number) => (row ? (this.height = v) : (this.width = v));
    if (p.primaryAxisSizingMode !== 'FIXED') setMain(s + e + sum + gap * Math.max(0, kids.length - 1));
    if (p.counterAxisSizingMode !== 'FIXED') setCross(S + E + Math.max(0, ...kids.map(cross)));
    setMain(Math.max(main(this), s + e));
    setCross(Math.max(cross(this), S + E));
    const align = p.primaryAxisAlignItems ?? 'MIN';
    if (align === 'SPACE_BETWEEN') gap = kids.length > 1 ? Math.max(0, (main(this) - s - e - sum) / (kids.length - 1)) : 0;
    const used = sum + gap * Math.max(0, kids.length - 1);
    const left = main(this) - s - e - used;
    let at = s + (align === 'CENTER' ? left / 2 : align === 'MAX' ? left : 0);
    for (const k of kids) {
      const room = cross(this) - S - E - cross(k);
      const c = S + (p.counterAxisAlignItems === 'CENTER' ? room / 2 : p.counterAxisAlignItems === 'MAX' ? room : 0);
      k.pos = row ? { x: at, y: c } : { x: c, y: at };
      at += main(k) + gap;
    }
  }
  set relativeTransform(m: number[][]) {
    const [[a, c, x], [b, d, y]] = m;
    if (Math.abs(a * a + b * b - 1) > 1e-3 || Math.abs(a * c + b * d) > 1e-3) throw new Error('relativeTransform: only rotation and translation');
    this.props.relativeTransform = m;
    this.x = x;
    this.y = y;
  }
  get relativeTransform() {
    const [[a, c], [b, d]] = this.props.relativeTransform ?? [[1, 0], [0, 1]];
    return [[a, c, this.x], [b, d, this.y]];
  }
  resize(w: number, h: number) {
    if (!(w >= 0.01) || !(h >= 0.01)) throw new Error(`resize: size must be >= 0.01 (got ${w}x${h})`);
    this.width = w;
    this.height = h;
    if (this.type === 'TEXT') this.props.textAutoResize = 'NONE';
    this.layout();
  }
  appendChild(c: MockNode) {
    if (this.type !== 'FRAME') throw new Error('appendChild on non-frame');
    if (c.parent) c.parent.children = c.parent.children.filter((x) => x !== c);
    c.parent = this;
    this.children.push(c);
    this.layout();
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
const LAYOUT_PROPS = ['layoutMode', 'primaryAxisSizingMode', 'counterAxisSizingMode', 'strokesIncludedInLayout', 'paddingTop', 'paddingRight',
  'paddingBottom', 'paddingLeft', 'itemSpacing', 'primaryAxisAlignItems', 'counterAxisAlignItems'];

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
  n.props.layoutMode = 'NONE';
  n.props.strokesIncludedInLayout = true; // default since July 2026
  return new Proxy(n, {
    get: (t, k: string) => (FRAME_PROPS.includes(k) || LAYOUT_PROPS.includes(k) ? t.props[k] : (t as any)[k]),
    set: (t, k: string, v) => {
      if (k === 'fills') checkPaints(v);
      if (k === 'effects') checkSpread(t, v);
      if (k.startsWith('padding') && !(v >= 0)) throw new Error(`${k}: must be >= 0 (got ${v})`);
      if (LAYOUT_PROPS.includes(k)) {
        t.props[k] = v;
        t.layout();
      } else if (FRAME_PROPS.includes(k)) t.props[k] = v;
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
    const advance = size * 0.5 + (this.at('letterSpacing', 0)?.value ?? 0);
    if (this.props.textAutoResize === 'WIDTH_AND_HEIGHT') this.width = Math.max(1, Math.max(...this._chars.split(/[\n\u2028]/).map((l) => l.length)) * advance);
    if (this.props.textAutoResize === 'NONE') return;
    const lines = this._chars.split(/[\n\u2028]/).reduce((s, l) => s + Math.max(1, Math.ceil((l.length * advance) / this.width - 1e-9)), 0);
    this.height = lines * (this.at('lineHeight', 0)?.value ?? size * 1.2);
    this.parent?.layout();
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
    if (prop === 'fontSize' || prop === 'lineHeight' || prop === 'letterSpacing') this.relayout();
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
