/**
 * Minimal in-memory stand-in for the Figma plugin API, enough for the builder.
 * It enforces the real API's rules that matter to us: fonts must be loaded before text is
 * written, ranges must be valid, sizes must be >= 0.01. Auto layout moves and resizes layers as
 * Figma does: turning it on hugs the content, and x/y of children in the flow cannot be set.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export type RangeCall = { prop: string; start: number; end: number; value: any };

let nextId = 1;

class MockTrack {
  private t = 'FLEX';
  private v?: number;
  constructor(private owner: MockNode) {}
  get type() {
    return this.t;
  }
  set type(t: string) {
    this.t = t;
    this.owner.layout();
  }
  get value() {
    return this.v;
  }
  set value(v: number | undefined) {
    this.v = v;
    this.owner.layout();
  }
}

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
  constraints = { horizontal: 'MIN', vertical: 'MIN' };
  maxWidth: number | null = null;
  private min = { Horizontal: null as number | null, Vertical: null as number | null };
  get minWidth() {
    return this.min.Horizontal;
  }
  set minWidth(v: number | null) {
    this.min.Horizontal = v;
    this.layout();
  }
  get minHeight() {
    return this.min.Vertical;
  }
  set minHeight(v: number | null) {
    this.min.Vertical = v;
    this.layout();
  }
  // Grid container
  columns: MockTrack[] = [];
  rows: MockTrack[] = [];
  // Grid child
  cell = { row: 0, column: 0 };
  private spans = { row: 1, column: 1 };
  gridChildHorizontalAlign = 'AUTO';
  gridChildVerticalAlign = 'AUTO';
  private taken(row: number, column: number, except?: MockNode) {
    return this.children.some((c) => c !== except && c.layoutPositioning === 'AUTO' &&
      row >= c.cell.row && row < c.cell.row + c.spans.row && column >= c.cell.column && column < c.cell.column + c.spans.column);
  }
  /** Where Figma puts a layer that is simply appended: the first free cell, adding a row if none is. */
  private autoPlace(c: MockNode) {
    for (let r = 0; ; r++) {
      if (r === this.rows.length) this.rows.push(new MockTrack(this));
      for (let k = 0; k < this.columns.length; k++) {
        if (this.taken(r, k, c)) continue;
        c.cell = { row: r, column: k };
        return;
      }
    }
  }
  enterGrid() {
    this.columns = [new MockTrack(this), new MockTrack(this)];
    this.rows = [new MockTrack(this)];
    for (const c of this.children) this.autoPlace(c);
  }
  private setCount(tracks: MockTrack[], n: number, last: (c: MockNode) => number) {
    if (this.children.some((c) => c.layoutPositioning === 'AUTO' && last(c) >= n)) throw new Error('grid: cannot remove an occupied track');
    while (tracks.length < n) tracks.push(new MockTrack(this));
    tracks.length = n;
    this.layout();
  }
  get gridRowCount() {
    return this.rows.length;
  }
  set gridRowCount(n: number) {
    this.setCount(this.rows, n, (c) => c.cell.row + c.spans.row - 1);
  }
  get gridColumnCount() {
    return this.columns.length;
  }
  set gridColumnCount(n: number) {
    this.setCount(this.columns, n, (c) => c.cell.column + c.spans.column - 1);
  }
  get gridColumnSizes() {
    return this.columns;
  }
  get gridRowSizes() {
    return this.rows;
  }
  appendChildAt(c: MockNode, row: number, column: number) {
    if (this.props.layoutMode !== 'GRID') throw new Error('appendChildAt: not a grid');
    if (row >= this.rows.length || column >= this.columns.length) throw new Error('appendChildAt: out of bounds');
    if (this.taken(row, column, c)) throw new Error('appendChildAt: cell is occupied');
    this.adopt(c, this.children.length);
    c.cell = { row, column };
    this.layout();
  }
  private setSpan(key: 'row' | 'column', n: number) {
    const was = this.spans[key];
    this.spans[key] = n;
    const { row, column } = this.cell;
    for (let r = row; r < row + this.spans.row; r++) {
      for (let k = column; k < column + this.spans.column; k++) {
        if (r < this.parent!.rows.length && k < this.parent!.columns.length && !this.parent!.taken(r, k, this)) continue;
        this.spans[key] = was;
        throw new Error('grid span overlaps or leaves the grid');
      }
    }
    this.parent!.layout();
  }
  set gridRowSpan(n: number) {
    this.setSpan('row', n);
  }
  set gridColumnSpan(n: number) {
    this.setSpan('column', n);
  }
  private layoutGrid(inset: (side: string) => number) {
    const p = this.props;
    const kids = this.children.filter((c) => c.layoutPositioning === 'AUTO');
    const was = [this.width, this.height];
    const tracks = (list: MockTrack[], key: 'row' | 'column', room: number, gap: number, content: (c: MockNode) => number) => {
      const sizes = list.map((t, i) => (t.type === 'FIXED' ? t.value ?? 0
        : t.type === 'HUG' ? Math.max(0, ...kids.filter((c) => c.cell[key] === i && c.spans[key] === 1).map(content)) : 0));
      const flex = list.reduce((t, k) => t + (k.type === 'FLEX' ? k.value ?? 1 : 0), 0);
      const free = Math.max(0, room - sizes.reduce((a, b) => a + b, 0) - gap * (list.length - 1));
      return list.map((t, i) => (t.type === 'FLEX' ? (free * (t.value ?? 1)) / flex : sizes[i]));
    };
    const place = (sizes: number[], gap: number, from: number, n: number) => ({
      at: sizes.slice(0, from).reduce((a, b) => a + b + gap, 0), size: sizes.slice(from, from + n).reduce((a, b) => a + b, gap * (n - 1)),
    });
    const [cg, rg] = [p.gridColumnGap ?? 0, p.gridRowGap ?? 0];
    const [l, r, t, b] = ['Left', 'Right', 'Top', 'Bottom'].map(inset);
    const cols = tracks(this.columns, 'column', this.width - l - r, cg, (c) => c.width);
    const factor = (a: string) => (a === 'CENTER' ? 0.5 : a === 'MAX' ? 1 : 0);
    for (const c of kids) if (c.fill.Horizontal) c.stretch('Horizontal', Math.max(0.01, place(cols, cg, c.cell.column, c.spans.column).size));
    const hugs = p.gridHugHeight;
    if (hugs && this.rows.some((k) => k.type === 'FLEX')) throw new Error('grid: FLEX rows in a HUG frame');
    const rows = tracks(this.rows, 'row', this.height - t - b, rg, (c) => c.height);
    if (hugs) this.height = t + b + rows.reduce((x, y) => x + y, rg * (rows.length - 1));
    for (const c of kids) {
      const h = place(cols, cg, c.cell.column, c.spans.column);
      const v = place(rows, rg, c.cell.row, c.spans.row);
      c.pos = { x: l + h.at + (h.size - c.width) * factor(c.gridChildHorizontalAlign), y: t + v.at + (v.size - c.height) * factor(c.gridChildVerticalAlign) };
    }
    if ((was[0] !== this.width || was[1] !== this.height) && !this.stretching) this.parent?.layout();
  }
  /** Lines of a wrapped row, broken where the next item does not fit. */
  private layoutLines(inset: (side: string) => number) {
    const p = this.props;
    const kids = this.children.filter((c) => c.layoutPositioning === 'AUTO');
    const was = this.height;
    const [l, r, t, b] = ['Left', 'Right', 'Top', 'Bottom'].map(inset);
    const room = this.width - l - r;
    const gap = p.itemSpacing ?? 0;
    const lines: MockNode[][] = [[]];
    let used = 0;
    for (const k of kids) {
      const line = lines[lines.length - 1];
      if (line.length && used + gap + k.width > room + 0.001) {
        lines.push([k]);
        used = k.width;
      } else {
        used += (line.length ? gap : 0) + k.width;
        line.push(k);
      }
    }
    const factor = (a: string) => (a === 'CENTER' ? 0.5 : a === 'MAX' ? 1 : 0);
    let y = t;
    for (const line of lines) {
      const h = Math.max(...line.map((k) => k.height));
      let x = l + (room - line.reduce((a, k) => a + k.width, gap * (line.length - 1))) * factor(p.primaryAxisAlignItems);
      for (const k of line) {
        k.pos = { x, y: y + (h - k.height) * factor(p.counterAxisAlignItems) };
        x += k.width + gap;
      }
      y += h + (p.counterAxisSpacing ?? gap);
    }
    if (p.counterAxisSizingMode !== 'FIXED') this.height = Math.max(y - (p.counterAxisSpacing ?? gap) + b, this.min.Vertical ?? 0);
    if (was !== this.height && !this.stretching) this.parent?.layout();
  }
  fill = { Horizontal: false, Vertical: false };
  stretching = false;
  /** Sized by the parent's auto layout. */
  stretch(axis: 'Horizontal' | 'Vertical', v: number) {
    this.stretching = true;
    if (axis === 'Horizontal') this.width = Math.min(v, this.maxWidth ?? Infinity);
    else this.height = v;
    if (this.type === 'TEXT') (this as unknown as MockText).relayout();
    this.layout();
    this.stretching = false;
  }
  private sizing(axis: 'Horizontal' | 'Vertical') {
    if (this.fill[axis]) return 'FILL';
    if (this.type === 'TEXT') {
      const mode = this.props.textAutoResize;
      return mode === 'WIDTH_AND_HEIGHT' || (mode === 'HEIGHT' && axis === 'Vertical') ? 'HUG' : 'FIXED';
    }
    if ((this.props.layoutMode ?? 'NONE') === 'NONE') return 'FIXED';
    if (this.props.layoutMode === 'GRID') return axis === 'Vertical' && this.props.gridHugHeight ? 'HUG' : 'FIXED';
    const primary = (this.props.layoutMode === 'HORIZONTAL') === (axis === 'Horizontal');
    return (primary ? this.props.primaryAxisSizingMode : this.props.counterAxisSizingMode) === 'FIXED' ? 'FIXED' : 'HUG';
  }
  private setSizing(axis: 'Horizontal' | 'Vertical', v: string) {
    const auto = (this.props.layoutMode ?? 'NONE') !== 'NONE';
    if (v === 'FILL' && !this.inFlow) throw new Error(`layoutSizing${axis}: FILL needs an auto layout parent`);
    if (v === 'HUG' && !auto && this.type !== 'TEXT') throw new Error(`layoutSizing${axis}: HUG needs auto layout or text`);
    this.fill[axis] = v === 'FILL';
    if (auto) {
      const primary = (this.props.layoutMode === 'HORIZONTAL') === (axis === 'Horizontal');
      if (this.props.layoutMode === 'GRID') {
        if (axis === 'Vertical') this.props.gridHugHeight = v === 'HUG';
      } else this.props[primary ? 'primaryAxisSizingMode' : 'counterAxisSizingMode'] = v === 'HUG' ? 'AUTO' : 'FIXED';
      this.layout();
    }
    // A parent cannot hug a child that fills it.
    if (v === 'FILL' && this.parent!.sizing(axis) === 'HUG') this.parent!.setSizing(axis, 'FIXED');
    this.parent?.layout();
  }
  get layoutSizingHorizontal() {
    return this.sizing('Horizontal');
  }
  set layoutSizingHorizontal(v: string) {
    this.setSizing('Horizontal', v);
  }
  get layoutSizingVertical() {
    return this.sizing('Vertical');
  }
  set layoutSizingVertical(v: string) {
    this.setSizing('Vertical', v);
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
    if (p.layoutMode === 'GRID') return this.layoutGrid(inset);
    if (p.layoutWrap === 'WRAP') return this.layoutLines(inset);
    const [s, e, S, E] = row ? ['Left', 'Right', 'Top', 'Bottom'].map(inset) : ['Top', 'Bottom', 'Left', 'Right'].map(inset);
    const main = (n: MockNode) => (row ? n.width : n.height);
    const cross = (n: MockNode) => (row ? n.height : n.width);
    const total = () => kids.reduce((t, k) => t + main(k), 0);
    let gap = p.itemSpacing ?? 0;
    const setMain = (v: number) => (row ? (this.width = v) : (this.height = v));
    const setCross = (v: number) => (row ? (this.height = v) : (this.width = v));
    const was = [this.width, this.height];
    const [fillMain, fillCross] = row ? (['Horizontal', 'Vertical'] as const) : (['Vertical', 'Horizontal'] as const);
    // Children in the flow that fill: equal shares along the axis, the whole room across it.
    const growing = kids.filter((k) => k.fill[fillMain]);
    if (growing.length) {
      const rest = kids.filter((k) => !k.fill[fillMain]).reduce((t, k) => t + main(k), 0);
      const share = Math.max(0.01, (main(this) - s - e - (p.itemSpacing ?? 0) * (kids.length - 1) - rest) / growing.length);
      for (const k of growing) k.stretch(fillMain, share);
    }
    for (const k of kids) if (k.fill[fillCross]) k.stretch(fillCross, Math.max(0.01, cross(this) - S - E));
    const sum = total();
    if (p.primaryAxisSizingMode !== 'FIXED') setMain(s + e + sum + gap * Math.max(0, kids.length - 1));
    if (p.counterAxisSizingMode !== 'FIXED') setCross(S + E + Math.max(0, ...kids.map(cross)));
    const [minMain, minCross] = row ? [this.min.Horizontal, this.min.Vertical] : [this.min.Vertical, this.min.Horizontal];
    setMain(Math.max(main(this), s + e, minMain ?? 0));
    setCross(Math.max(cross(this), S + E, minCross ?? 0));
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
    if ((was[0] !== this.width || was[1] !== this.height) && !this.stretching) this.parent?.layout();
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
    this.adopt(c, this.children.length);
    if (this.props.layoutMode === 'GRID') this.autoPlace(c);
    this.layout();
  }
  insertChild(i: number, c: MockNode) {
    if (c.parent === this) throw new Error('insertChild: moving within a frame is not modelled');
    this.adopt(c, i);
    this.layout();
  }
  private adopt(c: MockNode, i: number) {
    if (c.parent && c.parent !== this) {
      // Leaving a frame ends whatever its auto layout decided.
      c.fill = { Horizontal: false, Vertical: false };
      c.positioning = 'AUTO';
      c.spans = { row: 1, column: 1 };
    }
    if (c.parent) {
      const from = c.parent;
      from.children = from.children.filter((x) => x !== c);
      if (from === this) i = this.children.length;
      else from.layout();
    }
    c.parent = this;
    this.children.splice(i, 0, c);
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
  'paddingBottom', 'paddingLeft', 'itemSpacing', 'primaryAxisAlignItems', 'counterAxisAlignItems', 'layoutWrap', 'counterAxisSpacing',
  'gridRowGap', 'gridColumnGap'];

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
  n.props.effects = [];
  n.props.layoutMode = 'NONE';
  n.props.strokesIncludedInLayout = true; // default since July 2026
  return new Proxy(n, {
    get: (t, k: string) => (FRAME_PROPS.includes(k) || LAYOUT_PROPS.includes(k) ? t.props[k] : (t as any)[k]),
    set: (t, k: string, v) => {
      if (k === 'fills') checkPaints(v);
      if (k === 'effects') checkSpread(t, v);
      if (k.startsWith('padding') && !(v >= 0)) throw new Error(`${k}: must be >= 0 (got ${v})`);
      if (LAYOUT_PROPS.includes(k)) {
        if (k === 'layoutWrap' && !['HORIZONTAL', 'VERTICAL'].includes(t.props.layoutMode)) throw new Error('layoutWrap: needs a row or column');
        if (k === 'layoutMode') t.props.layoutWrap = 'NO_WRAP';
        if (k === 'layoutMode' && v === 'GRID' && t.props.layoutMode !== 'GRID') t.enterGrid();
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
  relayout() {
    const size = this.sizeAt(0);
    const advance = size * 0.5 + (this.at('letterSpacing', 0)?.value ?? 0);
    if (this.props.textAutoResize === 'WIDTH_AND_HEIGHT') this.width = Math.max(1, Math.max(...this._chars.split(/[\n\u2028]/).map((l) => l.length)) * advance);
    if (this.props.textAutoResize === 'NONE') return;
    const lines = this._chars.split(/[\n\u2028]/).reduce((s, l) => s + Math.max(1, Math.ceil((l.length * advance) / this.width - 1e-9)), 0);
    // Figma rounds the height of a text layer up to a whole pixel.
    this.height = Math.ceil(lines * (this.at('lineHeight', 0)?.value ?? size * 1.2) - 1e-3);
    if (!this.stretching) this.parent?.layout();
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
