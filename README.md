# Iris

Turn any web page into editable Figma layers. Capture it in Chrome, import it in Figma. Free alpha, no account.

**[Download](https://github.com/anorexus/iris/releases/latest/download/iris-alpha.zip)** · [Website and install guide](https://anorexus.github.io/iris/) · [Release notes](https://github.com/anorexus/iris/releases)

<table>
  <tr>
    <th>Chrome extension</th>
    <th>Figma plugin</th>
  </tr>
  <tr>
    <td valign="top"><img src="site/img/popup.png" width="300" alt="Iris Chrome extension popup"></td>
    <td valign="top"><img src="site/img/plugin.png" width="300" alt="Iris plugin for Figma"></td>
  </tr>
</table>

## Install

You need Chrome 120+ and the Figma desktop app.

1. Download and unzip `iris-alpha.zip`. Keep the `iris` folder somewhere permanent.
2. Chrome: open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, select `iris/extension`.
3. Figma: **Plugins → Development → Import plugin from manifest…**, select `iris/plugin/manifest.json`.

## Use

1. Click the Iris icon in Chrome. Capture the full page or a selection.
2. Click **Copy to clipboard** (or **Download json**).
3. In Figma, run the Iris plugin, paste the capture, click **Proceed**.

## Limits

- **Works:** text, links, images, SVG, borders, shadows, gradients, rotation, opacity.
- **Approximate:** missing fonts, some image crops, oval corners, form field text, 3D transforms. Video, canvas, iframes, checkboxes and sliders come in as still pictures.
- **Optional:** auto layout for rows, columns, wrapped rows and grids, with hug and fill. Turn it on before you click **Proceed**.
- **Not yet:** skew, flips, masks other than SVG icons, clip-path shapes other than `inset()`, drop-shadow filters, repeating gradients.

## Privacy

There is no Iris server. A capture contains the page's text, images and a screenshot, so don't share captures of private pages. Iris can only read the tab where you click its icon. See the [privacy policy](https://anorexus.github.io/iris/privacy.html).

## Development

```sh
npm install
npx playwright install chromium   # only for the extension e2e test
npm run build
npm test
npm run typecheck
```

- `packages/ir`: capture format, schema and validator
- `packages/extension`: Chrome extension
- `packages/plugin`: Figma plugin
- `site`: landing page

## License

All rights reserved. You may install and run the distributed builds. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Not affiliated with Figma or Google.
