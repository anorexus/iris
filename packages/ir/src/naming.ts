/** Layer naming rules (build plan section 6). Pure functions, shared by capture and plugin. */

const SEMANTIC_TAGS = new Set([
  'header', 'nav', 'main', 'footer', 'aside', 'section', 'article', 'button', 'form', 'figure',
  'figcaption', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'label', 'input',
  'select', 'textarea', 'dialog', 'details', 'summary', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);

const TAILWIND_PREFIX =
  /^-?(p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|w|h|size|min-w|max-w|min-h|max-h|text|bg|border|rounded|flex|grid|gap|gap-x|gap-y|items|justify|content|self|place|font|leading|tracking|shadow|opacity|z|top|left|right|bottom|inset|space|divide|ring|outline|overflow|cursor|transition|duration|ease|delay|animate|col|row|order|grow|shrink|basis|object|aspect|decoration|underline|line-through|no-underline|uppercase|lowercase|capitalize|normal-case|truncate|whitespace|break|align|list|fill|stroke|translate|rotate|scale|skew|origin|backdrop|blur|filter|mix-blend|from|via|to|select|pointer-events|resize|scroll|snap|touch|will-change|sr-only|not-sr-only|container|block|inline|inline-block|inline-flex|hidden|absolute|relative|fixed|sticky|static|visible|invisible|italic|not-italic|antialiased|subpixel-antialiased|isolate|table|contents|clearfix|float|clear|columns|indent|hyphens|accent|caret|appearance|sm|md|lg|xl)(-|$)/;
/** Utilities that only count with a dash suffix (box-border, p-4); bare names are meaningful. */
const DASH_ONLY = /^(box|p|m|w|h|z|col|row|list|fill|from|via|to|text|bg|font|top|left|right|bottom|order|space|select|scroll|snap|touch|origin|scale|rotate|translate|basis|grow|shrink|align|break|indent|accent|caret|content|place|self|items|justify|inset|size|leading|tracking|object|aspect|decoration|outline|ring|divide|cursor|duration|ease|delay|animate|blur|backdrop|filter|mix-blend|stroke|columns|appearance|hyphens|resize|pointer-events|will-change|whitespace|overflow)$/;
const VARIANT = /^[\w-]+:/; // hover:, md:, dark:, [&>*]:
const ARBITRARY = /\[.*\]/; // w-[13px]
const HASHED = [
  /^css-[a-z0-9]+$/i, // emotion
  /^sc-[a-z0-9]+$/i, // styled-components
  /^jsx-\d+$/, // styled-jsx
  /^svelte-[a-z0-9]+$/i,
  /^_?[a-zA-Z]+_[a-zA-Z0-9]+__[a-zA-Z0-9]{4,}$/, // CSS modules: Button_root__a1b2c
  /^[a-zA-Z]{1,3}[0-9][a-zA-Z0-9]{4,}$/, // e.g. aB3xYz
  /^_[a-zA-Z0-9]{5,}$/, // _1x2y3
  /^[a-z0-9]{6,}$/i, // random tokens (only rejected when they contain a digit, see below)
];

export function isMeaningfulClass(c: string): boolean {
  if (!c || c.length < 2) return false;
  if (VARIANT.test(c) || ARBITRARY.test(c)) return false;
  if (TAILWIND_PREFIX.test(c) && !DASH_ONLY.test(c)) return false;
  for (const re of HASHED.slice(0, -1)) if (re.test(c)) return false;
  // Pure random-looking tokens: long, no separators, containing digits.
  if (HASHED[HASHED.length - 1].test(c) && /\d/.test(c) && !/[-_]/.test(c)) return false;
  return true;
}

export type NameInput = {
  tag: string;
  attrs: Record<string, string>;
  classes: string[];
};

/** Name for a frame-like element. */
export function elementName({ tag, attrs, classes }: NameInput): string {
  const t = tag.toLowerCase();
  if (attrs['data-figma-name']) return attrs['data-figma-name'];
  if (attrs.id) return attrs.id;
  const cls = classes.find(isMeaningfulClass);
  if (cls) return cls;
  if (attrs.role) return attrs.role;
  if (SEMANTIC_TAGS.has(t)) return t;
  return t;
}

export function textName(characters: string): string {
  const s = characters.replace(/\s+/g, ' ').trim();
  return s.length > 40 ? s.slice(0, 40) : s || 'text';
}

export function svgName(input: NameInput & { title?: string }): string {
  if (input.attrs['data-figma-name']) return input.attrs['data-figma-name'];
  if (input.title) return input.title.trim();
  if (input.attrs['aria-label']) return input.attrs['aria-label'];
  const cls = input.classes.find(isMeaningfulClass);
  if (cls) return cls;
  if (input.attrs.id) return input.attrs.id;
  return 'svg';
}

export function imageName(input: NameInput & { src?: string }): string {
  if (input.attrs['data-figma-name']) return input.attrs['data-figma-name'];
  if (input.attrs.alt) return input.attrs.alt;
  const src = input.src || input.attrs.src || '';
  if (src && !src.startsWith('data:')) {
    try {
      const file = new URL(src, 'http://x/').pathname.split('/').filter(Boolean).pop();
      if (file) return decodeURIComponent(file);
    } catch {
      /* fall through */
    }
  }
  return elementName(input) === input.tag.toLowerCase() ? 'image' : elementName(input);
}
