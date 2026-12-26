import type { SignAnswer, SignCheck } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import {
  nearestOpen,
  roadArrow,
  type Said,
  saidAbout,
  signCrop,
  signFeatures,
  signState,
} from "./signs.ts";

const sign = (way: number, over: Partial<SignCheck> = {}): SignCheck => ({
  id: `sign ${way}`,
  way,
  map: 50,
  sign: 30,
  lngLat: [6 + way / 1000, 50],
  heading: 0,
  road: "",
  last: "2026-08-26",
  ...over,
});
const said = (...answers: Array<[SignCheck, SignAnswer]>): Said =>
  saidAbout(
    answers.map(([s]) => s),
    answers.map(([s, answer]) => ({ ...s, answer, by: "photo", on: "2026-12-26" })),
  );

describe("signState", () => {
  it("believes this person before the list, but one yes confirms nothing", () => {
    const confirmed = sign(1, { confirmed: true });
    expect(signState(sign(1), undefined)).toBe("open");
    expect(signState(sign(1), "right")).toBe("said");
    expect(signState(sign(1), "unclear")).toBe("gone");
    expect(signState(confirmed, undefined)).toBe("confirmed");
    expect(signState(confirmed, "wrong")).toBe("gone");
  });
});

describe("saidAbout", () => {
  it("finds an answer's sign in a later list, and not another sign of the road", () => {
    const answered = sign(1, { id: "30@50.00000,6.00100/0" });
    const moved = sign(1, { id: "30@50.00002,6.00100/3", lngLat: [6.001, 50.00002], heading: 3 });
    const across = sign(1, { id: "30@50.00000,6.00110/180", heading: 180 });
    const later = saidAbout(
      [moved, across],
      [{ ...answered, answer: "right", by: "photo", on: "2026-12-26" }],
    );
    expect([...later.keys()]).toEqual([moved.id]);
  });
});

describe("nearestOpen", () => {
  const signs = [sign(5), sign(1), sign(2, { confirmed: true }), sign(3)];
  it("takes the nearest one nobody answered", () => {
    const one = said([sign(1), "right"]);
    expect(nearestOpen(signs, said(), [6, 50])?.way).toBe(1);
    expect(nearestOpen(signs, one, [6, 50])?.way).toBe(3);
    expect(nearestOpen(signs, one, [6, 50], new Set(["sign 3"]))?.way).toBe(5);
  });
  it("ends", () => {
    expect(nearestOpen([sign(2, { confirmed: true })], said(), [6, 50])).toBeUndefined();
  });
});

describe("signFeatures", () => {
  it("draws a turned down sign only while its card is open", () => {
    const signs = [sign(1), sign(2), sign(3)];
    const answers = said([sign(2), "right"], [sign(3), "wrong"]);
    const drawn = (current?: SignCheck) =>
      signFeatures(signs, answers, current).features.map((f) => f.properties?.state);
    expect(drawn()).toEqual(["open", "said"]);
    expect(drawn(signs[2])).toEqual(["open", "said", "gone"]);
  });
});

describe("roadArrow", () => {
  const drawn = (sign: SignCheck) =>
    roadArrow(sign).features.flatMap((f) => f.geometry.coordinates);
  it("follows the road from the sign on, its head at the end", () => {
    // 22 m to the north
    const [line, head] = drawn(sign(0, { road: "_sdpH_{rc@g@?" }));
    expect(line).toEqual([
      [6, 50],
      [6, 50.0002],
    ]);
    expect(head?.[1]).toEqual([6, 50.0002]);
    // both sides of the head lie behind the tip, left and right of the road
    expect(head?.[0]?.[1]).toBeLessThan(50.0002);
    expect(head?.[2]?.[1]).toBeLessThan(50.0002);
    expect(((head?.[0]?.[0] ?? 0) + (head?.[2]?.[0] ?? 0)) / 2).toBeCloseTo(6, 6);
  });

  it("points the way the sign's readers drive when all there is of the road is a point", () => {
    const [, head] = drawn(sign(0, { road: "_sdpH_{rc@", heading: 90 }));
    expect(head?.[0]?.[0]).toBeLessThan(6);
    expect(head?.[2]?.[0]).toBeLessThan(6);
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
