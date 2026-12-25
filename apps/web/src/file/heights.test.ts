import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { pmtilesTile } from "../map/pmtiles.ts";
import { MAX_TILES, terrainHeights } from "./heights.ts";

vi.mock("../map/pmtiles.ts", () => ({ pmtilesTile: vi.fn() }));
vi.stubGlobal("location", { origin: "https://maps.example" });

/** Heights between 500 and 749 m (packages/shared/src/terrain/height.test.ts). */
const tile = new Uint8Array(
  readFileSync(
    `${import.meta.dirname}/../../../../packages/shared/src/terrain/fixtures/webp/terrain-m4.webp`,
  ),
);
const read = vi.mocked(pmtilesTile);
const asked = () => read.mock.calls.map(([{ url }]) => url.split(".pmtiles/")[1]);
const notThere = () => Object.assign(new Error("not found"), { status: 404 });
const signal = () => new AbortController().signal;

beforeEach(() => read.mockReset());

it("reads each tile of our terrain once, however many points lie in it", async () => {
  read.mockResolvedValue({ data: tile });
  const points: LngLat[] = Array.from({ length: 1000 }, (_, i) => [11 + i / 100_000, 46]);
  const heights = await terrainHeights(points, signal());
  expect(asked()).toEqual(["12/2173/1457"]);
  expect(read.mock.calls[0]?.[0].url).toMatch(/^pmtiles:\/\/https:\/\/maps\.example\/tiles\//);
  expect(heights.every((h) => h >= 500 && h < 750)).toBe(true);
  expect(new Set(heights).size).toBeGreaterThan(5);
});

it("reads coarser tiles for a long track, never more than the limit", async () => {
  read.mockResolvedValue({ data: tile });
  await terrainHeights(
    Array.from({ length: 20_000 }, (_, i) => [i / 500, 46]),
    signal(),
  );
  expect(read.mock.calls.length).toBeLessThanOrEqual(MAX_TILES);
  expect(read.mock.calls.length).toBeGreaterThan(MAX_TILES / 4);
});

it("takes the coarser tile where a fine one is left out, and nothing where there is no terrain", async () => {
  read.mockImplementation(async ({ url }) => {
    if (url.includes("/12/") || url.includes("/11/")) throw notThere();
    return { data: tile };
  });
  expect((await terrainHeights([[11, 46]], signal()))[0]).toBeGreaterThan(0);
  expect(asked()).toEqual(["12/2173/1457", "11/1086/728", "10/543/364"]);
  // the archive has no tile there: the sea, or outside our region
  read.mockResolvedValue({ data: new Uint8Array() });
  expect(await terrainHeights([[11, 46]], signal())).toEqual([Number.NaN]);
  // beyond the tiles' edge nothing is asked; beyond 180° they begin again
  read.mockClear();
  expect(await terrainHeights([[11, 89]], signal())).toEqual([Number.NaN]);
  expect(asked()).toEqual([]);
  await terrainHeights([[180.01, 0.1]], signal());
  expect(asked()).toEqual(["12/0/2046"]);
});

it("fails when the server can't be reached, and stops when nobody waits any more", async () => {
  read.mockRejectedValue(new Error("offline"));
  await expect(terrainHeights([[11, 46]], signal())).rejects.toThrow("offline");
  read.mockReset().mockResolvedValue({ data: tile });
  const controller = new AbortController();
  controller.abort();
  await expect(terrainHeights([[11, 46]], controller.signal)).rejects.toThrow();
  expect(asked()).toEqual([]);
});
