import { expect, it } from "vitest";
import { BUILT_IN_REGION, parseRegion, sameRegion } from "./served-region.ts";

const file = { countries: ["ge"], bounds: [42, 40.9, 43.7, 42.4], roadLimitM: 5e6 };
const basemap = { path: "/tiles/basemap/1a2b", minzoom: 0, maxzoom: 15 };

it("knows the layers with an address per tile, and only such paths", () => {
  expect(parseRegion(file)?.tiles).toEqual({});
  expect(parseRegion({ ...file, tiles: { basemap } })?.tiles).toEqual({ basemap });
  const within = { ...basemap, bounds: file.bounds };
  // of a whole TileJSON only what we know: its own addresses must not get into the style
  const more = { ...within, tiles: ["https://elsewhere.org/{z}/{x}/{y}"], tilejson: "3.0.0" };
  expect(parseRegion({ ...file, tiles: { within: more } })?.tiles).toEqual({ within });
  // the rest of the file still counts
  for (const wrong of [
    null,
    "/tiles/basemap/1a2b",
    { ...basemap, path: "https://elsewhere.org/tiles/basemap/1a2b" },
    { ...basemap, path: "/api/notes/1a2b" },
    { ...basemap, path: "/tiles/../api" },
    { ...basemap, minzoom: 16 },
    { ...basemap, maxzoom: 15.5 },
    { ...basemap, maxzoom: undefined },
    { ...basemap, bounds: [43, 41, 42, 42] },
  ])
    expect(parseRegion({ ...file, tiles: { basemap, terrain: wrong } })?.tiles).toEqual({
      basemap,
    });
  for (const tiles of [null, 5, "x", []])
    expect(parseRegion({ ...file, tiles })?.tiles).toEqual({});
});

it("is the same region whatever way its tiles get here", () => {
  expect(sameRegion(BUILT_IN_REGION, { ...BUILT_IN_REGION, tiles: { basemap } })).toBe(true);
});
