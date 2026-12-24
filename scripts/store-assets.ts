/**
 * Render the store listing images into store/ from the landing page's screenshots.
 * Usage: node scripts/run.mjs scripts/store-assets.ts (run scripts/site-assets.ts first if the UI changed)
 */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const SITE = path.join(process.cwd(), 'site');
const OUT = path.join(process.cwd(), 'store');
const uri = async (file: string, type: string) => `data:${type};base64,${(await readFile(path.join(SITE, file))).toString('base64')}`;
const img: Record<string, string> = { logo: await uri('img/logo.svg', 'image/svg+xml') };
for (const n of ['demo', 'picker', 'popup', 'viewer', 'plugin']) img[n] = await uri(`img/${n}.png`, 'image/png');
const fonts = (await Promise.all([500, 600].map(async (w) => `@font-face{font-family:Manrope;font-weight:${w};src:url(${await uri(`fonts/manrope-${w}.woff2`, 'font/woff2')})}`))).join('');

type Layer = [depth: number, type: string, name: string, x: number, y: number, w: number, h: number];
const layers = JSON.parse((await readFile(path.join(SITE, 'layers.js'), 'utf8')).match(/const LAYERS = (.*);/)![1]!) as Layer[];
/** The sample page (960x638) with the text and vector layers of its real capture outlined on the right part. */
const outlined = (width: number, from: number) => `<div class="page" style="width:960px;zoom:${width / 960}"><img src="${img.demo}" width="960">${layers
  .filter(([, type, , x, , w]) => type !== 'frame' && x >= from && w > 0)
  .map(([, type, , x, y, w, h]) => `<i class="${type}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px"></i>`)
  .join('')}</div>`;

const css = `${fonts}*{box-sizing:border-box;margin:0}body{overflow:hidden;background:#0e0e10;color:#fff;font:500 28px/1.4 Manrope}
img{display:block}h1{font-weight:600;line-height:1.12;letter-spacing:-.02em}p{color:#a9a9ad}.brand{display:flex;align-items:center;gap:.4em;font-weight:600;color:#fff}
.abs{position:absolute}.page{position:relative}.page i{position:absolute;outline:1.5px solid #0d99ff;outline-offset:1px}.page i.svg{outline-color:#9747ff}
.shot{position:absolute;overflow:hidden;border-radius:20px;box-shadow:0 0 0 1px #ffffff24,0 24px 64px #000}`;
const brand = (size: number) => `<div class="brand" style="font-size:${size}px"><img src="${img.logo}" style="width:1.5em;height:1.5em">Iris</div>`;

/** Headline above a wide screenshot that runs off the bottom edge. */
const wide = (h: string, p: string, body: string, width = 1040) => `<div class="abs" style="left:64px;top:52px"><h1 style="font-size:52px">${h}</h1><p style="margin-top:12px">${p}</p></div><div class="shot" style="left:${(1280 - width) / 2}px;top:200px;width:${width}px">${body}</div>`;
/** Headline beside a tall screenshot. */
const side = (h: string, p: string, name: string, width: number, height: number) => `<div class="abs" style="left:80px;top:0;height:800px;width:540px;display:flex;flex-direction:column;justify-content:center">${brand(32)}<h1 style="font-size:56px;margin-top:32px">${h}</h1><p style="margin-top:20px">${p}</p></div><div class="shot" style="right:96px;top:${(800 - height) / 2}px;width:${width}px;height:${height}px"><img src="${img[name]}" width="${width}"></div>`;
const plain = (name: string, width = 1040) => `<img src="${img[name]}" width="${width}">`;

const tile = (w: number, h: number, title: number, pageLeft: number, pageTop: number, pageWidth: number, copy: number) => `<div class="abs" style="left:${w * 0.06}px;top:0;height:${h}px;width:${copy}px;display:flex;flex-direction:column;justify-content:center">${brand(title * 0.62)}<h1 style="font-size:${title}px;margin-top:.5em">Turn any web page into editable layers</h1></div><div class="shot" style="left:${pageLeft}px;top:${pageTop}px;width:${pageWidth}px">${outlined(pageWidth, 0)}</div>`;

const pages: [name: string, w: number, h: number, html: string][] = [
  ['chrome-1-layers', 1280, 800, wide('Turn any web page into editable layers', 'Text stays text. Vectors stay vectors.', outlined(1040, 500))],
  ['chrome-2-popup', 1280, 800, side('Capture in one click', 'Take the full page or a single element. No account needed.', 'popup', 480, 630)],
  ['chrome-3-picker', 1280, 800, wide('Pick just the part you need', 'Click an element, then click Capture.', plain('picker', 870), 870)],
  ['chrome-4-result', 1280, 800, wide('Check it, then copy it', 'Your capture stays on your computer until you share it.', plain('viewer'))],
  ['chrome-5-plugin', 1280, 800, side('Paste it into the Iris plugin', 'The free plugin rebuilds the page as layers in your design file.', 'plugin', 480, 720)],
  ['chrome-promo-440x280', 440, 280, `<div style="height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">${brand(44)}<h1 style="font-size:28px;margin-top:20px">Web pages to<br>editable layers</h1></div>`],
  ['chrome-marquee-1400x560', 1400, 560, `<div class="abs" style="left:120px;top:0;height:560px;width:640px;display:flex;flex-direction:column;justify-content:center">${brand(40)}<h1 style="font-size:64px;margin-top:28px">Turn any web page into editable layers</h1></div><div class="shot" style="right:140px;top:40px;width:366px;height:480px"><img src="${img.popup}" width="366"></div>`],
  ['figma-thumbnail-1920x1080', 1920, 1080, tile(1920, 1080, 92, 960, 180, 1200, 800)],
];

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const [name, width, height, html] of pages) {
    await page.setViewportSize({ width, height });
    await page.setContent(`<!doctype html><style>${css}</style>${html}`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  }
  // Chrome asks for 96px artwork inside a 128px store icon. The PNG is opaque; logo.svg is see-through.
  const icon = `data:image/png;base64,${(await readFile(path.join(OUT, 'figma-icon-128.png'))).toString('base64')}`;
  await page.setViewportSize({ width: 128, height: 128 });
  await page.setContent(`<body style="margin:16px"><img src="${icon}" width="96" height="96" style="display:block">`);
  await page.screenshot({ path: path.join(process.cwd(), 'assets/icon-128.png'), omitBackground: true });
} finally {
  await browser.close();
}
console.log(`${pages.length} images in store/`);
