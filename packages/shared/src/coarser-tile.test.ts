import { expect, it } from "vitest";
import { COARSER_TILE, isCoarserTile } from "./coarser-tile.ts";

it("knows the mark and nothing else", () => {
  expect(isCoarserTile(COARSER_TILE.slice())).toBe(true);
  expect(isCoarserTile(new Uint8Array())).toBe(false);
  expect(isCoarserTile(new TextEncoder().encode("owm:coarseR"))).toBe(false);
});

it("is no vector tile: MapLibre Native has to fail on its first byte", () => {
  // a protobuf field's type is the lowest three bits, 6 and 7 don't exist
  expect((COARSER_TILE[0] as number) & 7).toBe(7);
});
