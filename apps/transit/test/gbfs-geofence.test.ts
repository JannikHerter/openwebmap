import { describe, expect, it } from "vitest";
import {
  endAllowed,
  Geofence,
  MAX_CELL_ENTRIES,
  multiPolygonContains,
} from "../src/gbfs/geofence.ts";
import { parseGeofencingZones, parseMultiPolygon } from "../src/gbfs/parse.ts";
import type { GeofencingRule, GeofencingZone } from "../src/gbfs/types.ts";
import { fixture } from "./gbfs-fixtures.ts";

const square = (x0: number, y0: number, x1: number, y1: number) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];

const rule = (r: Partial<GeofencingRule>): GeofencingRule => ({
  vehicleTypeIds: [],
  rideStartAllowed: true,
  rideEndAllowed: true,
  rideThroughAllowed: true,
  ...r,
});

const zone = (coords: number[][][], rules: GeofencingRule[]): GeofencingZone => ({
  name: "",
  geometry: parseMultiPolygon({ type: "Polygon", coordinates: coords }),
  rules,
});

describe("multiPolygonContains", () => {
  const mp = parseMultiPolygon({
    type: "MultiPolygon",
    coordinates: [[square(0, 0, 10, 10), square(4, 4, 6, 6)], [square(20, 20, 21, 21)]],
  });
  it("respects holes and several polygons", () => {
    expect(multiPolygonContains(mp, 1, 1)).toBe(true);
    expect(multiPolygonContains(mp, 5, 5)).toBe(false); // in the hole
    expect(multiPolygonContains(mp, 20.5, 20.5)).toBe(true);
    expect(multiPolygonContains(mp, 15, 15)).toBe(false); // in the bbox, outside both
  });
  it("real zone with holes (nextbike LE_Pink_Schoenefeld)", () => {
    const z = parseGeofencingZones(fixture("nextbikele", "geofencing_zones")).data.zones[1];
    if (!z) throw new Error("fixture");
    expect(multiPolygonContains(z.geometry, 51.356649, 12.411038)).toBe(true);
    expect(multiPolygonContains(z.geometry, 51.351053, 12.405654)).toBe(false);
  });
});

describe("Geofence", () => {
  it("checks only nearby edges and keeps the crossing convention at vertices and holes", () => {
    // A long left edge and 512 short right edges, with vertices exactly on band boundaries.
    const box = (a: number, b: number) => [
      [a, a],
      ...Array.from({ length: 513 }, (_, i) => [b, a + ((b - a) * i) / 512]),
      [a, b],
    ];
    const z = zone([box(0, 1), box(0.25, 0.75)], [rule({ rideEndAllowed: false })]);
    let reads = 0;
    for (const p of z.geometry.polygons) {
      p.rings = p.rings.map(
        (r) =>
          new Proxy(r, {
            get(target, key) {
              if (key !== "length") reads++;
              return Reflect.get(target, key);
            },
          }),
      );
    }
    const g = new Geofence({ zones: [z], globalRules: [] });
    const inside = (lat: number, lon: number) => !g.at(lat, lon, "", "NONE", true).rideEndAllowed;
    reads = 0;
    expect(inside(0.5, 0.5)).toBe(false);
    expect(reads).toBeLessThan(100); // scanning both rings reads over 2,000 coordinates
    expect(inside(0, 0)).toBe(true);
    expect(inside(1, 0)).toBe(false);
    expect(inside(0.5, 1)).toBe(false);
    expect(inside(0.25, 0.25)).toBe(false);
    expect(inside(0.5, 0.75)).toBe(true);
    expect(inside(0.75, 0.5)).toBe(true);
  });

  it("still checks a ring whose edges repeatedly span its entire height", () => {
    const zigzag = Array.from({ length: 513 }, (_, i) => [i / 512, i % 2]);
    const z = zone([zigzag], [rule({ rideThroughAllowed: false })]);
    const g = new Geofence({ zones: [z], globalRules: [] });
    expect(g.at(0.5, 1 / 512, "", "NONE", true).rideThroughAllowed).toBe(false);
    expect(g.at(0.5, 2 / 512, "", "NONE", true).rideThroughAllowed).toBe(true);
  });

  it("first containing zone with an applicable rule decides, in feed order", () => {
    const g = new Geofence({
      zones: [
        zone([square(0, 0, 2, 2)], [rule({ vehicleTypeIds: ["car"], rideEndAllowed: false })]),
        zone([square(0, 0, 4, 4)], [rule({ rideStartAllowed: false })]),
        zone([square(0, 0, 8, 8)], [rule({ rideThroughAllowed: false })]),
      ],
      globalRules: [],
    });
    expect(g.at(1, 1, "car", "NONE", true)).toMatchObject({
      rideStartAllowed: true,
      rideEndAllowed: false,
    });
    // the car rule doesn't apply to bikes: the next zone decides
    expect(g.at(1, 1, "bike", "NONE", true)).toMatchObject({ rideStartAllowed: false });
    expect(g.at(6, 6, "bike", "NONE", true)).toMatchObject({
      rideStartAllowed: true,
      rideThroughAllowed: false,
    });
    expect(g.at(9, 9, "bike", "NONE", true)).toEqual({
      rideStartAllowed: true,
      rideEndAllowed: true,
      rideThroughAllowed: true,
    });
  });

  it("global rules and world-covering zones give the defaults", () => {
    const world = zone([square(-180, -90, 180, 90)], [rule({ rideEndAllowed: false })]);
    const small = zone([square(0, 0, 1, 1)], [rule({})]);
    const g = new Geofence({
      zones: [world, small],
      globalRules: [rule({ rideStartAllowed: false })],
    });
    expect(g.zones).toHaveLength(1);
    expect(g.zoneCount).toBe(2);
    // world zone rules come before the feed's global_rules
    expect(g.at(5, 5, "", "NONE", false)).toMatchObject({
      rideStartAllowed: true,
      rideEndAllowed: false,
    });
    expect(g.at(0.5, 0.5, "", "NONE", false).rideEndAllowed).toBe(true);
    // a single world-covering zone is a normal zone
    const only = new Geofence({ zones: [world], globalRules: [] });
    expect(only.zones).toHaveLength(1);
    expect(only.at(5, 5, "", "NONE", false).rideEndAllowed).toBe(false);
  });

  it("station-based types park at stations by default (known constraint or no zones)", () => {
    const none = new Geofence(undefined);
    expect(endAllowed(none.defaults("", "ANY_STATION", false))).toBe(false);
    expect(endAllowed(none.defaults("", "NONE", false))).toBe(true);
    const withZone = new Geofence({
      zones: [zone([square(0, 0, 1, 1)], [rule({})])],
      globalRules: [],
    });
    expect(endAllowed(withZone.defaults("", "ANY_STATION", true))).toBe(false);
    // guessed any_station (MOTIS): free return outside stations allowed when the feed has zones
    expect(endAllowed(withZone.defaults("", "ANY_STATION", false))).toBe(true);
    // an explicit station_parking: false in a zone overrides the default
    const free = new Geofence({
      zones: [zone([square(0, 0, 1, 1)], [rule({ stationParking: false })])],
      globalRules: [],
    });
    expect(endAllowed(free.at(0.5, 0.5, "", "ROUNDTRIP_STATION", true))).toBe(true);
    expect(endAllowed(free.at(2, 2, "", "ROUNDTRIP_STATION", true))).toBe(false);
  });

  it("indexes many zones and huge ones", () => {
    const zones: GeofencingZone[] = [];
    for (let i = 0; i < 500; i++) {
      const x = (i % 25) * 0.1;
      const y = Math.floor(i / 25) * 0.1;
      zones.push(zone([square(x, y, x + 0.05, y + 0.05)], [rule({ rideStartAllowed: false })]));
    }
    zones.push(zone([square(-50, -50, 50, 50)], [rule({ rideEndAllowed: false })]));
    const g = new Geofence({ zones, globalRules: [] });
    expect(g.at(0.52, 0.02, "", "NONE", false)).toMatchObject({ rideStartAllowed: false });
    expect(g.at(0.57, 0.02, "", "NONE", false)).toMatchObject({
      rideStartAllowed: true,
      rideEndAllowed: false,
    });
    expect(g.at(60, 60, "", "NONE", false).rideEndAllowed).toBe(true);
  });

  it("caps the grid's cell entries per feed; zones beyond are still checked", () => {
    // 2000 zones of 0.5° × 0.5°, 11 × 11 = 121 cells of 0.05° each: 242,000 entries in all,
    // more than MAX_CELL_ENTRIES
    const zones: GeofencingZone[] = [];
    for (let i = 0; i < 2000; i++) {
      const x = (i % 40) * 0.6;
      const y = Math.floor(i / 40) * 0.6 - 30;
      zones.push(zone([square(x, y, x + 0.5, y + 0.5)], [rule({ rideEndAllowed: false })]));
    }
    const g = new Geofence({ zones, globalRules: [] });
    expect(g.cellEntries).toBeLessThanOrEqual(MAX_CELL_ENTRIES);
    expect(g.largeCount).toBeGreaterThan(0);
    expect(g.largeCount).toBeLessThan(2000);
    // the first and the last zone (one in the grid, one in the overflow list) both apply
    expect(g.at(-29.75, 0.25, "", "NONE", false).rideEndAllowed).toBe(false);
    expect(g.at(-30 + 49 * 0.6 + 0.25, 39 * 0.6 + 0.25, "", "NONE", false).rideEndAllowed).toBe(
      false,
    );
    expect(g.at(-29.95, 0.55, "", "NONE", false).rideEndAllowed).toBe(true);
  });
});
