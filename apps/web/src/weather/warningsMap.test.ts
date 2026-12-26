import type { WarningsMapResponse } from "@openwebmap/shared";
import { expect, it } from "vitest";
import fixture from "../../../../packages/shared/src/fixtures/warnings-map.json" with {
  type: "json",
};
import type { LngLat } from "../lib/geo.ts";
import {
  gapsGeoJson,
  hatch,
  lookAt,
  oldSince,
  readWarnings,
  type Span,
  spansAt,
  warningsAt,
  warningsGeoJson,
} from "./warningsMap.ts";

// (the Android port's WarningsMapTest reads the same cases)
const answer = fixture.answer as WarningsMapResponse;
const data = readWarnings(answer);
const span = (name: string): Span => {
  const [from = "", to = ""] = (fixture.spans as Record<string, string[]>)[name] ?? [];
  return { from: Date.parse(from), to: Date.parse(to) };
};

it.each(fixture.views)("says what a view shows: $name", (v) => {
  const [w, s, e, n] = v.bounds as [number, number, number, number];
  const seen = lookAt(
    data,
    { bounds: [w, s, e, n], center: [(w + e) / 2, (s + n) / 2] },
    span(v.span),
    v.known ?? true,
  );
  expect(seen.state ?? null).toBe(v.state);
  expect(seen.gaps.map((g) => g.country)).toEqual(v.gaps);
  expect(seen.coast.map((g) => g.country)).toEqual(v.coast ?? []);
});

it.each(fixture.taps)("finds the warnings at $at, $span", (tap) => {
  const found = warningsAt(data, tap.at as LngLat, span(tap.span));
  expect(found.warnings.map((w) => w.id)).toEqual(tap.warnings);
  expect(found.gap?.country ?? null).toBe(tap.gap);
});

it("is too old after ten minutes, ours or what the server had of MeteoAlarm", () => {
  const now = Date.parse(fixture.now);
  const min = 60_000;
  const checked = (ago: number) => ({ meteoalarm: new Date(now - ago * min).toISOString() });
  expect(oldSince({}, now - 9 * min, now)).toBeUndefined();
  expect(oldSince({}, now - 11 * min, now)).toBe(now - 11 * min);
  expect(oldSince(checked(9), now, now)).toBeUndefined();
  expect(oldSince(checked(11), now - 2 * min, now)).toBe(now - 11 * min);
  // the others are asked less often
  expect(oldSince({ knmi: checked(30).meteoalarm }, now, now)).toBeUndefined();
});

it("offers now, the rest of today and the next two days", () => {
  const now = new Date(2026, 11, 25, 12).getTime();
  const midnight = (day: number) => new Date(2026, 11, day).getTime();
  expect(spansAt(now)).toEqual([
    { from: now, to: now + 1 },
    { from: now, to: midnight(26) },
    { from: midnight(26), to: midnight(27) },
    { from: midnight(27), to: midnight(28) },
  ]);
});

it("gives the map the areas in the order they are drawn, with the time each holds", () => {
  const { features } = warningsGeoJson(data);
  expect(features.map((f) => f.properties.level)).toEqual([0, 0, 2]);
  expect(features[1]?.properties.from).toBeLessThan(0);
  expect(features[0]?.geometry.coordinates[0]).toHaveLength(2);
  // a warning whose area the answer lacks is left out, not a crash
  expect(readWarnings({ ...answer, shapes: [] }).warnings).toEqual([]);
});

it("hatches no country where only warnings for the coast are missing", () => {
  expect(gapsGeoJson(data).features.map((f) => f.properties.country)).toEqual(["be"]);
});

it("hatches without a seam where the pattern repeats", () => {
  const { width, data } = hatch(16);
  const at = (x: number, y: number) => data[4 * (y * width + x) + 3];
  for (let i = 1; i < width; i++) expect(at(0, i)).toBe(at(width - 1, (i + 1) % width));
});
