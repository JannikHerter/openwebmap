import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReturnStation } from "../src/gbfs/types.ts";
import type { LatLon } from "../src/geo.ts";
import { RentalPathCache, type RentalPaths } from "../src/rental-paths.ts";
import { ExpansionTree } from "../src/tree.ts";
import { Valhalla } from "../src/valhalla.ts";
import {
  compactFromGeoJson,
  expansionPbf,
  FakeValhalla,
  offset,
  star,
  starGeoJson,
} from "./fakes.ts";

const origin: ReturnStation = {
  lat: 52.5123456,
  lon: 13.4123456,
  feedId: "bike",
  name: "Dock",
  stationId: "42",
  distanceM: 123,
};
const stop = { ...offset(origin, 0, 400), stopId: "s", name: "S" };
const other = { ...offset(origin, 100, 400), stopId: "t", name: "T" };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RentalPathCache", () => {
  it.each([false, true])(
    "keeps the exact shared path geometry (reverse %s) without the rest of the tree",
    async (reverse) => {
      const a = offset(origin, 0, -50);
      const b = offset(origin, 0, 200);
      const c = offset(origin, 200, 400);
      const point = { ...offset(origin, 0, -25), stopId: "u", name: "U" };
      const far = { ...offset(origin, 900, 0), stopId: "v", name: "V" };
      const targets = [stop, point, far, other];
      const edge = (id: number, pred: number, ...points: LatLon[]) => ({
        geometry: { coordinates: points.map((p) => [p.lon, p.lat]) },
        properties: { duration: id * 95.1, distance: id * 201.2, edge_id: id, pred_edge_id: pred },
      });
      const full = new ExpansionTree(
        compactFromGeoJson({
          features: [
            edge(4, 99, offset(origin, 2000, 0), offset(origin, 2100, 0)),
            edge(1, 70368744177663, a, b), // origin partway along the edge
            edge(2, 1, b, offset(origin, 20, 300), stop),
            edge(3, 2, stop, c),
          ],
        }),
        origin,
        reverse,
        1.2,
      );
      const v = new FakeValhalla([]);
      const expansion = vi.spyOn(v, "expansion").mockResolvedValue(full);
      const cache = new RentalPathCache(v);
      for (let i = 0; i < 2; ++i) {
        const batch = await cache.forPlan()(origin, "pedestrian", 900, reverse, targets);
        expect(batch?.tree.origin).toEqual({ lat: origin.lat, lon: origin.lon });
        expect(batch?.tree.coords.buffer).not.toBe(full.coords.buffer);
        expect(batch?.tree.pred.length).toBe(3);
        targets.forEach((p, j) => {
          const r = full.snap(p.lat, p.lon);
          const saved = batch?.reaches[j];
          if (p === far) expect(saved).toBeUndefined();
          else {
            if (!batch || !r || !saved) throw Error("missing reach");
            expect({ ...saved, edge: r.edge }).toEqual(r);
            expect(batch.tree.path(saved, p)).toEqual(full.path(r, p));
          }
        });
      }
      expect(expansion).toHaveBeenCalledTimes(1);
    },
  );

  it("checks the exact public coordinates, contour, costing, direction, placement and graph on reuse", async () => {
    const v = new FakeValhalla([stop, other]);
    const status = vi.spyOn(v, "status");
    const placements = vi.spyOn(v, "placements");
    const cache = new RentalPathCache(v);
    const run = (...args: Parameters<RentalPaths>) => cache.forPlan()(...args);
    const normal = () => run(origin, "pedestrian", 900, false, [stop]);
    const one = cache.forPlan();
    await one(origin, "pedestrian", 900, false, [stop]);
    await one({ ...origin, name: "Another feed" }, "pedestrian", 900, false, [
      { ...stop, stopId: "new" },
    ]);
    expect(status).toHaveBeenCalledTimes(1);
    await normal();
    expect(status).toHaveBeenCalledTimes(2);
    expect(placements).toHaveBeenCalledTimes(3);
    expect(v.calls).toHaveLength(1);
    await run({ ...origin, lat: origin.lat + 1e-8 }, "pedestrian", 900, false, [stop]);
    await run(origin, "pedestrian", 901, false, [stop]);
    await run(origin, "pedestrian", 900, true, [stop]);
    await run(origin, "bicycle", 900, false, [stop]);
    await run(origin, "pedestrian", 900, false, [{ ...stop, lon: stop.lon + 1e-8 }]);
    await run(origin, "pedestrian", 900, false, [stop, other]);
    await run(origin, "pedestrian", 900, false, [other, stop]);
    await normal();
    expect(v.calls).toHaveLength(9);
    placements.mockResolvedValueOnce([true, false]);
    await normal();
    status.mockResolvedValueOnce({ version: "new", tileset_last_modified: 1 });
    await normal();
    status.mockResolvedValueOnce({ version: "fake", tileset_last_modified: 2 });
    await normal();
    status
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ version: "fake", tileset_last_modified: 0 })
      .mockRejectedValueOnce(Error("offline"));
    await normal();
    await normal();
    await normal();
    expect(v.calls).toHaveLength(15);
  });

  it("retries the original placements after a tunnel fallback or failure and honours cancellation", async () => {
    let attempts = 0;
    const v = new Valhalla({
      baseUrl: "http://fake",
      walkSpeed: 1.2,
      bikeSpeed: 4.2,
      fetch: async (url, options) => {
        if (String(url).endsWith("/status"))
          return Response.json({ version: "test", tileset_last_modified: 1 });
        if (String(url).endsWith("/locate"))
          return Response.json([{ edges: [{ edge: { tunnel: true, access: { car: true } } }] }]);
        const [location] = JSON.parse(String(options?.body)).locations;
        // (a tree this small is asked for once more, without a new placement)
        if (!location.search_cutoff) attempts++;
        if (location.search_filter) return new Response("", { status: 400 });
        return new Response(expansionPbf(starGeoJson(origin, [stop], 1.2)));
      },
    });
    const cache = new RentalPathCache(v);
    const run = (signal?: AbortSignal) =>
      cache.forPlan(signal)(origin, "pedestrian", 900, false, [stop]);
    expect((await run())?.reaches[0]).toBeDefined();
    expect((await run())?.reaches[0]).toBeDefined();
    expect(attempts).toBe(4);
    vi.spyOn(v, "placements").mockResolvedValue([false]);
    vi.spyOn(v, "expansion")
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Error("failed"));
    expect(await run()).toBeUndefined();
    await expect(run()).rejects.toThrow("failed");
    expect((await run())?.reaches[0]).toBeDefined();
    const abort = new AbortController();
    const pending = run(abort.signal);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(attempts).toBe(5);
  });

  // filling the 6 MB buffer can take over 5 s on a busy machine
  it("bounds both buffers and entry count, never drops targets to fit and ages out even on hits", {
    timeout: 60_000,
  }, async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    const v = new FakeValhalla([]);
    const cache = new RentalPathCache(v);
    const tree = star(origin, [], 1.2);
    const expansion = vi.spyOn(v, "expansion").mockResolvedValue(tree);
    const run = (i: number, n = 1) =>
      cache.forPlan()(
        { ...origin, lon: origin.lon + i / 10000 },
        "pedestrian",
        900,
        false,
        Array(n).fill(stop),
      );
    await run(0);
    now.mockReturnValue(29_999);
    await run(0);
    expect(expansion).toHaveBeenCalledTimes(1);
    now.mockReturnValue(30_000);
    await run(0);
    expect(expansion).toHaveBeenCalledTimes(2);
    for (let i = 1; i <= 256; i++) await run(i);
    await run(0);
    expect(expansion).toHaveBeenCalledTimes(259);
    expansion.mockClear();
    for (let i = 0; i < 10; i++) await run(i, 13_000);
    await run(9, 13_000);
    await run(0, 13_000);
    expect(expansion).toHaveBeenCalledTimes(11);
    for (let i = 0; i < 2; i++) expect((await run(0, 15_000))?.reaches).toHaveLength(15_000);
    expect(expansion).toHaveBeenCalledTimes(13);
  });
});
