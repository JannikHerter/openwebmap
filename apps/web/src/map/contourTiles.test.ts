import { VectorTile } from "@mapbox/vector-tile";
import mlcontour from "maplibre-contour";
import type { AddProtocolAction, addProtocol } from "maplibre-gl";
import { PbfReader } from "pbf";
import { afterEach, expect, it, vi } from "vitest";
import { registerContours } from "./contourTiles.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function protocol(request: AddProtocolAction) {
  vi.stubGlobal("location", { origin: "https://owm.test" });
  const register = vi.fn<typeof addProtocol>();
  const { template } = registerContours(register, request, 2);
  const load = register.mock.calls[0]?.[1];
  if (!load) throw new Error("Missing contour protocol");
  return (tile: string, abort = new AbortController()) =>
    load({ url: template.replace("{z}/{x}/{y}", tile) }, abort);
}

it("preserves sub-pixel line positions and the index lines used for labels at every zoom", async () => {
  // One continuous slope through the tile at x=12 and its neighbours. Rising 2 m per
  // pixel, it crosses 1000 m at 3/8 of a pixel (12 of 4096 tile units).
  vi.spyOn(mlcontour.LocalDemManager.prototype, "fetchDem").mockImplementation(
    async (_, x) => new mlcontour.HeightTile(128, 128, (i) => 1000.25 + 2 * ((x - 12) * 128 + i)),
  );
  const load = protocol(vi.fn());
  for (const [zoom, step] of [
    [11, 50],
    [12, 20],
    [13, 10],
    [14, 5],
    [15, 5],
  ] as const) {
    const { data } = await load(`${zoom}/12/12`);
    if (!(data instanceof ArrayBuffer)) throw new Error("Missing contour tile");
    const layer = new VectorTile(new PbfReader(data)).layers.contours;
    if (!layer) throw new Error("Missing contours");
    expect(layer.extent).toBe(4096);
    expect(layer.length).toBe(Math.floor(255 / step) + 1);
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      expect(feature.properties).toEqual({ ele: 1000 + i * step, level: i % 5 === 0 ? 1 : 0 });
      expect(feature.loadGeometry()[0]?.[0]?.x).toBe(12 + i * step * 16);
    }
  }
});

it("shares terrain reads and cancels them when the last contour request goes away", async () => {
  const reads: { url: string; signal: AbortSignal }[] = [];
  const load = protocol(({ url }, { signal }) => {
    reads.push({ url, signal });
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  });
  const first = new AbortController();
  const second = new AbortController();
  const a = load("13/4346/2866", first);
  const b = load("13/4346/2866", second);
  // Two by two DEM tiles including the neighbours for the contour buffer.
  expect(reads.map((r) => r.url).sort()).toEqual(
    ["2172/1432", "2172/1433", "2173/1432", "2173/1433"].map(
      (xy) => `pmtiles://https://owm.test/tiles/terrain.pmtiles/12/${xy}`,
    ),
  );
  first.abort();
  expect(reads.some((r) => r.signal.aborted)).toBe(false);
  second.abort();
  expect(reads.every((r) => r.signal.aborted)).toBe(true);
  await Promise.all([expect(a).rejects.toThrow(/abort/), expect(b).rejects.toThrow(/abort/)]);
});
