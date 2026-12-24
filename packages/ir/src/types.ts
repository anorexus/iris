/**
 * Iris IR v1 — the contract between the extension (capture) and the Figma plugin (build).
 * All coordinates are absolute page coordinates in CSS pixels, never rounded.
 */

export const IR_VERSION = 1 as const;

/** Colour channels and alpha, each 0..1. */
export type RGBA = { r: number; g: number; b: number; a: number };

export type GradientStop = {
  /** 0..1 along the gradient line (linear/radial) or around the circle (conic). */
  position: number;
  color: RGBA;
};

export type SolidPaint = { type: 'solid'; color: RGBA };
/** CSS angle in degrees: 0 points up ("to top"), 90 points right; clockwise. */
export type LinearPaint = { type: 'linear'; angle: number; stops: GradientStop[] };
export type RadialPaint = {
  type: 'radial';
  shape: 'circle' | 'ellipse';
  /** Centre as fractions of the box (0..1). */
  center: { x: number; y: number };
  /** Radii of the ending shape in CSS px. */
  radius: { x: number; y: number };
  stops: GradientStop[];
};
export type ConicPaint = {
  type: 'conic';
  /** Starting angle in degrees, clockwise from up. */
  from: number;
  center: { x: number; y: number };
  stops: GradientStop[];
};
/** Fills are ordered bottom -> top. */
export type Paint = SolidPaint | LinearPaint | RadialPaint | ConicPaint;

export type BorderStyle =
  | 'none' | 'solid' | 'dashed' | 'dotted' | 'double' | 'groove' | 'ridge' | 'inset' | 'outset' | 'hidden';
export type Side = { width: number; style: BorderStyle; color: RGBA };

export type Shadow = {
  inset: boolean;
  x: number;
  y: number;
  blur: number;
  /** Always 0 for text shadows. */
  spread: number;
  color: RGBA;
};

export type FontStyle = 'normal' | 'italic' | 'oblique';

export type FontRef = {
  /** Family that actually rendered the text (platform font), else first CSS family. */
  family: string;
  /** Numeric CSS weight (100..900, may be fractional for variable fonts). */
  weight: number;
  style: FontStyle;
};

export type FontUse = {
  family: string;
  weight: number;
  style: FontStyle;
  /** The CSS font-family list as computed. */
  cssFamily: string;
  /** Platform font family reported by CSS.getPlatformFontsForNode. */
  platformName?: string;
  postScriptName?: string;
  isCustomFont?: boolean;
  /** @font-face src URL when the font is a web font. */
  sourceUrl?: string;
  /** Number of text runs using it. */
  uses: number;
};

export type WarningSeverity = 'info' | 'warning' | 'error';
export type Warning = { code: string; message: string; selector: string; severity: WarningSeverity };

export type Box = { x: number; y: number; width: number; height: number };

export type Source = { tag: string; id?: string; classes: string[]; role?: string; selector: string };

export type Base = {
  id: string;
  name: string;
  source: Source;
  box: Box;
  opacity: number;
  blendMode?: string;
  /** filter: blur(), as a standard deviation in px. */
  blur?: number;
  /** 2D matrix [a, b, c, d, e, f] around transformOrigin; box is the untransformed box. */
  transform?: number[];
  /** Transform origin in CSS px relative to the box. */
  transformOrigin?: { x: number; y: number };
  paintOrder: number;
};

export type LayoutHints = {
  display: string;
  flexDirection?: string;
  flexWrap?: string;
  justifyContent?: string;
  alignItems?: string;
  /** [row-gap, column-gap] */
  gap?: [number, number];
  /** [top, right, bottom, left] */
  padding: [number, number, number, number];
  /** flex-grow, when above 0. */
  flexGrow?: number;
  /** Used track sizes in px of a grid. */
  gridColumns?: number[];
  gridRows?: number[];
  /** max-width in px, when set in px. */
  maxWidth?: number;
  position: string;
};

export type IRFrame = Base & {
  type: 'frame';
  fills: Paint[];
  borders: { top: Side; right: Side; bottom: Side; left: Side };
  /** [top-left, top-right, bottom-right, bottom-left] in px, after CSS overlap scaling. */
  radius: [number, number, number, number];
  shadows: Shadow[];
  backdropBlur?: number;
  clip: boolean;
  layoutHints: LayoutHints;
  children: IRNode[];
};

export type TextLine = {
  /** Offsets into IRText.characters, end exclusive. */
  start: number;
  end: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Absolute page y of the alphabetic baseline. */
  baseline: number;
};

export type TextDecoration = 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH';

export type TextRun = {
  start: number;
  end: number;
  font: FontRef;
  fontSize: number;
  /** px */
  lineHeight: number;
  /** px */
  letterSpacing: number;
  color: RGBA;
  decoration: TextDecoration;
  href?: string;
};

export type IRText = Base & {
  type: 'text';
  /** Rendered text (text-transform and white-space collapsing applied). */
  characters: string;
  align: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED';
  lines: TextLine[];
  runs: TextRun[];
  textShadows: Shadow[];
  /** background-clip: text. Shows through runs whose colour is not opaque; paints cover `box`, bottom to top. */
  background?: { paints: Paint[]; box: Box };
};

export type IRImage = Base & {
  type: 'image';
  /** Key into Capture.assets: the original URL, or an `iris-still:` key for a picture of a canvas, video, iframe or native control. */
  src: string;
  alt?: string;
  radius: [number, number, number, number];
  objectFit: string;
  /** The part of the image that fills the box, as fractions of the image. Overrides objectFit. */
  crop?: Box;
  /** Repeated from the top-left corner, each copy this many CSS px wide. Overrides objectFit. */
  tile?: number;
  /** Set when absolute or fixed. */
  position?: string;
};

export type IRSvg = Base & { type: 'svg'; markup: string; /** Set when absolute or fixed. */ position?: string };

export type IRNode = IRFrame | IRText | IRImage | IRSvg;

/** A raster image Figma accepts (PNG, JPEG or GIF, at most 4096px a side). */
export type ImageAsset = { data: string; width: number; height: number };

export type Capture = {
  version: 1;
  url: string;
  title?: string;
  capturedAt: string;
  mode: 'full' | 'selection';
  viewport: { width: number; height: number; dpr: number };
  root: IRNode;
  fonts: FontUse[];
  /** Image data keyed by IRImage.src. */
  assets?: Record<string, ImageAsset>;
  screenshot: {
    pngBase64: string;
    /** CSS px region of the page the PNG covers. */
    x: number;
    y: number;
    width: number;
    height: number;
    /** PNG pixels per CSS px. */
    scale: number;
  };
  warnings: Warning[];
  stats: { nodes: number; frames: number; texts: number; images: number; svgs: number; durationMs: number };
};
