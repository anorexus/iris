# Iris (alpha)

Turns a web page into editable Figma layers. A Chrome extension captures the page; a Figma plugin imports it.

This is an alpha. Both parts are installed manually.

## You need

- Google Chrome 120 or newer
- Figma **desktop app** (the browser version cannot load development plugins)
- [Node.js](https://nodejs.org) LTS, to build from source

## 0. Build

In the project folder:

```powershell
npm install
```

```powershell
npm run build
```

This creates `packages/extension/dist` and `packages/plugin/dist`.

## 1. Install the Chrome extension

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked**.
4. Select the folder `packages/extension/dist`.
5. Click the puzzle icon in the toolbar and pin **Iris**.

Keep the folder where it is. Chrome loads the extension from there.

## 2. Install the Figma plugin

1. Open the Figma desktop app and open any design file.
2. Go to **Plugins → Development → Import plugin from manifest…**
3. Select `packages/plugin/manifest.json`.

Run it from **Plugins → Development → Iris – HTML import for Figma**.

## 3. Use it

### Capture (Chrome)

1. Open the page you want.
2. Click the Iris icon and choose one:
   - **Capture full page**
   - **Capture selection**: click an element, then **Capture**. `↑` parent, `↓` child, `Enter` capture, `Esc` cancel.
   - **Last capture**: reopen the previous result.
3. A result tab opens. Click **Copy to clipboard** or **Download json**.

Chrome shows a "started debugging this browser" bar during capture. This is expected. Do not close it.

### Import (Figma)

1. Run the Iris plugin.
2. Add the capture, either way:
   - Press `Ctrl+V` (`Cmd+V` on Mac) to paste a copied capture.
   - Drop the json file on the card, or click the card to select it.
3. Check the fonts list. **Substituted** or **Missing** fonts change how text looks. Install the font and import again for a closer match.
4. Click **Proceed**.
5. Review the match score and warnings. **Paste to file** adds the difference heatmap (red = different) next to the import.

## Update to a new version

1. Get the new code, then run `npm install` and `npm run build`.
2. In `chrome://extensions`, click the reload icon on Iris. Refresh open pages.
3. In Figma, close and run the plugin again.

## Limits and problems

| Problem | What to do |
| --- | --- |
| "Chrome does not allow capturing this page" | `chrome://` pages and the Chrome Web Store cannot be captured. |
| Local `file://` page fails | In `chrome://extensions` → Iris → **Details**, turn on **Allow access to file URLs**. |
| "This is not a valid Iris capture" | Extension and plugin versions differ. Rebuild, reload, capture again. |
| Text looks different | Check the fonts list. |
| Something is missing or approximated | Check the warnings list. Some CSS is not supported. |

## Report a bug

Send:

- page URL
- the capture JSON
- a screenshot of the Figma result
- the warnings list

A capture contains the page's text, images and a screenshot. Do not share captures of private or signed-in pages.
