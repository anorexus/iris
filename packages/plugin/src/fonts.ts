/** Map captured fonts (family, numeric weight, style) to Figma FontNames. Pure, no figma global. */
import type { Capture, FontRef, IRNode } from '@iris/ir/types';
import googleFonts from './google-fonts.json';

export type FigmaFont = { family: string; style: string };

export type FontStatus = 'exact' | 'substitute' | 'missing';

export type FontEntry = {
  key: string;
  /** What the browser rendered. */
  wanted: FontRef;
  /** CSS family list, when known. */
  cssFamily?: string;
  postScriptName?: string;
  isCustomFont?: boolean;
  sourceUrl?: string;
  /** What Figma will use. */
  font: FigmaFont;
  status: FontStatus;
  note: string;
  runs: number;
};

export const fontKey = (f: FontRef) => `${f.family}|${f.weight}|${f.style}`;

const googleKey = (family: string) => family.toLowerCase().replace(/(variable| vf)$/, '').replace(/[\s-]/g, '');
const GOOGLE = new Map((googleFonts as string[]).map((name) => [googleKey(name), name]));

/** The Google Fonts page of a family, or undefined when Google Fonts does not have it. */
export function fontLink(family: string): string | undefined {
  const name = GOOGLE.get(googleKey(family));
  return name ? `https://fonts.google.com/specimen/${name.replace(/ /g, '+')}` : undefined;
}

type Parsed = { style: string; weight: number; italic: boolean; width: boolean };

const WEIGHT_WORDS: [RegExp, number][] = [
  [/(extra|ultra)\s*-?\s*light/, 200],
  [/(extra|ultra)\s*-?\s*bold/, 800],
  [/(semi|demi)\s*-?\s*bold/, 600],
  [/hairline|thin/, 100],
  [/light/, 300],
  [/medium/, 500],
  [/black|heavy/, 900],
  [/bold/, 700],
];

/** Weight and italic implied by a Figma style name such as "SemiBold Italic". */
export function parseStyle(style: string): Parsed {
  const s = style.toLowerCase();
  let weight = 400;
  for (const [re, w] of WEIGHT_WORDS) {
    if (re.test(s)) {
      weight = w;
      break;
    }
  }
  return {
    style,
    weight,
    italic: /italic|oblique|slanted/.test(s),
    width: /condensed|narrow|compressed|expanded|extended|wide|cond\b/.test(s),
  };
}

/** CSS font-weight matching order (css-fonts-4 §5.2). */
export function pickWeight(want: number, available: number[]): number | undefined {
  const ws = [...new Set(available)].sort((a, b) => a - b);
  if (ws.includes(want)) return want;
  const below = ws.filter((w) => w < want).reverse();
  const above = ws.filter((w) => w > want);
  if (want >= 400 && want <= 500) {
    const upTo500 = above.filter((w) => w <= 500);
    return upTo500[0] ?? below[0] ?? above[0];
  }
  if (want < 400) return below[0] ?? above[0];
  return above[0] ?? below[0];
}

export type FontIndex = Map<string, { family: string; styles: Parsed[] }>;

export function indexFonts(fonts: FigmaFont[]): FontIndex {
  const idx: FontIndex = new Map();
  for (const f of fonts) {
    const k = f.family.toLowerCase();
    let e = idx.get(k);
    if (!e) idx.set(k, (e = { family: f.family, styles: [] }));
    e.styles.push(parseStyle(f.style));
  }
  return idx;
}

function chooseStyle(styles: Parsed[], weight: number, italic: boolean): Parsed {
  // Prefer the requested slant, then normal width, then the CSS weight order.
  let pool = styles.filter((s) => s.italic === italic);
  if (pool.length === 0) pool = styles;
  const normalWidth = pool.filter((s) => !s.width);
  if (normalWidth.length) pool = normalWidth;
  const w = pickWeight(weight, pool.map((s) => s.weight))!;
  const at = pool.filter((s) => s.weight === w);
  // Among equal weights prefer the plainest name ("Regular" over "Book", "Italic" over "Regular Italic").
  return at.sort((a, b) => a.style.length - b.style.length)[0];
}

const SANS = ['Inter', 'Arial', 'Helvetica', 'Roboto'];
const SERIF = ['Times New Roman', 'Times', 'Georgia', 'Noto Serif'];
const MONO = ['Roboto Mono', 'Menlo', 'Consolas', 'Courier New', 'SF Mono', 'Source Code Pro', 'JetBrains Mono', 'Courier'];
/** CSS generic families and the Figma families to try for each, in order. */
const GENERIC: Record<string, string[]> = {
  serif: SERIF,
  'sans-serif': SANS,
  monospace: MONO,
  cursive: [],
  fantasy: [],
  'system-ui': SANS,
  'ui-sans-serif': SANS,
  'ui-serif': SERIF,
  'ui-monospace': MONO,
  '-apple-system': SANS,
  blinkmacsystemfont: SANS,
  emoji: [],
  math: [],
};

/** Family names to try: named families as given, generic ones expanded to concrete families. */
function candidates(families: string[]): string[] {
  return families
    .map((f) => f.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean)
    .flatMap((f) => GENERIC[f.toLowerCase()] ?? [f]);
}

const STYLE_WORDS = /^([\s-]*(extra|ultra|semi|demi|hairline|thin|light|regular|normal|book|medium|bold|black|heavy|italic|oblique))+$/;

/**
 * The page's own name for a rendered family that has style words added to it. Chrome names a variable font after
 * its default instance: "Manrope" is reported as "Manrope ExtraLight Medium". When the CSS asks for the full name
 * (as with "Arial Black", Arial), it is a family of its own.
 */
function baseFamily(family: string, cssFamily = ''): string | undefined {
  const full = family.toLowerCase();
  const asked = candidates(cssFamily.split(','));
  if (asked.some((name) => name.toLowerCase() === full)) return undefined;
  return asked.find((name) => full.startsWith(`${name.toLowerCase()} `) && STYLE_WORDS.test(full.slice(name.length)));
}

export function matchFont(
  wanted: FontRef,
  index: FontIndex,
  opts: { cssFamily?: string; fallbackFamily?: string } = {},
): { font: FigmaFont; status: FontStatus; note: string } {
  const italic = wanted.style !== 'normal';
  const describe = `${wanted.family} ${wanted.weight}${italic ? ' italic' : ''}`;
  const fam = index.get(wanted.family.toLowerCase()) ?? index.get(baseFamily(wanted.family, opts.cssFamily)?.toLowerCase() ?? '');
  if (fam) {
    const s = chooseStyle(fam.styles, wanted.weight, italic);
    const exact = s.weight === wanted.weight && s.italic === italic;
    return {
      font: { family: fam.family, style: s.style },
      status: exact ? 'exact' : 'substitute',
      note: exact ? '' : `${describe} is not installed; using ${fam.family} ${s.style}`,
    };
  }
  // Try the rendered family if generic (e.g. a textarea's "monospace"), the rest of the CSS stack,
  // then the fallback family.
  const stack = [wanted.family, ...(opts.cssFamily ? opts.cssFamily.split(',') : [])];
  const chain = [...candidates(stack).filter((f) => f.toLowerCase() !== wanted.family.toLowerCase()), opts.fallbackFamily || 'Inter', 'Inter', 'Roboto'];
  for (const name of chain) {
    const f = index.get(name.toLowerCase());
    if (!f) continue;
    const s = chooseStyle(f.styles, wanted.weight, italic);
    return { font: { family: f.family, style: s.style }, status: 'missing', note: `${wanted.family} is not available in Figma; using ${f.family} ${s.style}` };
  }
  const any = index.values().next().value;
  if (!any) return { font: { family: 'Inter', style: 'Regular' }, status: 'missing', note: 'No fonts available; using Inter Regular' };
  return { font: { family: any.family, style: any.styles[0].style }, status: 'missing', note: `${wanted.family} is not available; using ${any.family}` };
}

function walkRuns(n: IRNode, f: (font: FontRef) => void) {
  if (n.type === 'text') n.runs.forEach((r) => f(r.font));
  else if (n.type === 'frame') n.children.forEach((c) => walkRuns(c, f));
}

/** One entry per distinct run font in the capture. */
export function fontReport(capture: Capture, available: FigmaFont[], fallbackFamily?: string): FontEntry[] {
  const index = indexFonts(available);
  const counts = new Map<string, { ref: FontRef; runs: number }>();
  walkRuns(capture.root, (ref) => {
    const k = fontKey(ref);
    const e = counts.get(k);
    if (e) e.runs++;
    else counts.set(k, { ref, runs: 1 });
  });
  const entries: FontEntry[] = [];
  for (const [key, { ref, runs }] of counts) {
    const use = capture.fonts.find((u) => u.family === ref.family && u.weight === ref.weight && u.style === ref.style);
    const m = matchFont(ref, index, { cssFamily: use?.cssFamily, fallbackFamily });
    entries.push({
      key,
      wanted: ref,
      cssFamily: use?.cssFamily,
      postScriptName: use?.postScriptName,
      isCustomFont: use?.isCustomFont,
      sourceUrl: use?.sourceUrl,
      ...m,
      runs,
    });
  }
  const rank: Record<FontStatus, number> = { missing: 0, substitute: 1, exact: 2 };
  return entries.sort((a, b) => rank[a.status] - rank[b.status] || b.runs - a.runs);
}
