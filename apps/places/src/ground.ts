import { encodeIndexedAlphaPng, type Rgba } from "./png.ts";

// The tilted map needs local colour. Spend most of
// the palette on lightness. Quantise red minus green and green minus blue
// separately, to keep a meadow green and a harvested field straw-coloured
// even in shade. The last entry is for areas without coverage.
const colours = new Uint8ClampedArray(241 * 4);
for (let i = 0; i < 240; i++) {
  const red = (Math.floor(i / 48) - 2) * 16;
  const blue = ((Math.floor(i / 12) % 4) - 1) * 18;
  const light = (((i % 12) + 0.5) * 256) / 12;
  const g = light + (blue - red) / 4;
  colours.set([g + red, g, g - blue, 255], i * 4);
}

/** Halve both dimensions, averaging only published pixels along a border. */
export function groundColours({ width, data }: Rgba): Promise<Buffer> {
  const size = width / 2;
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
      pixels[y * size + x] = red * 48 + blue * 12 + light;
    }
  return encodeIndexedAlphaPng(size, size, new Uint8Array(colours.buffer), pixels);
}
