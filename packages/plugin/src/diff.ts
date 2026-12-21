/** Compare two RGBA pixel buffers of the same size. Pure, no DOM. */

/** Channel difference (0..255) above which a pixel counts as different; absorbs antialiasing. */
const TOLERANCE = 32;

/** A rectangle in buffer pixels. */
export type Rect = { x: number; y: number; width: number; height: number };

/**
 * Writes a picture into `out` (differences in red over a faded reference) and returns the match, 0..100.
 * Pixels inside `ignore` are shown faded and left out of the score.
 */
export function diffPixels(reference: Uint8ClampedArray, render: Uint8ClampedArray, out: Uint8ClampedArray, width = 0, ignore: Rect[] = []): number {
  const skip = new Uint8Array(reference.length / 4);
  const height = width ? skip.length / width : 0;
  for (const r of ignore) {
    const x0 = Math.max(0, Math.floor(r.x));
    const x1 = Math.min(width, Math.ceil(r.x + r.width));
    for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(height, Math.ceil(r.y + r.height)); y++) {
      if (x1 > x0) skip.fill(1, y * width + x0, y * width + x1);
    }
  }
  let different = 0;
  let total = 0;
  for (let i = 0; i < reference.length; i += 4) {
    const d = Math.max(Math.abs(reference[i] - render[i]), Math.abs(reference[i + 1] - render[i + 1]), Math.abs(reference[i + 2] - render[i + 2]));
    const ignored = skip[i / 4] === 1;
    const bad = !ignored && d > TOLERANCE;
    if (!ignored) total++;
    if (bad) different++;
    const faded = 192 + (reference[i] + reference[i + 1] + reference[i + 2]) / 12;
    out[i] = bad ? 230 : faded;
    out[i + 1] = bad ? 0 : faded;
    out[i + 2] = bad ? 40 : faded;
    out[i + 3] = 255;
  }
  return total ? 100 * (1 - different / total) : 100;
}
