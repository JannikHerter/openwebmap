import { describe, expect, it, vi } from "vitest";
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
  it("first containing zone with an applicable rule decides, in feed order", () => {
    const g = new Geofence({
      zones: [
        zone([square(0, 0, 2, 2)], [rule({ vehicleTypeIds: ["car"], rideEndAllowed: false })]),
        zone([square(0, 0, 4, 4)], [rule({ rideStartAllowed: false })]),
        zone([square(0, 0, 8, 8)], [rule({ rideThroughAllowed: false })]),
      ],
      globalRules: [],
    });
    expect(g.at(1, 1, "car", false)).toMatchObject({
      rideStartAllowed: true,
      rideEndAllowed: false,
    });
    // the car rule doesn't apply to bikes: the next zone decides
    expect(g.at(1, 1, "bike", false)).toMatchObject({ rideStartAllowed: false });
    expect(g.at(6, 6, "bike", false)).toMatchObject({
      rideStartAllowed: true,
      rideThroughAllowed: false,
    });
    expect(g.at(9, 9, "bike", false)).toEqual({
      rideStartAllowed: true,
      rideEndAllowed: true,
      rideThroughAllowed: true,
    });
  });

  it("says without a look at the zones where no zone forbids riding through", () => {
    const g = new Geofence({
      zones: [
        zone([square(0, 0, 1, 1)], [rule({ vehicleTypeIds: ["car"] })]),
        zone([square(0, 0, 4, 4)], [rule({ rideThroughAllowed: false })]),
        zone([square(3, 3, 8, 8)], [rule({ rideEndAllowed: false })]),
      ],
      globalRules: [rule({ vehicleTypeIds: ["moped"], rideThroughAllowed: false })],
    });
    for (const type of ["car", "bike", "moped"])
      for (let lat = 0.5; lat < 10; lat++)
        for (let lon = 0.5; lon < 10; lon++)
          expect(g.rideThroughAllowed(lat, lon, type)).toBe(
            g.at(lat, lon, type, false).rideThroughAllowed,
          );
    const at = vi.spyOn(g, "at");
    expect(g.rideThroughAllowed(6, 6, "bike")).toBe(true);
    expect(at).not.toHaveBeenCalled();
  });

  it("looks at no zone for a ride far from the many that forbid one", () => {
    let looks = 0;
    const zones = Array.from({ length: 1000 }, (_, i) => {
      const at = 13 + i / 10_000;
      const z = zone([square(at, 52, at + 0.0001, 52.0001)], [rule({ rideThroughAllowed: false })]);
      const bbox = new Proxy(z.geometry.bbox, {
        get(box, key) {
          looks++;
          return Reflect.get(box, key);
        },
      });
      return { ...z, geometry: { ...z.geometry, bbox } };
    });
    const g = new Geofence({ zones, globalRules: [] });
    looks = 0;
    for (let i = 0; i < 100; i++)
      expect(g.rideThroughAllowed(52.2 + i / 2000, 13.05, "bike")).toBe(true);
    expect(looks).toBe(0);
    expect(g.rideThroughAllowed(52.00005, 13.05005, "bike")).toBe(false);
  });

  it("gives vehicle types the same key only when the same rules apply to them", () => {
    const g = new Geofence({
      zones: [
        zone([square(0, 0, 1, 1)], [rule({ vehicleTypeIds: ["car"], rideEndAllowed: false })]),
        zone([square(0, 0, 4, 4)], [rule({ rideEndAllowed: false })]),
      ],
      globalRules: [rule({ vehicleTypeIds: ["moped", "car"] })],
    });
    const [car, moped, bike, scooter] = ["car", "moped", "bike", "scooter"].map((t) =>
      g.rulesKey(t),
    );
    expect(new Set([car, moped, bike]).size).toBe(3);
    expect(scooter).toBe(bike);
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
    expect(g.at(5, 5, "", false)).toMatchObject({
      rideStartAllowed: true,
      rideEndAllowed: false,
    });
    expect(g.at(0.5, 0.5, "", false).rideEndAllowed).toBe(true);
    // a single world-covering zone is a normal zone
    const only = new Geofence({ zones: [world], globalRules: [] });
    expect(only.zones).toHaveLength(1);
    expect(only.at(5, 5, "", false).rideEndAllowed).toBe(false);
  });

  it("what goes back to a station parks there, unless a zone says otherwise", () => {
    const none = new Geofence(undefined);
    expect(endAllowed(none.defaults("", true))).toBe(false);
    expect(endAllowed(none.defaults("", false))).toBe(true);
    const withZone = new Geofence({
      zones: [zone([square(0, 0, 1, 1)], [rule({})])],
      globalRules: [],
    });
    expect(endAllowed(withZone.defaults("", true))).toBe(false);
    expect(withZone.freeParking("")).toBe(false);
    // an explicit station_parking: false in a zone overrides the default
    const free = new Geofence({
      zones: [zone([square(0, 0, 1, 1)], [rule({ stationParking: false })])],
      globalRules: [],
    });
    expect(endAllowed(free.at(0.5, 0.5, "", true))).toBe(true);
    expect(endAllowed(free.at(2, 2, "", true))).toBe(false);
    expect(free.freeParking("")).toBe(true);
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
    expect(g.at(0.52, 0.02, "", false)).toMatchObject({ rideStartAllowed: false });
    expect(g.at(0.57, 0.02, "", false)).toMatchObject({
      rideStartAllowed: true,
      rideEndAllowed: false,
    });
    expect(g.at(60, 60, "", false).rideEndAllowed).toBe(true);
  });

  // filling the grid's 200,000 entries can take over 5 s on a busy machine
  it("caps the grid's cell entries per feed; zones beyond are still checked", {
    timeout: 60_000,
  }, () => {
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
    expect(g.at(-29.75, 0.25, "", false).rideEndAllowed).toBe(false);
    expect(g.at(-30 + 49 * 0.6 + 0.25, 39 * 0.6 + 0.25, "", false).rideEndAllowed).toBe(false);
    expect(g.at(-29.95, 0.55, "", false).rideEndAllowed).toBe(true);
  });
});
