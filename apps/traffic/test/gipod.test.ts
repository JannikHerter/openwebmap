import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { distanceToLineM, lineLengthM } from "../src/polyline.ts";
import { centreLine, gipodQuery, parseGipodFeature } from "../src/sources/gipod.ts";

const features = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures/gipod-hindergevolg.json"), "utf8"),
).features;
const at = (iso: string) => Date.parse(iso);

describe("GIPOD centre line", () => {
  it("runs down the middle of a street-shaped zone", () => {
    // a 200 m long, 10 m wide box along a parallel: centre at lat 51.00000
    const dLat = 5 / 111_000;
    const dLon = 200 / (111_320 * Math.cos((51 * Math.PI) / 180));
    const ring: Position[] = [
      [4, 51 - dLat],
      [4 + dLon / 2, 51 - dLat],
      [4 + dLon, 51 - dLat],
      [4 + dLon, 51 + dLat],
      [4 + dLon / 2, 51 + dLat],
      [4, 51 + dLat],
      [4, 51 - dLat],
    ];
    const line = centreLine(ring);
    expect(line).toBeDefined();
    expect(lineLengthM(line ?? [])).toBeGreaterThan(190);
    for (const p of (line ?? []).slice(1, -1)) expect(Math.abs(p[1] - 51)).toBeLessThan(dLat / 4);
  });

  it("has none for zones too small or too wide to be a street", () => {
    const square: Position[] = [
      [4, 51],
      [4.002, 51],
      [4.002, 51.0013],
      [4, 51.0013],
      [4, 51],
    ];
    expect(centreLine(square)).toBeUndefined();
    const tiny: Position[] = [
      [4, 51],
      [4.0001, 51],
      [4.0001, 51.0001],
      [4, 51.0001],
      [4, 51],
    ];
    expect(centreLine(tiny)).toBeUndefined();
  });

  it("follows the real zones of the feed", () => {
    const [street] = features;
    const ring = street.geometry.coordinates[0][0] as Position[];
    const line = centreLine(ring) ?? [];
    expect(line.length).toBeGreaterThan(3);
    // every point lies inside the zone's outline (within half a street's width of it)
    for (const p of line) expect(distanceToLineM(p, ring)).toBeLessThan(25);
  });
});

describe("GIPOD parser", () => {
  it("closes full closures, only penalizes 'except local traffic', shows one-way ones", () => {
    const now = at("2026-11-25T12:00:00Z");
    const [market, works, , local, oneWay] = features.map((f: unknown) =>
      parseGipodFeature(f as Parameters<typeof parseGipodFeature>[0], now),
    );
    // the third zone's first polygon alone: an 11 m patch
    const patch = features[2];
    const tiny = parseGipodFeature(
      {
        ...patch,
        geometry: { type: "Polygon", coordinates: [patch.geometry.coordinates[0][0]] },
      },
      now,
    );
    expect(market?.event).toMatchObject({
      source: "gipod",
      kind: "closure",
      measure: "roadClosed",
      active: true,
      blocking: true,
      routable: true,
      geometry: { type: "LineString" },
    });
    expect(market?.event.description[0]).toBe("Stad Herk-de-Stad");
    expect(works?.event.blocking).toBe(true);
    // too small to place on a road: shown as a point, not routed
    expect(tiny?.event).toMatchObject({ blocking: false, geometry: { type: "Point" } });
    expect(tiny?.lines).toEqual([]);
    expect(local?.event).toMatchObject({ blocking: false, penalized: true });
    expect(oneWay?.event).toMatchObject({
      measure: "carriagewayClosures",
      blocking: false,
      active: true,
    });
    expect(oneWay?.event.penalized).toBeUndefined();
    // after the market day the closure is no longer in force
    const later = parseGipodFeature(features[0], at("2026-11-26T12:00:00Z"));
    expect(later?.event).toMatchObject({ active: false, blocking: false });
  });

  it("penalizes a year-long zone hardest where it is probably closed for real", () => {
    const now = at("2026-11-25T12:00:00Z");
    // the works zone, entered for two years
    const base = features[1];
    const long = (props: Record<string, unknown>) =>
      parseGipodFeature(
        {
          ...base,
          properties: {
            ...base.properties,
            HindranceStart: "2026-01-01T00:00:00Z",
            HindranceEnd: "2028-01-01T00:00:00Z",
            ...props,
          },
        },
        now,
      );
    const recent = long({ HindranceLastModifiedOn: "2026-10-01T00:00:00Z" });
    expect(recent?.event).toMatchObject({ blocking: false, penalized: true });
    expect(recent?.penaltyKph).toBe(2);
    // not changed for half a year, or the text a permit's window: the usual penalty
    expect(long({ HindranceLastModifiedOn: "2026-03-01T00:00:00Z" })?.penaltyKph).toBeUndefined();
    expect(
      long({
        HindranceLastModifiedOn: "2026-10-01T00:00:00Z",
        HindranceDescription: "Werken in fases, de hinder zal korter zijn",
      })?.penaltyKph,
    ).toBeUndefined();
  });

  it("asks the WFS only for closures in force now", () => {
    const url = new URL(gipodQuery(at("2026-11-25T12:00:00.123Z")));
    expect(url.searchParams.get("typeNames")).toBe("GIPOD:HINDERGEVOLG");
    const filter = url.searchParams.get("filter") ?? "";
    expect(filter).toContain("Geen doorgang voor gemotoriseerd verkeer*");
    expect(filter).toContain("<fes:Literal>2026-11-25T12:00:00Z</fes:Literal>");
  });
});
