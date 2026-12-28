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

  /** How often the corners of zones are read. */
  let reads = 0;
  const counted = (z: GeofencingZone): GeofencingZone => ({
    ...z,
    geometry: {
      ...z.geometry,
      polygons: z.geometry.polygons.map((p) => ({
        ...p,
        rings: p.rings.map(
          (ring) =>
            new Proxy(ring, {
              get(r, key) {
                if (key !== "length") reads++;
                return Reflect.get(r, key, r);
              },
            }),
        ),
      })),
    },
  });
  const circle = Array.from({ length: 5001 }, (_, i) => {
    const a = ((i % 5000) / 5000) * 2 * Math.PI;
    return [10.75 + 0.1 * Math.cos(a), 59.92 + 0.05 * Math.sin(a)];
  });

  it("reads an outline once per small cell, not for every point", () => {
    // a city: an outline of 5,000 corners, and 2,000 parking bays, half of them one zone
    const bays = Array.from({ length: 2000 }, (_, i) => {
      const [x, y] = [10.7 + (i % 50) / 500, 59.9 + Math.floor(i / 50) / 1000];
      return [square(x, y, x + 0.0001, y + 0.0001)];
    });
    const noRide = [rule({ rideThroughAllowed: false })];
    const g = new Geofence({
      zones: [
        ...bays.slice(1000).map((b) => zone(b, noRide)),
        {
          name: "",
          geometry: parseMultiPolygon({ type: "MultiPolygon", coordinates: bays.slice(0, 1000) }),
          rules: noRide,
        },
        zone([circle], [rule({ rideEndAllowed: false })]),
      ].map(counted),
      globalRules: [],
    });
    const ride = () => {
      reads = 0;
      for (let i = 0; i < 1000; i++) {
        const at = g.at(59.90015 + (0.03 * i) / 1000, 10.70015 + (0.08 * i) / 1000, "bike", false);
        expect(at.rideEndAllowed).toBe(false);
      }
      return reads;
    };
    // (all of them for every point were 1,000 times 10,000 and more)
    expect(ride()).toBeLessThan(500_000);
    // (there are 2 bays in a cell, and the point has to be in the box of one)
    expect(ride()).toBeLessThan(5000);
    expect(g.at(59.90005, 10.70005, "bike", false)).toMatchObject({ rideThroughAllowed: false });
    expect(g.at(59.92505, 10.70005, "bike", false)).toMatchObject({ rideThroughAllowed: false });
    expect(g.at(59.98, 10.75, "bike", false)).toMatchObject({ rideEndAllowed: true });
  });

  it("reads no outline for riding through where no zone forbids that", () => {
    const noParking = counted(zone([circle], [rule({ rideEndAllowed: false })]));
    const elsewhere = zone([square(11, 59, 11.01, 59.01)], [rule({ rideThroughAllowed: false })]);
    const ride = (g: Geofence) => {
      reads = 0;
      // (along the outline)
      for (let i = 0; i < 1000; i++) {
        const [lon, lat] = circle[i] as [number, number];
        expect(g.rideThroughAllowed(lat, lon, "bike")).toBe(true);
      }
      return reads;
    };
    expect(ride(new Geofence({ zones: [noParking], globalRules: [] }))).toBe(0);
    // (another zone does: the cells have to be made first)
    const g = new Geofence({ zones: [noParking, elsewhere], globalRules: [] });
    ride(g);
    expect(ride(g)).toBe(0);
    expect(g.rideThroughAllowed(59.005, 11.005, "bike")).toBe(false);
  });

  it("doesn't keep a cell beyond the budget, nor drop the others for it", () => {
    // 60 combs of nearly 2,000 lines each, one on the other: some 240,000 numbers
    const comb = Array.from({ length: 1990 }, (_, i) => [
      0.0005 + (i / 2000) * 0.001,
      i % 2 ? 0.0015 : 0.001,
    ]);
    const ring = [...comb, [0.0015, 0.0005], [0.0005, 0.0005], comb[0] as number[]];
    const dense = zone([ring], [rule({ vehicleTypeIds: ["car"], rideEndAllowed: false })]);
    const far = counted(zone([square(1, 1, 1.0005, 1.0005)], [rule({ rideEndAllowed: false })]));
    const g = new Geofence({
      zones: [...Array.from({ length: 60 }, () => dense), far],
      globalRules: [],
    });
    const farCell = () => {
      reads = 0;
      expect(g.at(1.001, 1.001, "bike", false).rideEndAllowed).toBe(true);
      return reads;
    };
    expect(farCell()).toBeGreaterThan(0);
    const before = g.smallCellEntries;
    expect(g.at(0.0008, 0.001, "car", false).rideEndAllowed).toBe(false);
    // (only the small cell: a reference to each)
    expect(g.smallCellEntries).toBe(before + 60);
    expect(farCell()).toBe(0);
  });

  it("keeps to its budget with an outline of 100,000 corners in one small cell", {
    timeout: 60_000,
  }, () => {
    // (a comb: 0.001 degrees wide, up and down)
    const comb = Array.from({ length: 100_000 }, (_, i) => [
      0.0005 + (i / 100_000) * 0.001,
      i % 2 ? 0.0015 : 0.001,
    ]);
    const dense = [...comb, [0.0015, 0.0005], [0.0005, 0.0005], comb[0] as number[]];
    const g = new Geofence({
      zones: [counted(zone([dense], [rule({ rideEndAllowed: false })]))],
      globalRules: [],
    });
    const look = () => {
      reads = 0;
      for (let i = 0; i < 25; i++)
        g.at((i % 5) * 0.002 + 0.001, Math.floor(i / 5) * 0.002 + 0.0019, "bike", false);
      return reads;
    };
    look();
    expect(g.at(0.0008, 0.001, "bike", false).rideEndAllowed).toBe(false);
    expect(g.at(0.0018, 0.001, "bike", false).rideEndAllowed).toBe(true);
    expect(g.smallCellEntries).toBeLessThan(100);
    // (the cells are kept)
    expect(look()).toBe(0);
  });

  it("gives a place that isn't on earth no one else's answer", () => {
    const zones = [zone([square(-1, -1, 1, 1)], [rule({ rideEndAllowed: false })])];
    const g = new Geofence({ zones, globalRules: [] });
    for (const [lat, lon] of [
      [0.001, 2000.001],
      [Number.NaN, 0],
    ] as const) {
      expect(g.at(lat, lon, "bike", false).rideEndAllowed).toBe(true);
      expect(g.rideThroughAllowed(lat, lon, "bike")).toBe(true);
    }
    expect(g.at(0.003, 0.001, "bike", false).rideEndAllowed).toBe(false);
  });

  it("finds the same zones as a look at all of them, at the cells' borders too", () => {
    // (a fixed row of made-up numbers)
    let seed = 7;
    const random = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 2 ** 32;
    };
    // corners and points on multiples of 0.0005, where cells of 0.002 and 0.05 begin
    const at = (from: number, steps: number) => from + Math.floor(random() * steps) * 0.0005;
    const zones = Array.from({ length: 400 }, (_, i) => {
      const [x, y, size] = [at(-0.1, 400), at(51.9, 400), at(0.0005, i % 20 ? 10 : 300)];
      const flags = { rideEndAllowed: random() < 0.5, rideThroughAllowed: random() < 0.5 };
      return zone([square(x, y, x + size, y + size)], [rule(flags)]);
    });
    const g = new Geofence({ zones, globalRules: [] });
    let inside = 0;
    for (let i = 0; i < 20_000; i++) {
      const [lat, lon] =
        i % 2 ? [at(51.9, 400), at(-0.1, 400)] : [51.9 + random() / 5, random() / 5 - 0.1];
      const first = zones.find((z) => multiPolygonContains(z.geometry, lat, lon))?.rules[0];
      if (first) inside++;
      const { rideEndAllowed, rideThroughAllowed } = g.at(lat, lon, "bike", false);
      expect(g.rideThroughAllowed(lat, lon, "bike")).toBe(rideThroughAllowed);
      if (
        rideEndAllowed !== (first?.rideEndAllowed ?? true) ||
        rideThroughAllowed !== (first?.rideThroughAllowed ?? true)
      )
        expect.fail(`${lat} ${lon}`);
    }
    expect(inside).toBeGreaterThan(2000);
    expect(inside).toBeLessThan(18_000);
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
