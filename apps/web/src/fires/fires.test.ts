import type { FiresResponse } from "@openwebmap/shared";
import { expect, it } from "vitest";
import fixture from "../../../../packages/shared/src/fixtures/fires.json" with { type: "json" };
import type { LngLat } from "../lib/geo.ts";
import { firesAt, lookAt, readFires, spotsAt, spotsGeoJson } from "./fires.ts";

// (the Android port's FiresTest reads the same cases)
const data = readFires(fixture.answer as FiresResponse);
const NOW = Date.parse(fixture.now);
const HOUR = 3_600_000;

it.each(fixture.views)("says what a view shows: $name", (v) => {
  const [w, s, e, n] = v.bounds as [number, number, number, number];
  const view = { bounds: [w, s, e, n] as typeof data.bounds, center: mid(w, s, e, n) };
  expect(lookAt(data, view, NOW + v.hours * HOUR) ?? null).toBe(v.look);
});
const mid = (w: number, s: number, e: number, n: number): LngLat => [(w + e) / 2, (s + n) / 2];

it.each(fixture.taps)("finds what is at a tap: $name", (tap) => {
  const found = firesAt(data, tap.at as LngLat, tap.zoom, NOW + tap.hours * HOUR);
  expect(found?.spot ? new Date(found.spot.at).toISOString() : null).toBe(
    tap.spot && new Date(tap.spot).toISOString(),
  );
  expect(found?.spot?.usual ?? null).toBe(tap.usual);
  expect(found?.burnt?.id ?? null).toBe(tap.burnt);
});

it("draws the newest last, fades what was seen before the last hours, and forgets it after a day", () => {
  const kinds = (hours: number) => {
    const now = NOW + hours * HOUR;
    return spotsGeoJson(spotsAt(data, now), now).features.map((f) => f.properties.kind);
  };
  expect(kinds(0)).toEqual(["older", "older", "new", "new", "usual", "usual"]);
  expect(kinds(1)).toEqual(["older", "new", "new", "usual", "usual"]);
  expect(kinds(6)).toEqual(["older", "older", "older", "usual", "usual"]);
  expect(kinds(16)).toEqual([]);
});

it("knows nothing before the server has an image", () => {
  const empty = readFires({ bounds: [-24, 34, 34, 71], passes: [], burnt: [] });
  expect(lookAt(empty, { bounds: [9, 39, 11, 41], center: [10, 40] }, NOW)).toBe("unknown");
});
