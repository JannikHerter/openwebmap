import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cutJpeg, JpegError } from "../src/jpeg-crop.ts";

const dir = join(import.meta.dirname, "fixtures", "jpeg");
const read = (name: string) => readFileSync(join(dir, name));
/** The tiles that libjpeg decoded to exactly the image's pixels (scripts/make-jpeg-fixtures.py). */
const expected = JSON.parse(read("cut.json").toString()) as Record<string, string[]>;

describe("cutting a JPEG into tiles", () => {
  it.each(Object.keys(expected))("without loss: %s", (name) => {
    const tiles = cutJpeg(read(`${name}.jpg`), 2, 2, 32);
    const hashes = tiles.map((t) => createHash("sha256").update(t).digest("hex"));
    expect(hashes).toEqual(expected[name]);
  });

  it("refuses what it can't cut without loss", () => {
    const image = read("420-optimized.jpg");
    const refused: Array<[Uint8Array, number, number, number]> = [
      [read("progressive.jpg"), 2, 2, 32],
      [image, 2, 1, 32], // another size
      [image, 8, 8, 8], // smaller than its 16 × 16 px units
      [image.subarray(0, image.length - 200), 2, 2, 32],
      [Buffer.from("<ServiceException/>"), 2, 2, 32],
    ];
    // more before the image data than a tile has: many segments, or large ones
    const comments = (count: number, bytes: number) => {
      const segment = Buffer.alloc(bytes + 4);
      segment.writeUInt16BE(0xfffe, 0);
      segment.writeUInt16BE(bytes + 2, 2);
      return Buffer.concat([
        image.subarray(0, 2),
        ...Array<Buffer>(count).fill(segment),
        image.subarray(2),
      ]);
    };
    expect(cutJpeg(comments(10, 0), 2, 2, 32)).toHaveLength(4);
    refused.push([comments(101, 0), 2, 2, 32], [comments(5, 60_000), 2, 2, 32]);
    for (const args of refused) expect(() => cutJpeg(...args)).toThrow(JpegError);
  });
});
