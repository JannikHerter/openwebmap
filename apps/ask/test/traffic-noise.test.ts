import { expect, it } from "vitest";
import { checkTrait } from "../src/engine.ts";
import type { Place } from "../src/facts.ts";
import { TRAFFIC, Traffic, type Way } from "../src/traffic-noise.ts";

// 0.001° of latitude are 111 m; the roads run from west to east
const LAT = 48;
const way = (northM: number, properties: Record<string, string>): Way => ({
  geometry: {
    type: "LineString",
    coordinates: [
      [9.98, LAT + northM / 111_320],
      [10.02, LAT + northM / 111_320],
    ],
  },
  properties,
});
const at = (tags: Record<string, string>, lon = 10): Place => ({ id: "n1", lon, lat: LAT, tags });
const near = (ways: Way[], place: Place) => {
  const traffic = new Traffic([9.95, 47.95, 10.05, 48.05]);
  for (const w of ways) traffic.add(w);
  return traffic.near(place);
};
const PARK = { leisure: "park" };

it("tells how near the big roads and railways are", () => {
  expect(near([], at(PARK))).toBe("clear");
  expect(near([way(40, { highway: "primary" })], at(PARK))).toBe("road 40");
  expect(near([way(120, { highway: "primary" })], at(PARK))).toBe("some");
  expect(near([way(250, { highway: "primary" })], at(PARK))).toBe("clear");
  // a motorway is heard from farther away
  expect(near([way(250, { highway: "motorway" })], at(PARK))).toBe("some");
  expect(near([way(-50, { railway: "rail" }), way(90, { highway: "trunk" })], at(PARK))).toBe(
    "rail 50",
  );
  // under the ground nobody hears it
  expect(near([way(10, { railway: "rail", tunnel: "yes" })], at(PARK))).toBe("clear");
});

it("hears a road through a big park, however far it is from the middle", () => {
  // two kilometres across, with a point every hundred metres of its edge
  const side = Array.from({ length: 20 }, (_, i) => -1000 + i * 100);
  const [dx, dy] = [1 / (111_320 * Math.cos((LAT * Math.PI) / 180)), 1 / 111_320];
  const edge = [
    ...side.map((m) => [m, -1000]),
    ...side.map((m) => [1000, m]),
    ...side.map((m) => [-m, 1000]),
    ...side.map((m) => [-1000, -m]),
  ].map(([x = 0, y = 0]): [number, number] => [10 + x * dx, LAT + y * dy]);
  const park = { ...at(PARK), edge };
  expect(near([], park)).toBe("clear");
  for (const road of ["motorway", "secondary", "tertiary"])
    expect(near([way(700, { highway: road })], park)).toBe("some");
  expect(near([way(700, { highway: "motorway" })], at(PARK))).toBe("clear");
  expect(near([way(1700, { highway: "motorway" })], park)).toBe("clear");
});

it("says nothing where the street doesn't decide, and at the edge of what it knows", () => {
  expect(near([], at({ amenity: "cafe" }))).toBeUndefined();
  expect(near([], at(PARK, 9.951))).toBeUndefined();
});

it("calls a place far from traffic probably quiet, and one beside it not quiet", () => {
  const check = (tags: Record<string, string>) =>
    checkTrait({ ...at(tags), row: 1, facts: [], dishes: [] }, "quiet", new Date("2026-12-24"));
  const evidence = { source: "osm", url: "https://www.openstreetmap.org/node/1" };
  expect(check({ ...PARK, [TRAFFIC]: "clear" })).toEqual({
    verdict: "yes",
    likely: "noTraffic",
    evidence,
  });
  expect(check({ ...PARK, [TRAFFIC]: "road 40" })).toEqual({
    verdict: "no",
    evidence,
    detail: { traffic: { by: "road", distanceM: 40 } },
  });
  expect(check({ ...PARK, [TRAFFIC]: "some" })).toEqual({ verdict: "unknown" });
  expect(check(PARK)).toEqual({ verdict: "unknown" });
});
