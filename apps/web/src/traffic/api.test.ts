import { decodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lineLength } from "../lib/geo.ts";
import { fetchEventsAlong, fetchFlow } from "./api.ts";

describe("fetchFlow", () => {
  afterEach(() => vi.unstubAllGlobals());

  const bbox: [number, number, number, number] = [6, 50, 7, 51];
  const known = { epoch: "old", type: "FeatureCollection" as const, features: [] };
  const shapes = { epoch: "new", precision: 5, sources: [], features: [] };
  const speeds = { epoch: "new", measuredAt: {}, speeds: [] };

  it("reuses matching shapes, then refreshes only the shapes after ids change", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...speeds, epoch: "old" }))
      .mockResolvedValueOnce(Response.json(speeds))
      .mockResolvedValueOnce(Response.json(shapes));
    vi.stubGlobal("fetch", fetch);
    expect((await fetchFlow(bbox, 11, undefined, known)).shapes).toBe(known);
    expect((await fetchFlow(bbox, 11, undefined, known)).shapes.epoch).toBe("new");
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenLastCalledWith(
      expect.stringContaining("/flow/shapes?"),
      expect.objectContaining({ cache: "no-cache" }),
    );
  });

  it("revalidates cached speeds when new shapes still have a different epoch", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(shapes))
      .mockResolvedValueOnce(Response.json({ ...speeds, epoch: "old" }))
      .mockResolvedValueOnce(Response.json(shapes))
      .mockResolvedValueOnce(Response.json(speeds));
    vi.stubGlobal("fetch", fetch);
    const data = await fetchFlow(bbox, 11);
    expect(data.speeds.epoch).toBe(data.shapes.epoch);
    expect(fetch).toHaveBeenLastCalledWith(
      expect.stringContaining("/flow/speeds?"),
      expect.objectContaining({ cache: "no-cache" }),
    );
  });

  it("fails after one retry so the map keeps the last good layer", async () => {
    const fetch = vi.fn(async (url: string) =>
      Response.json(url.includes("/shapes?") ? shapes : { ...speeds, epoch: "old" }),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(fetchFlow(bbox, 11)).rejects.toThrow("inconsistent segment ids");
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});

describe("fetchEventsAlong", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends a long route in pieces and merges the events once each", async () => {
    // All 4000 points survive below the distance limit. The curve lets Douglas–Peucker
    // split near the middle instead of peeling off one point per scan (quadratic work).
    const shape: Array<[number, number]> = Array.from({ length: 4000 }, (_, i) => [
      6 + i * 0.002,
      51 + (i % 2) * 0.002 + ((i - 2000) / 2000) ** 2,
    ]);
    const urls: URL[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input, "http://x");
      urls.push(url);
      const body = {
        type: "FeatureCollection",
        features: [{ type: "Feature", id: "a", properties: { id: "a" }, geometry: null }],
      };
      return new Response(JSON.stringify(body));
    });
    const res = await fetchEventsAlong(shape, { activeOnly: true });
    expect(urls.length).toBeGreaterThan(1);
    for (const url of urls) {
      expect(url.pathname).toBe("/api/traffic/v1/events/along");
      expect(url.searchParams.get("active")).toBe("1");
      expect((url.searchParams.get("line") ?? "").length).toBeLessThanOrEqual(20_000);
    }
    // the pieces join up: the last point of one is the first of the next
    const lines = urls.map((url) => decodePolyline(url.searchParams.get("line") ?? "", 5));
    for (const [i, line] of lines.entries()) {
      expect(line.length).toBeLessThanOrEqual(1500);
      expect(lineLength(line)).toBeLessThanOrEqual(1_500_000);
      if (i) expect(line[0]).toEqual(lines[i - 1]?.at(-1));
    }
    expect(lines.flatMap((line, i) => line.slice(i ? 1 : 0))).toHaveLength(shape.length);
    expect(res.features).toHaveLength(1);
  });

  it("splits even a single straight segment longer than the service accepts", async () => {
    const lines: Array<Array<[number, number]>> = [];
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input, "http://x");
      lines.push(decodePolyline(url.searchParams.get("line") ?? "", 5));
      return Response.json({ type: "FeatureCollection", features: [] });
    });
    const shape: Array<[number, number]> = [
      [-9, 39],
      [23, 53],
    ];
    await fetchEventsAlong(shape);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]?.[0]).toEqual(shape[0]);
    expect(lines.at(-1)?.at(-1)).toEqual(shape[1]);
    for (const [i, line] of lines.entries()) {
      if (i) expect(line[0]).toEqual(lines[i - 1]?.at(-1));
      expect(lineLength(line)).toBeLessThanOrEqual(1_500_000);
    }
  });

  it("asks for a straight city trip in one request", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      urls.push(input);
      return new Response(JSON.stringify({ type: "FeatureCollection", features: [] }));
    });
    const line: Array<[number, number]> = Array.from({ length: 300 }, (_, i) => [
      6.9 + i * 0.0003,
      50.9,
    ]);
    await fetchEventsAlong(line, { at: Date.parse("2026-12-01T08:00:30Z") });
    expect(urls).toHaveLength(1);
    const url = new URL(urls[0] ?? "", "http://x");
    // a straight line simplifies to its two ends
    expect(decodePolyline(url.searchParams.get("line") ?? "", 5)).toHaveLength(2);
    expect(url.searchParams.get("at")).toBe("2026-12-01T08:00:00.000Z");
  });
});
