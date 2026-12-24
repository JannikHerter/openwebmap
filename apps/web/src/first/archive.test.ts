import { zxyToTileId } from "pmtiles";
import { expect, test } from "vitest";
import { tileId } from "./archive.ts";

test("numbers tiles as the pmtiles library does", () => {
  for (const [z, x, y] of [
    [0, 0, 0],
    [1, 1, 0],
    [1, 1, 1],
    [5, 16, 10],
    [6, 33, 21],
    [15, 17017, 10986],
    [15, 32767, 32767],
    [15, 0, 32767],
  ] as const)
    expect(tileId(z, x, y), `${z}/${x}/${y}`).toBe(zxyToTileId(z, x, y));
});
