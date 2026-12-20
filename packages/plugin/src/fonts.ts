/** Map captured fonts (family, numeric weight, style) to Figma FontNames. Pure, no figma global. */
import type { Capture, FontRef, IRNode } from '@iris/ir/types';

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

const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', '-apple-system', 'blinkmacsystemfont', 'emoji', 'math']);

function cssFamilies(list: string | undefined): string[] {
  if (!list) return [];
  return list
    .split(',')
    .map((f) => f.trim().replace(/^["']|["']$/g, ''))
    .filter((f) => f && !GENERIC.has(f.toLowerCase()));
}

export function matchFont(
  wanted: FontRef,
  index: FontIndex,
  opts: { cssFamily?: string; fallbackFamily?: string } = {},
): { font: FigmaFont; status: FontStatus; note: string } {
  const italic = wanted.style !== 'normal';
  const describe = `${wanted.family} ${wanted.weight}${italic ? ' italic' : ''}`;
  const fam = index.get(wanted.family.toLowerCase());
  if (fam) {
    const s = chooseStyle(fam.styles, wanted.weight, italic);
    const exact = s.weight === wanted.weight && s.italic === italic;
    return {
      font: { family: fam.family, style: s.style },
      status: exact ? 'exact' : 'substitute',
      note: exact ? '' : `${describe} is not installed; using ${fam.family} ${s.style}`,
    };
  }
  // Try the rest of the CSS stack, then the fallback family.
  const chain = [...cssFamilies(opts.cssFamily).filter((f) => f.toLowerCase() !== wanted.family.toLowerCase()), opts.fallbackFamily || 'Inter', 'Inter', 'Roboto'];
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
