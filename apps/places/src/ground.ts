import { encodeIndexedAlphaPng, type Rgba } from "./png.ts";

/** Halve both dimensions, averaging only published pixels along a border. */
export function groundColours({ width, data }: Rgba, coarse = false): Promise<Buffer> {
  const size = width / 2;
  // Group by lightness and the differences red−green and green−blue.
  // Use each group's mean colour instead of fixed swatches to preserve
  // subtle changes in soil, grass and roofs. Entry 240 stays transparent.
  const sums = new Uint32Array(240 * 4);
  const pixels = new Uint8Array(size * size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let r = 0,
        g = 0,
        b = 0,
        count = 0;
      for (let j = 0; j < 2; j++) {
        const row = ((2 * y + j) * width + 2 * x) * 4;
        for (let i = row; i < row + 8; i += 4) {
          if ((data[i + 3] ?? 0) < 128) continue;
          r += data[i] ?? 0;
          g += data[i + 1] ?? 0;
          b += data[i + 2] ?? 0;
          count++;
        }
      }
      if (!count) {
        pixels[y * size + x] = 240;
        continue;
      }
      const red = Math.max(0, Math.min(4, Math.round((r - g) / (16 * count)) + 2));
      const blue = Math.max(0, Math.min(3, Math.round((g - b) / (18 * count)) + 1));
      const light = Math.floor(((r + 2 * g + b) * 12) / (4 * 256 * count));
      const index = red * 48 + blue * 12 + light;
      pixels[y * size + x] = index;
      const k = index * 4;
      sums[k] = (sums[k] ?? 0) + r;
      sums[k + 1] = (sums[k + 1] ?? 0) + g;
      sums[k + 2] = (sums[k + 2] ?? 0) + b;
      sums[k + 3] = (sums[k + 3] ?? 0) + count;
    }
  const palette = new Uint8Array(241 * 4);
  for (let k = 0; k < sums.length; k += 4) {
    const n = sums[k + 3];
    if (!n) continue;
    for (let i = k; i < k + 3; i++) palette[i] = Math.round((sums[i] ?? 0) / n);
    // A 10 m satellite pixel tells us the colour of the field but cannot
    // pick out one tree or roof. Only the opaque photos feed those shaders.
    palette[k + 3] = coarse ? 216 : 255;
  }
  return encodeIndexedAlphaPng(size, size, palette, pixels);
}
