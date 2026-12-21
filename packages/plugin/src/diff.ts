/** Compare two RGBA pixel buffers of the same size. Pure, no DOM. */

/** Channel difference (0..255) above which a pixel counts as different; absorbs antialiasing. */
const TOLERANCE = 32;

/** Writes a picture into `out` (differences in red over a faded reference) and returns the match, 0..100. */
export function diffPixels(reference: Uint8ClampedArray, render: Uint8ClampedArray, out: Uint8ClampedArray): number {
  let different = 0;
  for (let i = 0; i < reference.length; i += 4) {
    const d = Math.max(Math.abs(reference[i] - render[i]), Math.abs(reference[i + 1] - render[i + 1]), Math.abs(reference[i + 2] - render[i + 2]));
    const bad = d > TOLERANCE;
    if (bad) different++;
    const faded = 192 + (reference[i] + reference[i + 1] + reference[i + 2]) / 12;
    out[i] = bad ? 230 : faded;
    out[i + 1] = bad ? 0 : faded;
    out[i + 2] = bad ? 40 : faded;
    out[i + 3] = 255;
  }
  const total = reference.length / 4;
  return total ? 100 * (1 - different / total) : 100;
}
