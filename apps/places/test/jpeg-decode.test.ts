import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cutJpeg, JpegError } from "../src/jpeg-crop.ts";
import { decodeJpeg } from "../src/jpeg-decode.ts";
import { decodePng, type Rgba } from "../src/png.ts";

const dir = join(import.meta.dirname, "fixtures", "jpeg");
const read = (name: string) => readFileSync(join(dir, name));

const largestDifference = (a: Rgba, b: Rgba) =>
  a.data.reduce((most, v, i) => Math.max(most, Math.abs(v - (b.data[i] ?? Infinity))), 0);

describe("decoding a JPEG", () => {
  // the pixels libjpeg decodes (scripts/make-jpeg-fixtures.py), but for its rounding
  it.each(["420-optimized", "422", "444", "grey", "restarts"])("as libjpeg does: %s", (name) => {
    const image = decodeJpeg(read(`${name}.jpg`), 256);
    expect([image.width, image.height]).toEqual([64, 64]);
    expect(largestDifference(image, decodePng(read(`${name}.png`), 64))).toBeLessThanOrEqual(3);
  });

  it("a part that was cut out is that part of the photo", () => {
    const jpeg = read("420-optimized.jpg");
    const [, second] = cutJpeg(jpeg, 2, 2, 32);
    const part = decodeJpeg(second as Buffer, 256);
    const whole = decodeJpeg(jpeg, 256);
    for (let y = 0; y < 32; y++)
      expect(part.data.subarray(y * 128, (y + 1) * 128)).toEqual(
        whole.data.subarray((y * 64 + 32) * 4, (y * 64 + 64) * 4),
      );
  });

  it("refuses red, green and blue, which would get wrong colours", () => {
    const jpeg = read("444.jpg");
    expect(jpeg.toString("latin1", 6, 10)).toBe("JFIF");
    const rest = jpeg.subarray(4 + jpeg.readUInt16BE(4));
    const adobe = (transform: number) =>
      Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xee, 0, 14]),
        Buffer.from("Adobe"),
        Buffer.from([0, 100, 0, 0, 0, 0, transform]),
        rest,
      ]);
    expect(decodeJpeg(adobe(1), 256)).toEqual(decodeJpeg(jpeg, 256));
    expect(() => decodeJpeg(adobe(0), 256)).toThrow("RGB");
  });

  it("refuses what it can't decode", () => {
    const jpeg = read("420-optimized.jpg");
    for (const [body, size] of [
      [read("progressive.jpg"), 256],
      [jpeg, 32], // larger than expected
      [jpeg.subarray(0, jpeg.length - 200), 256],
      [Buffer.from("<html>"), 256],
    ] as const)
      expect(() => decodeJpeg(body, size)).toThrow(JpegError);
  });
});
