import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  clearCollar,
  crop,
  decodePng,
  encodePng,
  enlarge,
  PngError,
  type Rgba,
  stack,
} from "../src/png.ts";

const dir = join(import.meta.dirname, "fixtures", "png");
const read = (name: string) => new Uint8Array(readFileSync(join(dir, `${name}.png`)));

type Pixel = [r: number, g: number, b: number, a: number];
const W = 37;
const H = 13;
const rgb = (x: number, y: number): [number, number, number] => [
  (x * 7) & 255,
  (y * 19) & 255,
  (x * y) & 255,
];
const grey = (x: number, y: number) => (x * 5 + y * 3) & 255;
const palette =
  (colours: number) =>
  (x: number, y: number): Pixel => {
    const i = (x * 3 + y * 7) % colours;
    return [(i * 13) % 256, (i * 29) % 256, 255 - i, i % 3 === 0 ? 0 : i === 1 ? 128 : 255];
  };

/** The pixels of apps/places/scripts/make-png-fixtures.py, which wrote the fixtures. */
const PATTERNS: Record<string, (x: number, y: number) => Pixel> = {
  rgb: (x, y) => [...rgb(x, y), 255],
  rgba: (x, y) => [...rgb(x, y), (x * 31 + y * 5) & 255],
  grey: (x, y) => [grey(x, y), grey(x, y), grey(x, y), 255],
  "grey-alpha": (x, y) => [grey(x, y), grey(x, y), grey(x, y), (y * 20) & 255],
  grey16: (x, y) => {
    const v = Math.round(((x * 1700 + y * 31) * 255) / 65535);
    return [v, v, v, 255];
  },
  "rgb-key": (x, y) => ((x + y) % 3 === 0 ? [10, 20, 30, 0] : [...rgb(x, y), 255]),
  palette1: palette(2),
  palette2: palette(4),
  palette4: palette(16),
  palette8: palette(200),
  // hand-written: rows with each of the five filters in turn
  filters: (x, y) => [...rgb(x, y), (x * 31 + y * 5) & 255],
};

function pixels(img: Rgba): Pixel[] {
  return Array.from({ length: img.width * img.height }, (_, i) => [
    img.data[i * 4] ?? -1,
    img.data[i * 4 + 1] ?? -1,
    img.data[i * 4 + 2] ?? -1,
    img.data[i * 4 + 3] ?? -1,
  ]);
}

const expected = (f: (x: number, y: number) => Pixel) =>
  Array.from({ length: W * H }, (_, i) => f(i % W, Math.floor(i / W)));

describe("PNG decoding", () => {
  for (const [name, f] of Object.entries(PATTERNS)) {
    it(name, () => {
      const img = decodePng(read(name));
      expect([img.width, img.height]).toEqual([W, H]);
      expect(pixels(img)).toEqual(expected(f));
    });
  }

  it("refuses what isn't a PNG it can read", () => {
    expect(() => decodePng(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toThrow(PngError);
    const truncated = read("rgb").subarray(0, 60);
    expect(() => decodePng(truncated)).toThrow();
  });

  it("refuses an image of another size than asked for, before inflating it", () => {
    const square = encodePng({ width: 4, height: 4, data: new Uint8Array(64) });
    expect(decodePng(square, 4).width).toBe(4);
    expect(() => decodePng(read("rgb"), 256)).toThrow(PngError);
  });

  it("inflates no more than the image needs", () => {
    // a 1×1 RGB image whose data inflates to 1 MB
    const png = Buffer.from(
      encodePng({ width: 1, height: 1, data: Uint8Array.from([1, 2, 3, 255]) }),
    );
    const bomb = deflateSync(Buffer.alloc(1024 * 1024));
    const head = png.subarray(0, 33); // signature + IHDR
    const idat = Buffer.alloc(12 + bomb.length);
    idat.writeUInt32BE(bomb.length, 0);
    idat.write("IDAT", 4, "latin1");
    bomb.copy(idat, 8);
    expect(() => decodePng(Buffer.concat([head, idat]))).toThrow(/larger than|too large|exceed/i);
  });
});

describe("PNG encoding", () => {
  it("round-trips RGBA, and writes RGB when every pixel is opaque", () => {
    for (const name of ["rgba", "rgb", "palette8"]) {
      const img = decodePng(read(name));
      const again = encodePng(img);
      expect(again[25]).toBe(name === "rgb" ? 2 : 6); // colour type
      expect(pixels(decodePng(again))).toEqual(pixels(img));
    }
  });

  it("round-trips an image with transparent parts", () => {
    const width = 64;
    const height = 40;
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const x = i % width;
      const y = Math.floor(i / width);
      data.set([(x * 3 + y) & 255, (y * 5) & 255, (x * y) & 255, x < 20 ? 0 : 255], i * 4);
    }
    const img = { width, height, data };
    expect(decodePng(encodePng(img)).data).toEqual(data);
  });
});

describe("the white or black around a publisher's photos", () => {
  const image = (colour: (x: number, y: number) => number): Rgba => {
    const data = new Uint8Array(32 * 32 * 4).fill(255);
    for (let i = 0; i < 32 * 32; i++)
      data.fill(colour(i % 32, Math.floor(i / 32)), i * 4, i * 4 + 3);
    return { width: 32, height: 32, data };
  };
  const alpha = (img: Rgba, x: number, y: number) => img.data[(y * 32 + x) * 4 + 3];

  it("becomes transparent, with the pixels blended with it", () => {
    // the photo, two blended pixels, then nothing but white
    const img = image((x) => (x < 12 ? 90 : x === 12 ? 160 : x === 13 ? 235 : 255));
    expect(clearCollar(img, "white")).toBe(true);
    expect([11, 12, 13, 14, 31].map((x) => alpha(img, x, 20))).toEqual([255, 0, 0, 0, 0]);
  });

  it("goes as a line along the photos' edge too", () => {
    const img = image((x) => (x < 20 ? 90 : 5));
    for (let i = 0; i < 32 * 32; i++) if (i % 32 >= 24) img.data[i * 4 + 3] = 0;
    expect(clearCollar(img, "black")).toBe(true);
    // and 2 px of the photo, which are blended with it
    expect([17, 18, 20, 23, 24].map((x) => alpha(img, x, 7))).toEqual([255, 0, 0, 0, 0]);
  });

  it("stays in a photo: snow and roofs aren't one even white", () => {
    const snow = image((x, y) => ((x + y) % 5 === 0 ? 252 : 255));
    const roof = image((x, y) => (x > 8 && x < 15 && y > 8 && y < 15 ? 255 : 120));
    for (const img of [snow, roof]) {
      expect(clearCollar(img, "white")).toBe(false);
      expect(alpha(img, 10, 10)).toBe(255);
    }
  });
});

describe("stacking", () => {
  const one = (r: number, g: number, b: number, a: number): Rgba => ({
    width: 1,
    height: 1,
    data: Uint8Array.from([r, g, b, a]),
  });

  it("draws each layer over the ones below where it has pixels", () => {
    const below = { width: 2, height: 1, data: Uint8Array.from([1, 2, 3, 255, 4, 5, 6, 255]) };
    const above = { width: 2, height: 1, data: Uint8Array.from([0, 0, 0, 0, 9, 9, 9, 255]) };
    expect(Array.from(stack([below, above]).data)).toEqual([1, 2, 3, 255, 9, 9, 9, 255]);
  });

  it("blends half-transparent pixels", () => {
    expect(Array.from(stack([one(0, 0, 0, 255), one(200, 100, 50, 128)]).data)).toEqual([
      100, 50, 25, 255,
    ]);
    // over nothing: the pixel as it is
    expect(Array.from(stack([one(0, 0, 0, 0), one(200, 100, 50, 128)]).data)).toEqual([
      200, 100, 50, 128,
    ]);
    // where no layer has a pixel the tile stays transparent (the map shows)
    expect(Array.from(stack([one(1, 1, 1, 0), one(2, 2, 2, 0)]).data)).toEqual([0, 0, 0, 0]);
  });

  it("refuses layers of different sizes", () => {
    expect(() => stack([one(0, 0, 0, 0), decodePng(read("rgb"))])).toThrow(PngError);
  });
});

describe("parts of a tile", () => {
  const image = (side: number, pixel: (x: number, y: number) => Pixel): Rgba => ({
    width: side,
    height: side,
    data: Uint8Array.from(
      Array.from({ length: side * side }, (_, i) => pixel(i % side, Math.floor(i / side))).flat(),
    ),
  });

  it("cuts one out", () => {
    const whole = image(8, (x, y) => [x, y, 0, 255]);
    expect(crop(whole, 4, 2, 2)).toEqual(image(2, (x, y) => [x + 4, y + 2, 0, 255]));
  });

  it("draws it larger, without the colour of what is transparent", () => {
    // left half: a grey photo; right half: transparent, stored as white
    const half = image(4, (x) => (x < 2 ? [60, 60, 60, 255] : [255, 255, 255, 0]));
    const { width, data } = enlarge(half, 8);
    expect(width).toBe(8);
    const row = Array.from({ length: 8 }, (_, x) => Array.from(data.subarray(x * 4, x * 4 + 4)));
    expect(row.map((p) => p[3])).toEqual([255, 255, 255, 191, 64, 0, 0, 0]);
    expect(row.slice(0, 5).every((p) => p[0] === 60)).toBe(true);
    // smooth between two colours
    const steps = enlarge(
      image(2, (x) => [x * 100, 0, 0, 255]),
      4,
    ).data;
    expect([0, 1, 2, 3].map((x) => steps[x * 4])).toEqual([0, 25, 75, 100]);
  });
});
