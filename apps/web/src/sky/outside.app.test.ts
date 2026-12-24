// @vitest-environment page
import { type Feature, fromVectorTileJs, GeoJSONWrapper } from "@maplibre/vt-pbf";
import { PMTiles } from "pmtiles";
import { afterEach, expect, test, vi } from "vitest";
import { openApp, waitFor } from "../test/app.tsx";

const LEVELS = [0, 2, 4, 6.5, 9, 12, 15, 18.5, 22, 26, 30, 35, 41, 48, 57, 72];
/** Kind 0: nothing in the way. Kind 1: 72° high all around. */
const TWO = btoa("\0".repeat(8) + "\xff".repeat(8));
const SKY = {
  version: 1,
  levels: LEVELS,
  tiles: "sky-1a2b.pmtiles",
  solid: TWO,
  trees: TWO,
  bounds: [5.8, 50.3, 9.5, 52.6],
  credit: "Geobasis NRW (dl-de/zero-2-0)",
};
const CARD = "/?place=7.62,51.95&name=Caf%C3%A9&osm=n1";

/** The tile has one street, right through the place, from west to east. */
function serve(getZxy: () => Promise<unknown>) {
  return vi.spyOn(PMTiles.prototype, "getZxy").mockImplementation(async function (this: PMTiles) {
    return this.source.getKey().endsWith(SKY.tiles) ? (getZxy() as never) : undefined;
  });
}
function tile(c: number) {
  const y =
    4096 * (((1 - Math.asinh(Math.tan((51.95 * Math.PI) / 180)) / Math.PI) / 2) * 2 ** 14 - 5415);
  const street: Feature = {
    type: 2,
    geometry: [
      [
        [0, y],
        [4096, y],
      ],
    ] as never,
    tags: { c, t: c },
  };
  const layer = new GeoJSONWrapper([street]);
  layer.name = "sky";
  return { data: fromVectorTileJs({ layers: { sky: layer } }) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test.each([
  [0, /Sun outside if it's clear: about 9:00.AM – 6:30.PM/],
  [1, /No direct sun outside for the rest of today/],
])("the card says when the sun reaches the street outside (kind %i)", async (kind, text) => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-20T08:00:00Z") });
  serve(async () => tile(kind));
  const app = await openApp(CARD, { routes: { "/tiles/sky.json": SKY } });
  await waitFor(() => expect(app.$(".panel")?.textContent).toMatch(text));
});

test("where the server has no data the card asks for no tile and says nothing", async () => {
  const getZxy = serve(async () => tile(0));
  const none = new Response(null, { status: 204 });
  for (const answer of [none, { ...SKY, bounds: [1, 48, 2, 49] }]) {
    const app = await openApp(CARD, { routes: { "/tiles/sky.json": answer } });
    await waitFor(() => expect(app.asked("/tiles/sky.json")).toHaveLength(1));
    expect(app.$(".panel")?.textContent).not.toContain("outside");
  }
  expect(getZxy).not.toHaveBeenCalled();
});
