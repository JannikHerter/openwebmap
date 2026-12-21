import { describe, expect, it } from "vitest";
import { freshUntil, RecentViews, type TrafficView } from "./recentViews.ts";

describe("traffic response freshness", () => {
  const started = Math.floor(Date.now() / 1000) * 1000;
  const date = new Date(started - 17_000).toUTCString();

  it("counts time already spent in the browser or a shared cache", () => {
    const headers = new Headers({ "cache-control": "public, max-age=30", date });
    expect(freshUntil(headers, started)).toBe(started + 13_000);
    headers.set("Age", "25");
    expect(freshUntil(headers, started)).toBe(started + 5_000);
    headers.set("Age", "30");
    expect(freshUntil(headers, started)).toBeLessThanOrEqual(started);
  });

  it("requires a known lifetime and no revalidation directive", () => {
    for (const control of ["", "no-store", "max-age=30, no-cache", "max-age=30, max-age=60"]) {
      expect(freshUntil(new Headers({ "cache-control": control, date }), started)).toBe(0);
    }
    const headers = new Headers({ "cache-control": "public, max-age=30" });
    expect(freshUntil(headers, started)).toBe(0);
    headers.set("Date", date);
    headers.set("Age", "unavailable");
    expect(freshUntil(headers, started)).toBe(0);
  });
});

describe("recent traffic grids", () => {
  const view = (west: number, epoch = "a"): TrafficView => ({
    bbox: [west, 51, west + 1, 52],
    zoom: 12.5,
    band: 6,
    at: 1000,
    shapesAt: 500,
    flow: {
      epoch,
      shapes: { text: "roads", until: 3000 },
      speeds: { text: "speeds", until: 5000 },
      populated: true,
    },
    events: { text: "events", until: 6000 },
  });

  it("requires the same URLs and room before the earliest expiry, even for retained shapes", () => {
    const recent = new RecentViews();
    const a = view(4);
    recent.add(a);
    expect(recent.find(a.bbox, 12, 2000)).toBe(a);
    expect(recent.find([4, 51, 4.9, 52], 12, 2000)).toBeUndefined();
    expect(recent.find(a.bbox, 13, 2000)).toBeUndefined();
    expect(recent.find(a.bbox, 12, 2700, 300)).toBeUndefined();
    expect(recent.find(a.bbox, 12, 3000)).toBeUndefined();
    const b = view(5);
    recent.add(b);
    expect(recent.canPreview(b, 2500)).toBe(true);
    expect(recent.canPreview({ ...b, events: { text: "no-store", until: 0 } }, 2500)).toBe(false);
    recent.add({ ...a, events: { text: "changed", until: 0 } });
    expect(recent.find(a.bbox, 12, 2000)).toBeUndefined();
  });

  it("drops old grids, oversized bodies and IDs from a previous service epoch", () => {
    const recent = new RecentViews();
    for (const west of [4, 5, 6, 7]) recent.add(view(west));
    const get = (west: number) => recent.find(view(west).bbox, 12, 2000);
    expect(get(4)).toBeUndefined();
    expect(get(5)).toBeDefined();
    recent.add(view(8, "b"));
    expect(get(5)).toBeUndefined();
    expect(get(8)).toBeDefined();
    recent.add({ ...view(9, "b"), events: { text: "x".repeat(4 * 1024 * 1024), until: 6000 } });
    expect(get(9)).toBeUndefined();
  });
});
