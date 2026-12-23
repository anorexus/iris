import type { Capture, Warning } from '@iris/ir/types';
import type { FontEntry } from './fonts';

/** Capture as sent to the main thread: the screenshot stays in the UI. */
export type CaptureForMain = Omit<Capture, 'screenshot'> & { screenshot: Omit<Capture['screenshot'], 'pngBase64'> & { pngBase64: '' } };

export type UiToMain =
  | { type: 'analyze'; capture: CaptureForMain }
  | { type: 'import'; autoLayout: boolean }
  | { type: 'paste'; png: Uint8Array }
  | { type: 'close' };

export type MainToUi =
  | { type: 'render'; png: Uint8Array }
  | { type: 'render-failed'; message: string }
  | { type: 'font-report'; entries: FontEntry[] }
  | { type: 'progress'; done: number; total: number }
  | { type: 'done'; created: number; failed: number; autoLayouts: number; durationMs: number; warnings: Warning[] }
  | { type: 'error'; message: string };
