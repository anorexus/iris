/** Plugin main thread (Figma sandbox, no DOM). */
import type { Capture } from '@iris/ir/types';
import { buildCapture } from './builder';
import { fontReport, type FontEntry } from './fonts';
import type { MainToUi, UiToMain } from './messages';

figma.showUI(__html__, { width: 400, height: 600, themeColors: true, title: 'Iris – HTML import for Figma' });

const post = (m: MainToUi) => figma.ui.postMessage(m);
let capture: Capture | null = null;
let report: FontEntry[] = [];
let busy = false;
let imported: FrameNode | null = null;

/** Place the import to the right of everything already on the page. */
function freeOrigin(): { x: number; y: number } {
  const kids = figma.currentPage.children;
  if (kids.length === 0) return { x: 0, y: 0 };
  let right = -Infinity;
  let top = Infinity;
  for (const n of kids) {
    right = Math.max(right, n.x + n.width);
    top = Math.min(top, n.y);
  }
  return { x: right + 200, y: top };
}

/** PNG of the import at the screenshot's scale, for the UI to compare. */
async function sendRender(root: FrameNode) {
  if (!capture) return;
  const { width, height, scale } = capture.screenshot;
  if (!(width > 0 && height > 0)) return;
  const clipped = root.clipsContent;
  try {
    root.clipsContent = true; // export exactly the root box
    const png = await root.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: Math.min(scale, 4096 / Math.max(width, height)) } });
    post({ type: 'render', png });
  } catch (e) {
    post({ type: 'render-failed', message: (e as Error)?.message || String(e) });
  } finally {
    root.clipsContent = clipped;
  }
}

figma.ui.onmessage = async (msg: UiToMain) => {
  try {
    if (msg.type === 'close') {
      figma.closePlugin();
    } else if (msg.type === 'paste') {
      if (!imported || imported.removed) {
        figma.notify('Iris: the imported frame is gone.', { error: true });
        return;
      }
      const image = figma.createImage(msg.png);
      const { width, height } = await image.getSizeAsync();
      const rect = figma.createRectangle();
      rect.name = 'Iris: match heatmap';
      rect.resize(imported.width, (imported.width * height) / width);
      rect.fills = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' }];
      rect.x = imported.x + imported.width + 40;
      rect.y = imported.y;
      figma.currentPage.selection = [rect];
      figma.viewport.scrollAndZoomIntoView([imported, rect]);
    } else if (msg.type === 'analyze') {
      capture = msg.capture as unknown as Capture;
      const available = await figma.listAvailableFontsAsync();
      report = fontReport(capture, available.map((f) => f.fontName));
      post({ type: 'font-report', entries: report });
    } else if (msg.type === 'import') {
      if (!capture || busy) return;
      busy = true;
      const fonts = new Map(report.map((e) => [e.key, e.font]));
      const result = await buildCapture(figma, capture, {
        fonts,
        origin: freeOrigin(),
        autoCorrect: true,
        autoLayout: msg.autoLayout,
        onProgress: (done, total) => post({ type: 'progress', done, total }),
      });
      imported = result.root;
      figma.currentPage.selection = [result.root];
      figma.viewport.scrollAndZoomIntoView([result.root]);
      post({ type: 'done', created: result.created, failed: result.failed, autoLayouts: result.autoLayouts, durationMs: result.durationMs, warnings: result.warnings });
      figma.notify(`Iris: imported ${result.created} layers${result.failed ? `, ${result.failed} failed` : ''}`);
      await sendRender(result.root);
      busy = false;
    }
  } catch (e) {
    busy = false;
    post({ type: 'error', message: (e as Error)?.message || String(e) });
  }
};
