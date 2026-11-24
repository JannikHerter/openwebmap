import { describe, expect, it } from "vitest";
import { createApp, effectiveZoom } from "../src/server.ts";
import { plannedAt, TrafficState } from "../src/state.ts";

describe("effectiveZoom", () => {
  it("keeps the client zoom for browser-sized views", () => {
    // padded view of a 1400 px wide screen at zoom 12 ≈ 1° wide
    expect(effectiveZoom(12, [6.5, 51.0, 7.5, 51.4])).toBe(12);
  });
  it("caps the zoom for whole-region requests", () => {
    expect(effectiveZoom(12, [-4.4, 46, 21.6, 56])).toBeLessThan(8);
  });
  it("treats missing bbox as zoomed out", () => {
    expect(effectiveZoom(14, undefined)).toBe(7);
  });
});

describe("plannedAt", () => {
  const at = Date.parse("2026-12-01T08:00:00Z");
  const works = {
    kind: "roadworks" as const,
    active: false,
    startsAt: "2026-11-30T00:00:00Z",
    endsAt: "2026-12-05T00:00:00Z",
  };
  it("includes works scheduled at that time", () => {
    expect(plannedAt(works, at)).toBe(true);
    expect(plannedAt({ ...works, kind: "closure" }, at)).toBe(true);
  });
  it("excludes works before their start and after their end", () => {
    expect(plannedAt({ ...works, startsAt: "2026-12-02T00:00:00Z" }, at)).toBe(false);
    expect(plannedAt({ ...works, endsAt: "2026-12-01T07:59:00Z" }, at)).toBe(false);
  });
  it("keeps open-ended works once they have started", () => {
    expect(plannedAt({ kind: "roadworks", active: false, startsAt: works.startsAt }, at)).toBe(
      true,
    );
  });
  it("without a start time only counts sites active now", () => {
    expect(plannedAt({ kind: "roadworks", active: true }, at)).toBe(true);
    expect(plannedAt({ kind: "roadworks", active: false }, at)).toBe(false);
  });
  it("ignores jams and accidents, which can't be planned", () => {
    expect(plannedAt({ ...works, kind: "jam" }, at)).toBe(false);
  });
});

describe("ETags on flow and events", () => {
  const state = new TrafficState();
  const app = createApp({
    state,
    live: { status: { enabled: false, edgesWithTraffic: 0, closedEdges: 0 } } as never,
    matcher: { stats: {} } as never,
  });

  it("answers 304 while nothing changed, 200 again after a feed update", async () => {
    const first = await app.request("/v1/flow?bbox=6,50,7,51&zoom=12");
    const tag = first.headers.get("etag");
    expect(tag).toMatch(/^W\/"/);
    const again = await app.request("/v1/flow?bbox=6,50,7,51&zoom=12", {
      headers: { "if-none-match": tag ?? "" },
    });
    expect(again.status).toBe(304);
    const other = await app.request("/v1/flow?bbox=6,50,8,51&zoom=12", {
      headers: { "if-none-match": tag ?? "" },
    });
    expect(other.status).toBe(200);
    state.version += 1;
    const changed = await app.request("/v1/flow?bbox=6,50,7,51&zoom=12", {
      headers: { "if-none-match": tag ?? "" },
    });
    expect(changed.status).toBe(200);
  });
});
