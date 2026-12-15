import { decodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchEventsAlong } from "./api.ts";

describe("fetchEventsAlong", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends a long route in pieces and merges the events once each", async () => {
    // The zigzag keeps all 4000 points. Curve it so Douglas–Peucker can split near
    // the middle instead of peeling off one point per scan (quadratic work).
    const shape: Array<[number, number]> = Array.from({ length: 4000 }, (_, i) => [
      6 + i * 0.002,
      51 + (i % 2) * 0.01 + ((i - 2000) / 2000) ** 2,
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
    const first = decodePolyline(urls[0]?.searchParams.get("line") ?? "", 5);
    const second = decodePolyline(urls[1]?.searchParams.get("line") ?? "", 5);
    expect(second[0]).toEqual(first[first.length - 1]);
    expect(res.features).toHaveLength(1);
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
