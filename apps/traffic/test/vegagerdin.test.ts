import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createVegagerdinSource } from "../src/sources/vegagerdin.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const load = (name: string) =>
  readFileSync(join(import.meta.dirname, "fixtures", `vegagerdin-${name}.xml`), "utf8");
const files = {
  conditions: load("conditions"),
  locations: load("locations"),
  incidents: load("incidents"),
};
const NOW = "2026-12-23T12:20:00Z";

/** Answers like the publisher's three services; `over` replaces one of the files. */
function serve(over: Partial<Record<keyof typeof files, string | undefined>> = {}) {
  const all = { ...files, ...over };
  return stubFetch((url) => {
    const body = url.includes("RoadConditionService")
      ? all.conditions
      : url.includes("PredefinedLocations")
        ? all.locations
        : all.incidents;
    return body === undefined ? new Response("", { status: 503 }) : new Response(body);
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("Vegagerðin", () => {
  it("closes impassable roads and shows extremely slippery ones, nothing else", async () => {
    serve();
    const { ctx } = pollContext(NOW);
    const s = await createVegagerdinSource().poll(ctx);
    const conditions = s.events.filter((e) => e.geometry.type === "LineString");
    expect(conditions.map((e) => [e.id, e.kind, e.blocking])).toEqual([
      ["vegagerdin:segments_911370037", "closure", true],
      ["vegagerdin:segments_907030037", "hazard", false],
    ]);
    // left out: an axle weight limit published as roadClosed, a road that is only not serviced
    // in winter, an ordinary slippery road
    const [closure] = conditions;
    expect(closure).toMatchObject({ road: "936", measure: "roadClosed" });
    expect(closure?.title).toBe("Þórdalsheiðarv. V Áreyja – Impassable");
    // no end time: a trip in July must not avoid it
    expect(closure?.routable).toBeUndefined();
    // the test's matcher places nothing: reported as such
    expect(s.unmatched).toEqual([closure?.id]);
  });

  it("puts the stretch where its grid coordinates are: in eastern Iceland", async () => {
    serve();
    const s = await createVegagerdinSource().poll(pollContext(NOW).ctx);
    const line = s.events[0]?.geometry;
    if (line?.type !== "LineString") throw new Error("no line");
    // the feed's OpenLR point of the same stretch
    const near = line.coordinates.some(
      ([lon, lat]) => Math.abs(lon + 14.600841) < 0.02 && Math.abs(lat - 65.034676) < 0.02,
    );
    expect(near).toBe(true);
  });

  it("shows incidents at their point", async () => {
    serve();
    const s = await createVegagerdinSource().poll(pollContext(NOW).ctx);
    const points = s.events.filter((e) => e.geometry.type === "Point");
    expect(points.length).toBe(2);
    expect(points[0]).toMatchObject({ kind: "roadworks", measure: "MaintenanceWorks" });
    expect(points.every((e) => !e.blocking && e.title.length <= 90)).toBe(true);
  });

  it("loads the locations once a day and keeps them when that fails", async () => {
    const { ctx, advance, logs } = pollContext(NOW);
    const source = createVegagerdinSource();
    const urls = serve();
    const asked = () => urls.filter((u) => u.includes("PredefinedLocations")).length;
    await source.poll(ctx);
    advance(300_000);
    await source.poll(ctx);
    expect(asked()).toBe(1);
    advance(24 * 3600_000);
    const later = serve({ locations: undefined });
    const s = await source.poll(ctx);
    expect(later.some((u) => u.includes("PredefinedLocations"))).toBe(true);
    expect(s.events.some((e) => e.kind === "closure")).toBe(true);
    expect(logs.join()).toContain("keeping the old locations");
  });

  it("looks for an unknown stretch at most once an hour", async () => {
    const { ctx, advance } = pollContext(NOW);
    const source = createVegagerdinSource();
    const urls = serve({
      conditions: files.conditions.replaceAll("segments_911340037", "segments_new"),
    });
    const asked = () => urls.filter((u) => u.includes("PredefinedLocations")).length;
    await source.poll(ctx);
    advance(300_000);
    await source.poll(ctx);
    expect(asked()).toBe(1);
    advance(3600_000);
    await source.poll(ctx);
    expect(asked()).toBe(2);
    // nor when the locations fail
    advance(3600_000);
    const failing = serve({
      conditions: files.conditions.replaceAll("segments_911340037", "segments_new"),
      locations: undefined,
    });
    await source.poll(ctx);
    advance(300_000);
    await source.poll(ctx);
    expect(failing.filter((u) => u.includes("PredefinedLocations")).length).toBe(1);
  });

  it("fails without any locations instead of clearing the closures", async () => {
    serve({ locations: undefined });
    await expect(createVegagerdinSource().poll(pollContext(NOW).ctx)).rejects.toThrow("locations");
  });
});
