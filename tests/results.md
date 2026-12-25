# Results

## Phase 1: Extension capture (2026-12-21)

Automated: 63 tests pass (`npm test`): schema validity, line boxes and range consistency for every text node, a reference screenshot per fixture, structural snapshots, and feature checks per fixture. There is also an extension e2e test that runs the built extension in Playwright Chromium.

Baseline accuracy: on `typography`, every captured last-line baseline is within 0.5px of an in-browser baseline probe.

Capture at 1024×768, dpr 1, Chrome 159:

| Fixture | Schema | Nodes | Frames | Text | Lines | Images | SVG | Warnings (err/warn/info) | ms |
|---|---|---|---|---|---|---|---|---|---|
| boxes | valid | 15 | 14 | 0 | 0 | 1 | 0 | 0/1/1 | 60 |
| typography | valid | 24 | 13 | 11 | 16 | 0 | 0 | 0/0/0 | 72 |
| fonts-webfont | valid | 10 | 6 | 4 | 4 | 0 | 0 | 0/0/1 | 64 |
| card | valid | 17 | 12 | 4 | 5 | 1 | 0 | 0/0/0 | 87 |
| flex | valid | 36 | 24 | 12 | 12 | 0 | 0 | 0/0/0 | 54 |
| svg-icons | valid | 9 | 4 | 1 | 1 | 0 | 4 | 0/0/0 | 49 |
| pseudo-elements | valid | 18 | 11 | 7 | 7 | 0 | 0 | 0/0/1 | 56 |
| landing | valid | 43 | 27 | 14 | 19 | 0 | 2 | 0/0/1 | 87 |
| table-email | valid | 38 | 32 | 5 | 7 | 1 | 0 | 0/0/0 | 58 |
| broken-input | valid | 37 | 22 | 11 | 11 | 4 | 0 | 0/16/3 | 75 |

Figma accuracy scores: not applicable until Phase 3 (verification diff).

## Phase 2: Plugin, boxes and text (2026-12-21)

Automated: 98 tests pass (`npm test`). Phase 2 adds 35 of them:
- **Builder:** every fixture is captured in Chrome and built into a mocked Figma API. Each IR node becomes exactly one layer, in the same tree and order, with 0 failures. Every frame and placeholder lands on its captured page box to 1e-9px.
- **Feature checks:** per-side stroke weights, corner radii, clipping, opacity, the gray placeholder with its `src` kept, every text run (font, size, line height, letter spacing, colour, decoration, link), alignment and text box sizing.
- **Robustness:** a failing node is skipped with an error warning, and a font that fails to load falls back to Inter. Features left for Phase 3 are reported as `*-pending` warnings.
- **Font matching:** Figma style names are parsed, the CSS weight fallback order is followed, and fonts are reported as exact, substitute or missing.

Visual check in Figma (`boxes`, `typography`): pending, manual.

Figma accuracy scores: not applicable until Phase 3.

## Phase 3: Precision (in progress)

Auto-correct (letter spacing or box width, up to 5%) and a pixel match score are built. Scores below.

Rotation, scale and blend modes are built. Rotated elements are measured upright, so their children rotate with them. Visual check in Figma: done. Skew and flips are not supported.

SVG: inline SVGs are imported as vectors. Visual check in Figma: done. SVG files used in `<img>` are still placeholders.

Gradients and shadows: 111 tests pass. Linear, radial and conic gradients, box and text shadows, inset shadows and backdrop blur are built. Visual check in Figma: done.

Known limits: a box with no background gets a 0% white fill to carry its shadow ; shadow spread is dropped when the layer cannot clip its content. Both are reported as warnings.

Match scores in Figma (Windows): typography 97.3%, card 93.1%, landing 96.3%. Text differences were wrapping; browser line breaks are now pinned (checked in Figma). Card's image placeholder accounts for much of its gap.

## Images

Image data is stored in the capture (`assets`) and imported as image fills. Visual check in Figma: done. `object-position` and `background-position` are not applied; other background sizes are approximated as "cover".

## Auto layout, step 1 (2026-12-23)

Optional, off by default. Rows and columns get fixed-size auto layout when that keeps every child within 0.5px of its place; otherwise the frame keeps exact positions. Not included: hug and fill, wrap, grid, uneven gaps.

Built into the mocked Figma API from five real pages (Tailwind, Stripe, Wikipedia, MDN, GitHub): 3168 of 3877 parent frames, and 529 of 916 with two or more children in the flow. Largest shift from the exact import, over a whole page: 1.0px (3 layers on Wikipedia; 0.51px elsewhere). The mock estimates text widths, so real numbers will differ.

Visual check in Figma: pending, manual. Use `fixtures/autolayout.html`, where each section says what to expect.

## Auto layout, step 2: hug and fill (2026-12-23)

Captures now record `flex-grow` and px `max-width`. Frames hug their content and children fill their frame where the captured sizes come out the same; the rest stay fixed. Text alone in a block wraps to its frame when it takes the same height that way, instead of keeping the browser's line breaks.

Same five pages, mocked: of 4245 layers inside auto layout, 1832 fill and 1186 hug horizontally. Largest frame shift over a whole page: 0.51px.

Visual check in Figma: pending, manual. Use `fixtures/resize.html`.

## Auto layout, step 3: wrap, grid, uneven gaps (2026-12-23)

Figma check of step 1 found that a button should hug with a minimum size; it does now. Frames taller than their content also hug, with their height as the minimum. Wrapped rows, CSS grids (from the captured track sizes) and unevenly spaced rows and columns are built. Uneven gaps add frames named `stack` or `row` around evenly spaced layers.

Same five pages, captured again and mocked: 608 of 853 frames with two or more children in the flow have auto layout. Largest frame shift over a whole page: 0.51px. Still exact positions: overlaps, mixed alignment, more than four levels of uneven gaps, grid items that overlap.

Visual check of steps 2 and 3 in Figma: pending, manual. Use `fixtures/autolayout.html` and `fixtures/resize.html`.

## Auto layout, step 4: overlaps, overflow and paint order (2026-12-23)

Text taller than its frame is centred over it, and text up to 1px outside its frame is moved inside. Layers painted out of order (a sticky header) are put back in reading order when that cannot show. Layers that overlap others or stick out become absolute children, and the rest is laid out. Captures record when an image or SVG is absolute. A gradient on a box with no area no longer fails the layer.

Same five pages, captured again and mocked: 3687 of 3878 frames with children have auto layout. Of 846 with two or more children in the flow, 637 (75%) keep all of them in the flow, 25 pin some in place and 147 have one left in the flow, mostly layers stacked on each other; 37 keep exact positions. Largest frame shift over a whole page: 0.5px. No layer fails to build.

## Live sites: gradients, paint order, colours (2026-12-24)

Captured 22 popular sites at 1440px and rebuilt each in Chrome following the plugin's rules (not real Figma). Fixed:
- **Gradients:** `calc()` stops, boxes with no area, radial sizes with `at`, and `in oklab` directions. Apple, MDN and Tailwind captures failed validation before; all 22 are valid now.
- **Paint order:** overlapping siblings are ordered by what they paint where they meet, so an element raised from inside a sibling stays visible. Negative z-index layers go under their context's content.
- **Colours:** `oklch`, `oklab`, `lab`, `lch`, `hsl`, `hwb`, Display P3, linear sRGB and XYZ are converted to sRGB (clipped), also in SVG markup.

Known limits: when a sibling must be both above and below another, its own order decides. Gradients blend in sRGB.

## Live sites: backgrounds, image loading, gradient text, clip-path (2026-12-24)

Same method, 33 live pages: all valid, no layer fails to build. `fixtures/backgrounds.html` matches its screenshot at 100%.
- **Backgrounds:** size, position, repeat and origin are followed, for images and gradients, also on links that wrap. SVG backgrounds are imported as vectors. An image that did not load is left out.
- **Images** load eight at a time, with a 10 s limit each. IKEA: 29 s to 3 to 5 s.
- **Gradient text** (`background-clip: text`) becomes a gradient text fill.
- **clip-path:** `inset()` becomes a clipping frame; elements clipped to nothing are left out.

Known limits: gradients repeated more than 64 times are approximated by one; other `clip-path` shapes are not supported. Captures now use new optional fields (`crop`, `tile`, `background`), which an older plugin rejects.

Visual check in Figma: pending, manual.

## Live sites: stills, form text, masks, filters (2026-12-24)

Same method (rebuilt in Chrome, not real Figma). 20 new sites, then the 12 lowest of the earlier ones again. All captures valid, no layer fails to build. The match score of the test runner had been broken since the previous round (it always said 100); the numbers below are from the repaired one, which confirms 100% for `fixtures/backgrounds.html`.

| Site | Before | After | | Site | Before | After |
|---|---|---|---|---|---|---|
| NASA | 65.9 | 98.5 | | Stripe | 76.2 | 98.3 |
| Asana | 78.5 | 91.1 | | Slack | 76.9 | 98.1 |
| GitLab | 80.0 | 98.2 | | Discord | 79.4 | 99.1 |
| Mozilla | 83.9 | 97.3 | | Anthropic | 80.0 | 97.6 |
| Astro | 88.7 | 93.5 | | Shopify | 80.4 | 92.8 |
| Cloudflare | 89.2 | 98.8 | | CNN | 82.8 | 98.9 |
| Svelte | 89.4 | 98.4 | | Webflow | 84.9 | 96.4 |
| Atlassian | 93.4 | 98.8 | | Booking | 86.0 | 98.1 |

Pages change between runs, so part of a difference can come from the page itself.

- **Stills:** video, canvas, iframes and native checkboxes, radios, ranges and colour fields are photographed alone on a clear background.
- **Lazy images** are loaded, and all images decoded, before the layout and the screenshot are taken.
- **Form text:** placeholders, the chosen option of a menu and default button labels.
- **Masks:** a plain colour behind one SVG mask becomes a coloured SVG.
- **Filters:** colour functions are applied to colours, SVGs and images, also from a parent; `blur()` becomes a layer blur.
- **Also:** padding, borders and shadows of images and SVGs, `object-position` with `cover`, transparent underlines, hidden images, legacy `clip: rect()`.

Known limits: other masks (gradients, PNG), `drop-shadow()`, `clip-path` polygons, `repeating-*` gradients, the arrow of native menus. Images are stored as PNG when the page uses WebP or AVIF, so files can be large (NASA about 97 MB). Captures use a new optional field (`blur`), which an older plugin rejects.

Visual check in Figma: pending, manual. Use `fixtures/media.html`.

## Live sites: captured at rest (2026-12-25)

Same method (rebuilt in Chrome, not real Figma), 12 sites: all valid, no layer fails to build. Stripe 92.1 to 98.6, CNN 61.6 to 96.4 before and 96.1 to 98.1 after, Asana 97.9 to 99.4; the others within 1 point.
- **Page scripts are paused** from the layout snapshot to the last picture. A full-page screenshot enlarges the viewport, which pages took for scrolling: ad slots closed and sections animated between the snapshot and the screenshot.
- **Transitions are off** during capture, and `<noscript>` stays hidden.
- **After scrolling to load videos** the page gets time to settle back at the top, so a header is not caught in its scrolled state.
- **`video-blank`** is no longer reported for invisible videos.
- **Repeated SVG file backgrounds** are imported; they were placeholders.

Known limits: a playing video can show a different frame in its still than in the screenshot, which lowers the score (Shopify's hero).

## Closed content and the scrollbar (2026-12-25)

Found in a real Figma import of a Shopify page. 12 live sites again, now with a visible scrollbar: no score drops by more than 0.3.
- **Closed `<details>`** and `content-visibility: hidden` content is left out. It was imported on top of the page. MDN: 5721 to 983 layers, same score.
- **The scrollbar is hidden during capture.** The screenshot never has one, so pages in a normal Chrome window were compared 15px too narrow.
