import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeWebpLossless, WebpError, webpSize } from "../src/terrain/webp-lossless.ts";

const dir = join(import.meta.dirname, "fixtures", "webp");
const read = (name: string) => new Uint8Array(readFileSync(join(dir, name)));

type Argb = [a: number, r: number, g: number, b: number];
const terrarium = (h4: number): Argb => {
  const v = (h4 + 32768 * 4) * 64;
  return [255, (v >> 16) & 255, (v >> 8) & 255, v & 255];
};

/** The pixels of apps/places/scripts/make-webp-fixtures.py, which wrote the fixtures. */
const PATTERNS: Record<string, [number, number, (x: number, y: number) => Argb]> = {
  one: [1, 1, () => [255, 12, 34, 56]],
  palette2: [
    37,
    13,
    (x, y) => ((x * 7 + y * 3) % 5 < 2 ? [255, 16, 32, 48] : [255, 160, 176, 192]),
  ],
  palette4: [23, 9, (x, y) => [255, 40 * ((x + 2 * y) % 4), 255 - 30 * ((x + 2 * y) % 4), 7]],
  palette11: [31, 17, (x, y) => [255, ((x * x + y) % 11) * 23, 100, ((x * x + y) % 11) * 5]],
  palette200: [
    40,
    30,
    (x, y) => {
      const i = (x * 13 + y * 7) % 200;
      return [255, i, i >> 1, 255 - i];
    },
  ],
  gradient: [64, 48, (x, y) => [255, (x * 4) & 255, (y * 5 + x) & 255, (x * y) & 255]],
  alpha: [
    33,
    21,
    (x, y) => [(x * 37 + y * 91) & 255, (x * 11) & 255, (y * 17) & 255, (x * y * 3) & 255],
  ],
  terrain: [96, 80, (x, y) => terrarium(2000 + ((x * x * 3 + y * y * 5 + x * y) % 997))],
};

describe("decodeWebpLossless", () => {
  const files = readdirSync(dir).filter((f) => f.endsWith(".webp"));

  it("has a fixture per pattern and encoder setting", () => {
    expect(files.length).toBe(Object.keys(PATTERNS).length * 3);
  });

  for (const file of files) {
    it(`decodes ${file} pixel for pixel`, () => {
      const [w, h, f] = PATTERNS[file.replace(/-m\d\.webp$/, "")] ?? [0, 0, () => [0, 0, 0, 0]];
      const img = decodeWebpLossless(read(file));
      expect([img.width, img.height]).toEqual([w, h]);
      const want = new Uint32Array(w * h);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const [a, r, g, b] = f(x, y);
          want[y * w + x] = ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
        }
      expect(img.argb).toEqual(want);
    });
  }

  it("decodes only the top rows when asked, the same as the whole image's", () => {
    for (const file of ["terrain-m4.webp", "palette2-m6.webp", "gradient-m0.webp"]) {
      const whole = decodeWebpLossless(read(file));
      expect(webpSize(read(file))).toEqual({ width: whole.width, height: whole.height });
      for (const rows of [1, 2, 7, whole.height - 1]) {
        const top = decodeWebpLossless(read(file), rows);
        expect([top.width, top.height, top.rows]).toEqual([whole.width, whole.height, rows]);
        expect(top.argb).toEqual(whole.argb.subarray(0, whole.width * rows));
      }
    }
  });

  it("refuses what isn't lossless WebP", () => {
    expect(() => decodeWebpLossless(new Uint8Array(30))).toThrow(WebpError);
    const lossy = read("gradient-m4.webp").slice();
    lossy.set([0x56, 0x50, 0x38, 0x20], 12); // "VP8 "
    expect(() => decodeWebpLossless(lossy)).toThrow(/lossy/);
  });

  it("fails on truncated data instead of returning made-up pixels", () => {
    const file = read("terrain-m4.webp");
    const cut = file.slice(0, file.length >> 1);
    new DataView(cut.buffer).setUint32(16, cut.length - 20, true); // chunk size to match
    expect(() => decodeWebpLossless(cut)).toThrow(WebpError);
  });
});
