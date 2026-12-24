import type { SignCheck } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { nearestOpen, signCrop, signFeatures, signState } from "./signs.ts";

const sign = (way: number, over: Partial<SignCheck> = {}): SignCheck => ({
  way,
  map: 50,
  sign: 30,
  lngLat: [6 + way / 1000, 50],
  heading: 0,
  last: "2026-08-26",
  ...over,
});

describe("signState", () => {
  it("believes this person before the list", () => {
    const confirmed = sign(1, { confirmed: true });
    expect(signState(sign(1), {})).toBe("open");
    expect(signState(confirmed, {})).toBe("right");
    expect(signState(confirmed, { "1 30": "wrong" })).toBe("gone");
    expect(signState(sign(1), { "1 30": "unclear" })).toBe("gone");
  });
});

describe("nearestOpen", () => {
  const signs = [sign(5), sign(1), sign(2, { confirmed: true }), sign(3)];
  it("takes the nearest one nobody answered", () => {
    expect(nearestOpen(signs, {}, [6, 50])?.way).toBe(1);
    expect(nearestOpen(signs, { "1 30": "right" }, [6, 50])?.way).toBe(3);
    expect(nearestOpen(signs, { "1 30": "right" }, [6, 50], new Set(["3 30"]))?.way).toBe(5);
  });
  it("ends", () => {
    expect(nearestOpen([sign(2, { confirmed: true })], {}, [6, 50])).toBeUndefined();
  });
});

describe("signFeatures", () => {
  it("draws open and confirmed signs, a turned down one only while its card is open", () => {
    const signs = [sign(1), sign(2), sign(3)];
    const answers = { "2 30": "right", "3 30": "wrong" } as const;
    const drawn = (current?: SignCheck) =>
      signFeatures(signs, answers, current).features.map((f) => [
        f.properties?.id,
        f.properties?.right,
      ]);
    expect(drawn()).toEqual([
      ["1 30", false],
      ["2 30", true],
    ]);
    expect(drawn(signs[2])).toHaveLength(3);
  });
});

describe("signCrop", () => {
  const picture = { collection: "c", id: "p", url: "/photo.jpg" };

  it("cuts a square around the sign from a flat photo, most of it below", () => {
    // the sign is 40 px: a square of 104 px that begins 8 px above it
    const [part, ...more] = signCrop({ box: [1000, 500, 1040, 540], size: [4000, 3000] }, picture);
    expect(more).toEqual([]);
    expect(part?.src).toBe("/photo.jpg");
    expect(part?.left).toBeCloseTo(-(1020 - 52) / 104);
    expect(part?.top).toBeCloseTo(-492 / 104);
    expect(part?.width).toBeCloseTo(4000 / 104);
    expect(part?.height).toBeCloseTo(3000 / 104);
  });

  it("stays inside a flat photo when the sign is at its edge", () => {
    const [part] = signCrop({ box: [3960, 2960, 4000, 3000], size: [4000, 3000] }, picture);
    expect((part?.left ?? 0) + (part?.width ?? 0)).toBeCloseTo(1);
    expect((part?.top ?? 0) + (part?.height ?? 0)).toBeCloseTo(1);
  });

  it("takes only the tiles of a 360° photo that the square touches", () => {
    const tiles = signCrop(
      { box: [980, 500, 1020, 540], size: [8000, 4000] },
      { ...picture, tiles: { cols: 8, rows: 4 } },
    );
    expect(tiles.map((p) => p.src)).toEqual([
      "/api/places/v1/street/c/p/tiles/0/0",
      "/api/places/v1/street/c/p/tiles/1/0",
    ]);
    // they meet in the middle of the square
    expect((tiles[0]?.left ?? 0) + (tiles[0]?.width ?? 0)).toBeCloseTo(0.5);
    expect(tiles[1]?.left).toBeCloseTo(0.5);
  });

  it("goes on at the other edge of a 360° photo", () => {
    const tiles = signCrop(
      { box: [0, 500, 40, 540], size: [8000, 4000] },
      { ...picture, tiles: { cols: 8, rows: 4 } },
    );
    expect(tiles.map((p) => p.src.split("/").slice(-2).join("/"))).toEqual(["7/0", "0/0"]);
  });
});
