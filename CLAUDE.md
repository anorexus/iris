# Iris

Current phase: **Phase 3 (precision) complete and approved.** Image import added and approved.

## Commands
- `npm install`, then `npx playwright install chromium` (needed only for the extension e2e test)
- `npm run build`: regenerate the IR JSON schema + standalone validator, build the extension (`packages/extension/dist`) and the plugin (`packages/plugin/dist`)
- `npm test`: all Vitest suites (capture uses installed Chrome via CDP; the extension e2e needs a build)
- `npm run typecheck`
- `npm run pack`: build, then write `release/iris-alpha.zip` and `release/iris-chrome-store.zip` (extension only, for the Chrome Web Store dashboard; CI keeps it as a workflow artifact). Local only. Publishing is automatic: every push to `main` runs `.github/workflows/release.yml`, which creates a GitHub Release `vMAJOR.MINOR.PATCH` (patch auto-incremented; bump major/minor in `packages/extension/static/manifest.json`). The landing page links to the latest release asset
- `node scripts/run.mjs scripts/site-assets.ts`: regenerate the landing page's screenshots, fonts and `site/layers.js`, and the plugin's `src/sample.json`, from the built extension
- `node scripts/run.mjs scripts/store-assets.ts`: regenerate the store images in `store/` and the padded `assets/icon-128.png` from the landing page's screenshots. `store/listing.md` holds the listing text and permission justifications
- `scripts/version.mjs`: the one version source for both builds. `IRIS_VERSION` (CI), else the release tag on an unchanged release commit, else the last release plus `-dev`. Shown as a pill at the top left of the in-page panel, and at the top right of the popup and of the plugin's first screen. `static/manifest.json` sets only major.minor
- `scripts/publish-chrome.mjs`: submits the latest release to the Chrome Web Store when the extension changed. Run by `.github/workflows/chrome-store.yml` after each release and daily; off until the repository variable `CHROME_EXTENSION_ID` is set. Setup in `store/auto-publish.md`. The Figma plugin is published by hand
- `node scripts/run.mjs scripts/capture-fixture.ts <fixture> [selector]`: write `test-output/<fixture>.json`
- `node scripts/run.mjs scripts/export-captures.ts [fixture…]`: write importable captures to `test-output/captures/`
- `node scripts/run.mjs scripts/results.ts`: print the per-fixture results table for `tests/results.md`

## Layout
- `packages/ir`: IR types (`src/types.ts` is the contract), naming rules, schema (`schema/` is generated, do not edit), Ajv validator
- `packages/extension/src/capture`: transport-agnostic `capture(send, opts)` (CDP). Used by the service worker (chrome.debugger) and by tests (Playwright CDPSession)
  - `snapshot.ts`: indexed DOMSnapshot; `build.ts`: snapshot to IR; `css.ts`: computed-value parsers; `filters.ts`: CSS filters applied to colours; `page-fns.ts`: functions run in the page (must be self-contained, they are sent as source text)
- `packages/extension/src`: `background.ts` (worker), `picker.ts` (injected), `resizer.ts` (injected viewport size pill), `size.ts` (the size fields and presets, shared by the pill, the panel and the popup), `panel.ts` (injected menu, opened by the toolbar icon; reuses `static/popup.html` and `popup.css`), `popup.ts` (the same menu in Chrome's popup, the fallback where the panel cannot show: `chrome://` pages, open modal dialogs), `viewer.ts` (debug view), `store.ts` (IndexedDB)
- `packages/plugin`: Figma plugin. `manifest.json` (import this in Figma desktop), `src/main.ts` (sandbox entry, the only file using the `figma` global), `src/builder.ts` (IR to nodes, Figma API injected), `src/paints.ts` (gradients and shadows, pure), `src/autofit.ts` (text auto-correct), `src/autolayout.ts` (optional auto layout: rows, columns, wraps, grids and nested groups for uneven gaps, with hug and fill; inferred from built geometry), `src/diff.ts` (pixel compare, pure), `src/fonts.ts` (font matching/report), `src/ui.*` (bundled into one `dist/ui.html`)
- `site/`: static landing page (no build step), deployed to GitHub Pages by `.github/workflows/pages.yml` on push to `main`; `site/demo` is the sample page shown in it. `site/freya.css` holds the Freya tokens and components it uses (copied from the `freya` repo); `site/style.css` is layout only and takes colour, type and motion from those tokens.
- `fixtures/`: test pages; `tests/`: Vitest suites and snapshots; `tests/results.md`: results per phase

## Conventions
- The extension has no host permissions: it works only on the tab whose toolbar icon was clicked (`activeTab`). Read page files through CDP (`Page.getResourceContent`), not `fetch` in the worker. Keep `site/privacy.html` true when permissions or data handling change.
- TypeScript strict. Never round coordinates or sizes.
- Unsupported features: emit a `Warning` (code, message, CSS selector, severity), never throw for one node.
- IR coordinates are absolute page CSS px. Fills are bottom to top. Children are in paint order.
- Import `@iris/ir/types` / `@iris/ir/naming` from extension and plugin code (keeps Ajv out of bundles). UIs validate with `@iris/ir/standalone`, an Ajv standalone validator generated by `packages/ir/gen-validator.mjs` (no eval: MV3 CSP).
- Figma typings: `packages/plugin/tsconfig.json` uses the global typings for `main.ts` only; everything else references `@figma/plugin-typings/plugin-api` (types without globals, which clash with the DOM lib).
- Builder tests run against `tests/figma-mock.ts`, which enforces font loading, range validity and the 0.01 minimum size. Keep it in step with real API behaviour.
- Plugin sandbox bundle targets ES2017 and must not use DOM or network globals.
- Verified CDP facts: snapshot bounds are document coordinates; text-box `start/length` index the raw DOM text; `paintOrders` is per stacking layer (tie-break by DOM order); pseudo-elements have separate text layout objects.
