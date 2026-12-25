/** Indexed view over a DOMSnapshot.captureSnapshot result (first document only). */

export const STYLE_PROPS = [
  'display', 'position', 'visibility', 'opacity', 'overflow-x', 'overflow-y', 'z-index',
  'background-color', 'background-image', 'background-size', 'background-position-x', 'background-position-y', 'background-repeat', 'background-origin', 'background-clip', '-webkit-background-clip',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
  'border-image-source', 'box-shadow', 'text-shadow', 'color', '-webkit-text-fill-color',
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
  'text-align', 'text-decoration-line', 'text-decoration-color', 'text-transform', 'white-space', 'direction', 'writing-mode',
  'transform', 'transform-origin', 'mix-blend-mode', 'backdrop-filter', 'filter', 'clip-path',
  'mask-image', '-webkit-mask-image', 'mask-size', 'mask-position', 'mask-repeat', 'mask-origin', 'clip', 'appearance', 'object-position', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items',
  'row-gap', 'column-gap', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'object-fit',
  'flex-grow', 'max-width', 'grid-template-columns', 'grid-template-rows',
] as const;

export type StyleProp = (typeof STYLE_PROPS)[number];
export type Style = Record<StyleProp, string>;

export type TextBox = { start: number; length: number; x: number; y: number; width: number; height: number };

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Set on rotated elements while the snapshot is taken: "a,b,c,d". */
export const ROTATION_ATTR = 'data-iris-rotation';

/** Set, while the snapshot is taken, on elements whose content Chrome does not draw. */
export const UNDRAWN_ATTR = 'data-iris-undrawn';

/** Other extensions' iframes are navigated here for the capture; they are not part of the page. */
export const BLANKED_URL = 'about:blank#iris';

export class Snap {
  readonly strings: string[];
  readonly doc: any;
  readonly count: number;
  readonly children: number[][];
  readonly layoutsOf = new Map<number, number[]>();
  readonly boxesOf = new Map<number, TextBox[]>();
  private readonly rare: Record<string, Map<number, number>> = {};
  private readonly styleCache = new Map<number, Style>();
  private readonly attrCache = new Map<number, Record<string, string>>();
  /** Iframe nodes blanked for the capture. */
  readonly blanked = new Set<number>();
  readonly contentWidth: number;
  readonly contentHeight: number;

  constructor(result: { documents: any[]; strings: string[] }) {
    this.strings = result.strings;
    this.doc = result.documents[0];
    const n = this.doc.nodes;
    this.count = n.parentIndex.length;
    this.children = Array.from({ length: this.count }, () => []);
    for (let i = 0; i < this.count; i++) {
      const p = n.parentIndex[i];
      if (p >= 0) this.children[p].push(i);
    }
    const l = this.doc.layout;
    for (let li = 0; li < l.nodeIndex.length; li++) {
      const ni = l.nodeIndex[li];
      const arr = this.layoutsOf.get(ni);
      if (arr) arr.push(li);
      else this.layoutsOf.set(ni, [li]);
    }
    const t = this.doc.textBoxes;
    for (let i = 0; i < t.layoutIndex.length; i++) {
      const li = t.layoutIndex[i];
      const [x, y, width, height] = t.bounds[i];
      const box = { start: t.start[i], length: t.length[i], x, y, width, height };
      const arr = this.boxesOf.get(li);
      if (arr) arr.push(box);
      else this.boxesOf.set(li, [box]);
    }
    for (const arr of this.boxesOf.values()) arr.sort((a, b) => a.start - b.start);
    for (const key of ['pseudoType', 'currentSourceURL', 'inputValue', 'textValue', 'shadowRootType']) {
      const rd = n[key];
      const m = new Map<number, number>();
      if (rd) rd.index.forEach((idx: number, k: number) => m.set(idx, rd.value[k]));
      this.rare[key] = m;
    }
    n.contentDocumentIndex?.index.forEach((ni: number, k: number) => {
      if (this.str(result.documents[n.contentDocumentIndex.value[k]]?.documentURL) === BLANKED_URL) this.blanked.add(ni);
    });
    // Content that is not drawn has a layout when the page has measured it.
    const drop = (ni: number) => {
      this.layoutsOf.delete(ni);
      this.children[ni].forEach(drop);
    };
    for (let i = 0; i < this.count; i++) {
      if (!(UNDRAWN_ATTR in this.attrs(i))) continue;
      const summary = this.tag(i) === 'details' ? this.children[i].find((c) => this.tag(c) === 'summary') : undefined;
      const drawn = (c: number) => c === summary || (this.tag(i) === 'details' && !!this.pseudo(c));
      this.children[i].filter((c) => !drawn(c)).forEach(drop);
      this.children[i] = this.children[i].filter(drawn);
    }
    this.contentWidth = this.doc.contentWidth ?? 0;
    this.contentHeight = this.doc.contentHeight ?? 0;
  }

  str(i: number | undefined): string {
    return i === undefined || i < 0 ? '' : this.strings[i];
  }
  nodeType(ni: number): number {
    return this.doc.nodes.nodeType[ni];
  }
  nodeName(ni: number): string {
    return this.str(this.doc.nodes.nodeName[ni]);
  }
  tag(ni: number): string {
    return this.nodeName(ni).toLowerCase();
  }
  backendId(ni: number): number {
    return this.doc.nodes.backendNodeId[ni];
  }
  pseudo(ni: number): string | undefined {
    const v = this.rare.pseudoType.get(ni);
    return v === undefined ? undefined : this.str(v);
  }
  rareString(key: 'currentSourceURL' | 'inputValue' | 'textValue', ni: number): string | undefined {
    const v = this.rare[key].get(ni);
    return v === undefined ? undefined : this.str(v);
  }
  attrs(ni: number): Record<string, string> {
    let a = this.attrCache.get(ni);
    if (a) return a;
    a = {};
    const raw: number[] = this.doc.nodes.attributes?.[ni] || [];
    for (let i = 0; i + 1 < raw.length; i += 2) a[this.str(raw[i]).toLowerCase()] = this.str(raw[i + 1]);
    this.attrCache.set(ni, a);
    return a;
  }
  layout(ni: number): number | undefined {
    return this.layoutsOf.get(ni)?.[0];
  }
  bounds(li: number): { x: number; y: number; width: number; height: number } {
    const [x, y, width, height] = this.doc.layout.bounds[li];
    return { x, y, width, height };
  }
  layoutText(li: number): string | null {
    const t = this.doc.layout.text[li];
    return t === undefined || t < 0 ? null : this.strings[t];
  }
  paintOrder(li: number | undefined): number {
    if (li === undefined) return 0;
    return this.doc.layout.paintOrders?.[li] ?? 0;
  }
  blendedBg(li: number): string | undefined {
    const v = this.doc.layout.blendedBackgroundColors?.[li];
    return v === undefined || v < 0 ? undefined : this.strings[v];
  }
  hasStyle(li: number): boolean {
    const s = this.doc.layout.styles[li];
    return !!s && s.some((v: number) => v >= 0);
  }
  style(li: number): Style {
    let s = this.styleCache.get(li);
    if (s) return s;
    const idx: number[] = this.doc.layout.styles[li] || [];
    s = {} as Style;
    STYLE_PROPS.forEach((p, i) => ((s as any)[p] = this.str(idx[i])));
    this.styleCache.set(li, s);
    return s;
  }
  /** Does this node or any descendant have a layout object? */
  hasRenderedDescendant(ni: number): boolean {
    if (this.layoutsOf.has(ni)) return true;
    return this.children[ni].some((c) => this.hasRenderedDescendant(c));
  }
  parent(ni: number): number {
    return this.doc.nodes.parentIndex[ni];
  }
}
