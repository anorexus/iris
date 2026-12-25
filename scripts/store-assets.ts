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
const ratio: Record<string, number> = {}; // height / width
for (const n of ['demo', 'picker', 'popup', 'viewer', 'plugin']) {
  img[n] = await uri(`img/${n}.png`, 'image/png');
  const png = await readFile(path.join(SITE, `img/${n}.png`));
  ratio[n] = png.readUInt32BE(20) / png.readUInt32BE(16);
}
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
/** A whole tall screenshot, as large as fits in `width` x `height`, centred on a page `h` high. */
const tall = (h: number, name: string, right: number, width: number, height: number) => {
  const w = Math.min(width, height / ratio[name]);
  return `<div class="shot" style="right:${right}px;top:${(h - w * ratio[name]) / 2}px;width:${w}px;height:${w * ratio[name]}px"><img src="${img[name]}" width="${w}"></div>`;
};
/** Headline beside a tall screenshot. */
const side = (h: string, p: string, name: string, page = 800) => `<div class="abs" style="left:80px;top:0;height:${page}px;width:540px;display:flex;flex-direction:column;justify-content:center">${brand(32)}<h1 style="font-size:56px;margin-top:32px">${h}</h1><p style="margin-top:20px">${p}</p></div>${tall(page, name, 96, 480, page - 80)}`;
const plain = (name: string, width = 1040) => `<img src="${img[name]}" width="${width}">`;

/** Logo and headline on the left, a tall screenshot on the right. */
const banner = (h: number, left: number, title: number, name: string, right: number, width: number, height: number) => `<div class="abs" style="left:${left}px;top:0;height:${h}px;width:${title * 10}px;display:flex;flex-direction:column;justify-content:center">${brand(title * 0.625)}<h1 style="font-size:${title}px;margin-top:.4375em">Turn any web page into editable layers</h1></div>${tall(h, name, right, width, height)}`;

const pages: [name: string, w: number, h: number, html: string, scale?: number][] = [
  ['chrome-1-layers', 1280, 800, wide('Turn any web page into editable layers', 'Text stays text. Vectors stay vectors.', outlined(1040, 500))],
  ['chrome-2-popup', 1280, 800, side('Capture in one click', 'Take the full page or a single element. No account needed.', 'popup')],
  ['chrome-3-picker', 1280, 800, wide('Pick just the part you need', 'Click an element, then click Capture.', plain('picker', 870), 870)],
  ['chrome-4-result', 1280, 800, wide('Check it, then copy it', 'Your capture stays on your computer until you share it.', plain('viewer'))],
  ['chrome-5-plugin', 1280, 800, side('Paste it into the Iris plugin', 'The free plugin rebuilds the page as layers in your design file.', 'plugin')],
  ['chrome-promo-440x280', 440, 280, `<div style="height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">${brand(44)}<h1 style="font-size:28px;margin-top:20px">Web pages to<br>editable layers</h1></div>`],
  ['chrome-marquee-1400x560', 1400, 560, banner(560, 120, 64, 'popup', 140, 366, 494)],
  ['figma-thumbnail-1920x1080', 1920, 1080, banner(1080, 140, 92, 'plugin', 140, 620, 930)],
  // Figma Community's carousel: 1920x1080, drawn at 1280x720.
  ['figma-1-layers', 1280, 720, wide('Turn any web page into editable layers', 'Text stays text. Vectors stay vectors.', outlined(1040, 500)), 1.5],
  ['figma-2-plugin', 1280, 720, side('Paste a capture,<br>get layers', 'Iris rebuilds the page in your design file. No capture yet? Try the sample.', 'plugin', 720), 1.5],
  ['figma-3-extension', 1280, 720, side('Capture with the free extension', 'Take the full page or a single element from Chrome. No account needed.', 'popup', 720), 1.5],
  ['figma-4-picker', 1280, 720, wide('Pick just the part you need', 'Click an element, then click Capture.', plain('picker', 746), 746), 1.5],
];

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
try {
  for (const [name, width, height, html, deviceScaleFactor = 1] of pages) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor });
    await page.setContent(`<!doctype html><style>${css}</style>${html}`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(OUT, `${name}.png`) });
    await page.close();
  }
  // Chrome asks for 96px artwork inside a 128px store icon. The PNG is opaque; logo.svg is see-through.
  const icon = `data:image/png;base64,${(await readFile(path.join(OUT, 'figma-icon-128.png'))).toString('base64')}`;
  const page = await browser.newPage({ viewport: { width: 128, height: 128 } });
  await page.setContent(`<body style="margin:16px"><img src="${icon}" width="96" height="96" style="display:block">`);
  await page.screenshot({ path: path.join(process.cwd(), 'assets/icon-128.png'), omitBackground: true });
} finally {
  await browser.close();
}
console.log(`${pages.length} images in store/`);
