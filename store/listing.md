# Store listings

Copy each field into the store form. Images are in this folder.

## Chrome Web Store

**Name** (from the manifest): Iris – HTML capture for Figma

**Summary** (from the manifest): Capture a page or element as an Iris capture file for the Iris plugin for Figma.

**Category:** Developer Tools. **Language:** English.

**Description**

```
Turn a web page into layers you can edit in your design file.

Iris captures the page you are looking at, or just one element. Copy the capture, then paste it into the free Iris plugin for Figma, which rebuilds it as text, vectors, images and frames.

HOW IT WORKS
1. Open a page and click the Iris icon.
2. Choose Capture full page or Capture selection.
3. Copy the capture, or download it as a JSON file.
4. Paste it into the Iris plugin.

WHAT IT CAPTURES
• Text with its font, size, line breaks and links
• Images and inline SVG
• Borders, corners, shadows and gradients
• Rotation, scale and opacity

Some things are approximate, such as fonts you do not have installed, video, canvas and iframes. Skew, flips and some CSS masks are not supported yet. Iris lists what it could not copy exactly.

PRIVACY
There is no Iris server, no account and no tracking. Iris reads a tab only when you click its icon there and start a capture. The capture stays on your computer until you copy or download it.

GOOD TO KNOW
• Chrome shows a "started debugging this browser" bar during a capture. This is expected. Leave it open until the capture ends.
• A capture contains the page's text, images and a screenshot. Do not share captures of private pages.
• You need the Iris plugin to import a capture.

Iris is independent. It is not affiliated with, endorsed by or sponsored by Figma, Inc. or Google LLC. Figma is a trademark of Figma, Inc.
```

**Images:** `chrome-1` to `chrome-5` (screenshots, in order), `chrome-promo-440x280`, `chrome-marquee-1400x560`

**Homepage:** https://anorexus.github.io/iris/
**Support:** https://github.com/anorexus/iris/issues
**Privacy policy:** https://anorexus.github.io/iris/privacy.html

### Privacy tab

**Single purpose**

```
Capture the web page or element the user chooses as a file that the Iris plugin can import into a design file.
```

**debugger**

```
Iris rebuilds a page as editable layers, so it needs the page's exact rendered layout: text line positions, computed styles, paint order, the fonts actually used, and images already loaded. Only the DevTools protocol gives this (DOMSnapshot, CSS, Page and related domains). Content scripts cannot read rendered text boxes, paint order or images from other origins reliably. Iris attaches only after the user clicks Capture, only to that tab, and detaches as soon as the capture ends. The data is not sent anywhere.
```

**activeTab**

```
Gives Iris access to the current tab only after the user clicks the Iris icon. Iris asks for no host permissions.
```

**scripting**

```
Shows the Iris menu in the page when the user clicks the Iris icon, and the element picker when the user chooses Capture selection. In tabs where the user clicked the Iris icon, it also shows a small viewport size control while the window is being resized. The menu has the same control. For phone sizes Iris asks first, then moves the tab to a small window, where the control stays visible because there is no toolbar. It also briefly blanks frames that other extensions added to the page, because Chrome does not let the debugger attach while they are open. Iris reloads those frames after the capture where it can.
```

**Remote code:** No. All code is in the package.

**Data usage:** the capture is handled only on the user's computer, but declare it anyway so the form matches the privacy policy. Tick:
- Website content (text, images, links, screenshot)
- Web history (the address and title of the captured page are saved in the capture)
- Personally identifiable information, only if the form's definition covers text that happens to be on a captured page

Then tick all three certifications. They are true: no sale, no unrelated use, no credit use.

**Notes for the reviewer**

```
No login needed. Open any normal web page, click the Iris icon and choose Capture full page. A result tab opens with the capture. The debugging bar disappears when the capture ends.
```

## Figma Community

**Name:** Iris – HTML import for Figma

**Tagline:** Turn any web page into editable layers

**Category:** Design tools

**Description**

```
Iris rebuilds a web page as layers you can edit: real text, vectors, images and frames.

Click "Try sample" to see it work right away.

HOW IT WORKS
1. Capture a page or element with the free Iris extension for Chrome, or use a capture file someone sent you.
2. Paste the capture here, or import the JSON file.
3. Check the fonts and click Proceed.

WHAT YOU GET
• Text with its font, size, line breaks and links
• Inline SVG as editable vectors
• Images, borders, shadows and gradients
• Optional auto layout for rows, columns, wraps and grids
• A match score, a map of the differences and a list of anything that could not be copied exactly

ABOUT THE EXTENSION
The extension only reads web pages and saves a capture. It does not connect to or change Figma. All layers are created by this plugin.

PRIVACY
The plugin has no network access. There is no account and no tracking.
https://anorexus.github.io/iris/privacy.html

CREDITS
Some icons are adapted from the Solar icon set by 480 Design (CC BY 4.0). Manrope font: SIL Open Font License 1.1.

Iris is independent and not affiliated with Figma, Inc.
```

**Images:** `figma-icon-128` (icon), `figma-thumbnail-1920x1080` (thumbnail), `figma-1` to `figma-4` (carousel, in order)

**Support contact:** https://github.com/anorexus/iris/issues, or an email address

**Network access:** none (set in `packages/plugin/manifest.json`)
