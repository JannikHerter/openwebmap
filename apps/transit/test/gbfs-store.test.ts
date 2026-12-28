import { distanceLonLatM, EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import { describe, expect, it, vi } from "vitest";
import { bboxContains } from "../src/gbfs/geofence.ts";
import { packFeed } from "../src/gbfs/packed.ts";
import { applyFile, parseMultiPolygon } from "../src/gbfs/parse.ts";
import { buildSystem, circleBox, GbfsStore, GbfsView } from "../src/gbfs/store.ts";
import type { ParsedFeed, StationInformation, VehicleStatus } from "../src/gbfs/types.ts";
import { FIXTURE_FEEDS, fixture, fixtureSystem, parsedFixture } from "./gbfs-fixtures.ts";

// The speed tests count the candidates a query looks at instead of timing it: a wall-clock limit
// failed whenever the machine was busy. Both spies call the real function.
vi.mock("@openwebmap/shared/geo", async (importOriginal) => {
  const geo = await importOriginal<typeof import("@openwebmap/shared/geo")>();
  return { ...geo, distanceLonLatM: vi.fn(geo.distanceLonLatM) };
});
vi.mock("../src/gbfs/geofence.ts", async (importOriginal) => {
  const geofence = await importOriginal<typeof import("../src/gbfs/geofence.ts")>();
  return { ...geofence, bboxContains: vi.fn(geofence.bboxContains) };
});

const NOW = Date.UTC(2026, 10, 27, 8, 0, 0);
const CAB_TYPE = "CAB:VehicleType:885345af-ce68-30c4-b66d-10861790c4d6";
const DOTT_TYPE = "DOJ:VehicleType:dott_scooter";

function fixtureStore(now = NOW): GbfsStore {
  const store = new GbfsStore({ now: () => now });
  for (const f of FIXTURE_FEEDS) store.update(f, packFeed(parsedFixture(f, NOW)));
  return store;
}

const fixtureView = (now = NOW) =>
  new GbfsView(
    FIXTURE_FEEDS.map((f) => fixtureSystem(f, NOW)),
    { now: () => now },
  );

describe("GbfsView.pickupsNear", () => {
  const store = fixtureView();

  it("nextbike: one pickup per available type at stations, not the parked bikes again (MOTIS-shaped rental)", () => {
    const p = store.pickupsNear(51.3446, 12.3796, 300, { feedIds: ["nextbikele"] });
    const at32097 = p.filter((x) => x.stationId === "32097");
    expect(at32097.map((x) => [x.kind, x.vehicleTypeId, x.returnConstraint])).toEqual([
      // (the city has zones where a bike may stand anywhere)
      ["station", "196", "NONE"],
      ["station", "431", "NONE"],
    ]);
    // like the live MOTIS leg from Hauptbahnhof/Westhalle
    expect(at32097[0]?.rental).toEqual({
      providerId: "nextbikele",
      providerGroupId: "nextbike Leipzig",
      systemId: "nextbike_le",
      systemName: "nextbike Leipzig",
      url: "https://www.nextbike.de/leipzig/",
      rentalUriAndroid: "https://app.nextbike.net/station?id=32097",
      rentalUriIOS: "https://app.nextbike.net/station?id=32097",
      rentalUriWeb: "https://nxtb.it/p/32097",
      formFactor: "BICYCLE",
      propulsionType: "HUMAN",
      returnConstraint: "NONE",
    });
    expect(at32097[0]).toMatchObject({
      knownReturnConstraint: false,
      stationName: "Hauptbahnhof/Westhalle (LVB Mobilitätsstation)",
      formFactor: "BICYCLE",
    });
    // sorted by distance, all within the radius
    const d = p.map((x) => x.distanceM);
    expect(d).toEqual([...d].sort((a, b) => a - b));
    expect(Math.max(...d)).toBeLessThanOrEqual(300);
  });

  it("filters by form factor and feed", () => {
    expect(store.pickupsNear(51.3446, 12.3796, 300, { formFactors: ["CAR"] })).toEqual([]);
    const scooters = store.pickupsNear(48.7784, 9.18, 2500, { formFactors: ["SCOOTER_STANDING"] });
    expect(scooters.length).toBeGreaterThan(0);
    expect(new Set(scooters.map((x) => x.feedId))).toEqual(new Set(["dottstuttgart"]));
  });

  it("callabike: stations rentable, vehicles not where the zone forbids ride start", () => {
    const p = store.pickupsNear(50.936, 6.9, 600, { feedIds: ["callabike"] });
    expect(p.length).toBe(4);
    expect(p.every((x) => x.kind === "station" && x.returnConstraint === "ANY_STATION")).toBe(true);
    expect(p.every((x) => x.knownReturnConstraint)).toBe(true);
    // the free vehicle in Köln stands in "Geschäftsgebiet Köln" (ride_start_allowed: false)
    expect(store.pickupsNear(50.928321838378906, 6.928320407867432, 50)).toEqual([]);
  });

  it("dott: hybrid = NONE, current range, station capacity type range", () => {
    const p = store.pickupsNear(48.7784, 9.18, 2500, { feedIds: ["dottstuttgart"] });
    const v = p.find((x) => x.kind === "vehicle");
    expect(v).toMatchObject({
      returnConstraint: "NONE",
      knownReturnConstraint: true,
      formFactor: "SCOOTER_STANDING",
      maxRangeMeters: 16434,
    });
    expect(v?.rental.rentalUriAndroid).toContain("go.ridedott.com");
    const s = p.find((x) => x.kind === "station");
    expect(s?.maxRangeMeters).toBe(30000);
  });

  it("donkey 2.3: zero counts give no pickup", () => {
    const p = store.pickupsNear(54.321, 10.135389, 50, { feedIds: ["donkeykiel2"] });
    expect(p.filter((x) => x.kind === "station").map((x) => x.vehicleTypeId)).toEqual([
      "bike",
      "ebike",
    ]);
  });

  it("ignores status that is too old", () => {
    const LATER = NOW + 16 * 60_000;
    const later = fixtureView(LATER);
    expect(later.pickupsNear(51.3446, 12.3796, 300)).toEqual([]);
    const status = (at: number) => fixtureStore(at).status();
    expect(status(LATER).find((s) => s.feedId === "dottstuttgart")).toMatchObject({
      vehicles: 0,
      stale: true,
    });
    expect(status(NOW).some((s) => s.stale)).toBe(false);
    // a stale station_status: no returns either (is_returning / docks unknown)
    expect(later.returnStationsNear("nextbikele", "196", 51.3446, 12.3796, 300)).toEqual([]);
    // … nor a free-floating end in a station_area (32097, in the business area)
    expect(later.canEndRide("nextbikele", "196", 51.3446, 12.3796)).toBe(false);
    expect(store.canEndRide("nextbikele", "196", 51.3446, 12.3796)).toBe(true);
  });

  it("a station without a free dock takes no return, where the feed's docks can be believed", () => {
    const [root] = [
      { data: { stations: [0, 3].map((n) => ({ station_id: `${n}`, num_docks_available: n })) } },
    ];
    const at = (n: number) => ({ id: `${n}`, name: "", lat: 51, lon: 12, isVirtual: false });
    const returns = (docks: boolean) => {
      const { feed } = applyFile({}, "station_status", root, NOW, docks ? { docks } : {});
      const sys = buildSystem("x", { ...feed, stationInformation: [at(0), at(3)] });
      const view = new GbfsView([sys], { now: () => NOW });
      return view.returnStationsNear("x", "", 51, 12, 100).map((s) => s.stationId);
    };
    expect(returns(true)).toEqual(["3"]);
    expect(returns(false)).toEqual(["0", "3"]);
  });

  it("a feed without station_status accepts returns at every station (MOTIS)", () => {
    const {
      stationStatus: _s,
      stationStatusAt: _sa,
      vehicleStatus: _v,
      vehicleStatusAt: _va,
      ...feed
    } = parsedFixture("nextbikele", NOW);
    const now = () => NOW + 86_400_000;
    const s = new GbfsView([buildSystem("nextbikele", feed)], { now });
    expect(s.returnStationsNear("nextbikele", "196", 51.3446, 12.3796, 300)).toHaveLength(3);
    const store = new GbfsStore({ now });
    store.update("nextbikele", packFeed(feed));
    expect(store.status()[0]?.stale).toBeUndefined();
  });

  it.each([undefined, 60, 1800, 86_400])(
    "a status with ttl %s is gone after 15 minutes",
    async (ttl) => {
      let now = NOW;
      const store = new GbfsStore({ now: () => now });
      let feed = parsedFixture("nextbikele", NOW);
      for (const name of ["station_status", "free_bike_status"] as const) {
        const file = { ...(fixture("nextbikele", name) as object), ttl, last_updated: NOW / 1000 };
        ({ feed } = applyFile(feed, name, file, NOW));
      }
      store.update("nextbikele", packFeed(feed));
      const found = async (ageS: number) => {
        now = NOW + ageS * 1000;
        store.dropOld();
        const place = { lat: 51.3446, lon: 12.3796, radiusM: 300 };
        return (await store.near([place])).pickupsNear(place.lat, place.lon, 300).length;
      };
      expect(await found(889)).toBeGreaterThan(0);
      // (10 s early: it is deleted every 10 s)
      expect(await found(891)).toBe(0);
    },
  );

  it("rental app fallback is opt-in", () => {
    const s = new GbfsView([fixtureSystem("esel", NOW)], {
      now: () => NOW,
      rentalAppFallback: true,
    });
    const [p] = s.pickupsNear(50.77, 6.08, 3000);
    const [q] = store.pickupsNear(50.77, 6.08, 3000, { feedIds: ["esel"] });
    expect(q?.rental.rentalUriAndroid).toBeUndefined();
    expect(p?.rental.systemName).toBe("esel.ac Bikesharing");
  });

  it("feeds without vehicle types: a human-powered bicycle", () => {
    const feed = parsedFixture("donkeykiel2", NOW);
    const sys = buildSystem("x", {
      ...feed,
      vehicleTypes: [],
      stationStatus: feed.stationStatus?.map(({ vehicleTypesAvailable: _, ...s }) => s),
      vehicleStatus: feed.vehicleStatus?.map((v) => ({ ...v, vehicleTypeId: "" })),
    });
    const s = new GbfsView([sys], { now: () => NOW });
    const p = s.pickupsNear(54.321, 10.135389, 50);
    expect(p.map((x) => [x.kind, x.vehicleTypeId, x.formFactor])).toEqual([
      ["station", "", "BICYCLE"],
    ]);
  });

  // building the 50k vehicles can take over 5 s on a busy machine
  it("is fast with ~50k vehicles", { timeout: 60_000 }, () => {
    const base = parsedFixture("dottstuttgart", NOW);
    const proto = base.vehicleStatus?.[0];
    if (!proto) throw new Error("fixture");
    const systems = Array.from({ length: 10 }, (_, f) => {
      const vehicles = Array.from({ length: 5000 }, (_, i) => ({
        ...proto,
        id: `${f}-${i}`,
        lat: 48.6 + ((i * 7919) % 5000) / 5000 / 2.5,
        lon: 9.0 + ((i * 104729) % 5000) / 5000 / 2.5,
      }));
      return buildSystem(`f${f}`, { ...base, vehicleStatus: vehicles });
    });
    const s = new GbfsView(systems, { now: () => NOW });
    // every candidate in the cells the circle overlaps costs one distance
    const distances = vi.mocked(distanceLonLatM);
    distances.mockClear();
    let n = 0;
    for (let i = 0; i < 20; i++) n += s.pickupsNear(48.78 + i * 0.001, 9.18, 4000).length;
    // ~3,100 distances for ~2,000 pickups per query; a linear scan computes all 50,000
    expect(n).toBeGreaterThan(0);
    expect(distances.mock.calls.length / 20).toBeLessThan(10_000);
  });
});

describe("radius queries", () => {
  const vehicle = (id: string, lat: number, lon: number): VehicleStatus => ({
    id,
    lat,
    lon,
    vehicleTypeId: "",
    isReserved: false,
    isDisabled: false,
  });
  const storeWith = (vehicles: VehicleStatus[], stations: StationInformation[] = []) => {
    const feed: ParsedFeed = {
      vehicleStatus: vehicles,
      vehicleStatusAt: NOW,
      stationInformation: stations,
    };
    return new GbfsView([buildSystem("x", feed)], { now: () => NOW });
  };
  const DEG = (EARTH_RADIUS_M * Math.PI) / 180;

  it("finds points just inside the circle's edge (cell boundary in between)", () => {
    // lat 50.0054: the old box (25 km / 111,320 m per degree) ended one cell too early
    const lat = 50.0054;
    const lon = 8.0;
    const north = vehicle("n", lat + 24_991 / DEG, lon);
    const south = vehicle("s", lat - 24_991 / DEG, lon);
    // due east the circle is a little wider in longitude than r / (DEG · cos lat)
    const east = vehicle("e", lat, lon + 0.3497);
    for (const v of [north, south, east]) {
      const d = distanceLonLatM(lon, lat, v.lon as number, v.lat as number);
      expect(d).toBeLessThan(25_000);
      expect(d).toBeGreaterThan(24_980);
    }
    const s = storeWith([north, south, east]);
    expect(
      s
        .pickupsNear(lat, lon, 25_000)
        .map((p) => p.lat)
        .sort(),
    ).toHaveLength(3);
    expect(s.pickupsNear(lat, lon, 24_900)).toEqual([]);
  });

  it("returnStationsNear at the edge, too", () => {
    const lat = 50.0054;
    const st: StationInformation = {
      id: "a",
      name: "A",
      lat: lat + 24_991 / DEG,
      lon: 8,
      isVirtual: false,
    };
    const s = storeWith([], [st]);
    expect(s.returnStationsNear("x", "", lat, 8, 25_000).map((r) => r.stationId)).toEqual(["a"]);
  });

  it("circleBox: exact on the sphere, all longitudes around a pole", () => {
    const { dLat, dLon } = circleBox(50, 25_000);
    expect(dLat * DEG).toBeCloseTo(25_000, 3);
    expect(distanceLonLatM(0, 50, dLon, 50)).toBeGreaterThan(24_999); // the box reaches the circle
    expect(circleBox(89.9, 25_000).dLon).toBe(360);
    expect(circleBox(0, 3e7).dLon).toBe(360);
  });

  it("huge radii and NaN don't hang or match everything", () => {
    const s = storeWith([vehicle("a", 50, 8), vehicle("b", -33, 151)]);
    expect(s.pickupsNear(50, 8, 3e7)).toHaveLength(2);
    expect(s.pickupsNear(Number.NaN, 8, 1000)).toEqual([]);
    expect(s.pickupsNear(50, 8, Number.NaN)).toEqual([]);
  });
});

describe("station areas", () => {
  it("indexed by their bbox: ends found anywhere in a large area, fast with a bad one", () => {
    const sq = (x0: number, y0: number, x1: number, y1: number) =>
      parseMultiPolygon({
        type: "Polygon",
        coordinates: [
          [
            [x0, y0],
            [x1, y0],
            [x1, y1],
            [x0, y1],
            [x0, y0],
          ],
        ],
      });
    // an airport-sized area (~6 km wide) and many small ones
    const stations: StationInformation[] = [
      {
        id: "fra",
        name: "",
        lat: 50.05,
        lon: 8.566,
        area: sq(8.518, 50.019, 8.608, 50.059),
        isVirtual: false,
      },
    ];
    for (let i = 0; i < 2000; i++) {
      const lat = 48 + (i % 50) * 0.01;
      const lon = 9 + Math.floor(i / 50) * 0.01;
      stations.push({
        id: `s${i}`,
        name: "",
        lat,
        lon,
        area: sq(lon - 0.001, lat - 0.001, lon + 0.001, lat + 0.001),
        isVirtual: false,
      });
    }
    // no zones: station-based types park at stations; "" (no type) rented as a vehicle: free
    const sys = buildSystem("x", {
      stationInformation: stations,
      vehicleTypes: [
        {
          id: "bike",
          name: "",
          formFactor: "BICYCLE",
          propulsionType: "HUMAN",
          returnConstraint: "ANY_STATION",
        },
      ],
    });
    const s = new GbfsView([sys], { now: () => NOW });
    expect(s.canEndRide("x", "bike", 50.025, 8.52)).toBe(true); // far corner of the airport
    expect(s.canEndRide("x", "bike", 50.065, 8.52)).toBe(false);
    expect(s.canEndRide("x", "bike", 48.2, 9.2)).toBe(true);
    expect(s.canEndRide("x", "bike", 48.205, 9.2)).toBe(false);
    // every station area in the point's grid cell costs one bbox check
    const bboxChecks = vi.mocked(bboxContains);
    bboxChecks.mockClear();
    for (let i = 0; i < 2000; i++) s.canEndRide("x", "bike", 48 + i * 0.0002, 9.1);
    // ~3.5 per point; checking every station's area would be ~1,700
    expect(bboxChecks.mock.calls.length / 2000).toBeLessThan(20);
  });
});

describe("GbfsView.returnStationsNear", () => {
  const store = fixtureView();
  it("returning stations, nearest first", () => {
    const r = store.returnStationsNear("nextbikele", "196", 51.3446, 12.3796, 500);
    expect(r.map((x) => x.stationId)).toEqual(["32097", "16337", "32021"]);
    expect(r[0]).toMatchObject({ name: "Hauptbahnhof/Westhalle (LVB Mobilitätsstation)" });
  });
  it("unknown feed / type: none", () => {
    expect(store.returnStationsNear("nope", "196", 51.3446, 12.3796, 500)).toEqual([]);
    expect(store.returnStationsNear("nextbikele", "999", 51.3446, 12.3796, 500)).toEqual([]);
  });
  it("respects is_returning, is_installed and per-type docks", () => {
    const feed = parsedFixture("nextbikele", NOW);
    const status = feed.stationStatus?.map((s) =>
      s.id === "32097"
        ? {
            ...s,
            vehicleDocksAvailable: [
              { vehicleTypeIds: ["431"], count: 2 },
              { vehicleTypeIds: ["196"], count: 0 },
            ],
          }
        : s.id === "16337"
          ? { ...s, isReturning: false }
          : { ...s, isInstalled: false },
    );
    const sys = buildSystem("nextbikele", { ...feed, stationStatus: status });
    const s = new GbfsView([sys], { now: () => NOW });
    expect(s.returnStationsNear("nextbikele", "196", 51.3446, 12.3796, 500)).toEqual([]);
    expect(
      s.returnStationsNear("nextbikele", "431", 51.3446, 12.3796, 500).map((x) => x.stationId),
    ).toEqual(["32097"]);
  });
});

describe("GbfsView.canEndRide / rideThroughAllowed", () => {
  const store = fixtureView();
  it("dott: small zones listed before the city zone win (GBFS: earliest zone first)", () => {
    expect(store.canEndRide("dottstuttgart", DOTT_TYPE, 48.791947, 9.153937)).toBe(true);
    // station-parking zone and no-parking zone, both also inside the later "Stuttgart" zone
    expect(store.canEndRide("dottstuttgart", DOTT_TYPE, 48.779478, 9.180563)).toBe(false);
    expect(store.canEndRide("dottstuttgart", DOTT_TYPE, 48.768857, 9.152079)).toBe(false);
    expect(store.rideThroughAllowed("dottstuttgart", DOTT_TYPE, 48.768857, 9.152079)).toBe(true);
    expect(store.canEndRide("dottstuttgart", "other", 48.791947, 9.153937)).toBe(false);
  });
  it("callabike (known any_station): only at stations", () => {
    expect(store.canEndRide("callabike", CAB_TYPE, 50.936, 6.9)).toBe(false);
    expect(store.canEndRide("callabike", CAB_TYPE, 52.0, 9.0)).toBe(false);
  });
  it("nextbike: business area = station parking, flex zones free, station areas count", () => {
    expect(store.canEndRide("nextbikele", "196", 51.367923, 12.363354)).toBe(false);
    expect(store.canEndRide("nextbikele", "196", 51.356649, 12.411038)).toBe(true);
    // inside the station_area of 32097 (in the business area)
    expect(store.canEndRide("nextbikele", "196", 51.3446, 12.3796)).toBe(true);
    // far outside of all zones
    expect(store.canEndRide("nextbikele", "196", 51.2, 12.1)).toBe(false);
  });
  it("esel: global rules allow everything", () => {
    expect(store.canEndRide("esel", "bike", 50.77, 6.08)).toBe(true);
    expect(store.canEndRide("unknown", "bike", 50.77, 6.08)).toBe(false);
  });
});

describe("GbfsStore.status", () => {
  it("lists registered feeds, errors and counts", () => {
    const store = fixtureStore();
    store.registerFeeds(["missing"]);
    store.setError("missing", "gbfs: HTTP 404");
    const st = store.status();
    expect(st.find((s) => s.feedId === "nextbikele")).toEqual({
      feedId: "nextbikele",
      systemName: "nextbike Leipzig",
      lastUpdate: "2026-11-27T07:51:25.000Z",
      liveAt: "2026-11-27T07:51:25.000Z",
      vehicles: 12,
      stations: 4,
      zones: 3,
    });
    expect(st.at(-1)).toEqual({
      feedId: "missing",
      vehicles: 0,
      stations: 0,
      zones: 0,
      error: "gbfs: HTTP 404",
    });
  });

  it("an out-of-range last update doesn't break status()", () => {
    const store = new GbfsStore({ now: () => NOW });
    store.update("x", packFeed({ lastUpdated: 1e20 }));
    expect(store.status()[0]?.lastUpdate).toBeUndefined();
  });

  it("a system without any vehicle and station has no news, however fresh the answer", () => {
    const store = new GbfsStore({ now: () => NOW });
    const live = (feed: ParsedFeed) => {
      store.update("x", packFeed({ lastUpdated: NOW, ...feed }));
      return store.status()[0]?.liveAt;
    };
    const full = parsedFixture("nextbikele", NOW);
    expect(live({ vehicleStatus: [], vehicleStatusAt: NOW })).toBeUndefined();
    const { stationStatus, stationStatusAt = 0 } = full;
    // (statuses alone don't say where the stations are)
    expect(live({ stationStatus: stationStatus ?? [], stationStatusAt })).toBeUndefined();
    expect(live(full)).toBeDefined();
  });
});

describe("a system whose rules aren't all known", () => {
  const PLACE = { lat: 51.3446, lon: 12.3796, radiusM: 300 };
  const rules = ["vehicleTypes", "stationInformation", "stationStatus", "geofencingZones"];
  const offered = async (store: GbfsStore) =>
    (await store.near([PLACE])).pickupsNear(PLACE.lat, PLACE.lon, PLACE.radiusM).length;

  it.each(rules)("offers nothing until %s was read once", async (missing) => {
    const store = new GbfsStore({ now: () => NOW });
    const feed = { ...parsedFixture("nextbikele", NOW), rules };
    const part = packFeed(feed).parts[missing as "vehicleTypes"];
    const without = { ...feed, [missing]: undefined };
    if (missing === "stationStatus") delete without.stationStatusAt;
    store.update("nextbikele", packFeed(without));
    expect(await offered(store)).toBe(0);
    expect(store.status()[0]?.incomplete).toBe(true);
    const { times } = packFeed(feed);
    store.update("nextbikele", { parts: { [missing]: part }, times });
    expect(await offered(store)).toBe(7);
    expect(store.status()[0]?.incomplete).toBeUndefined();
  });

  it("an empty list of stations doesn't mean that a vehicle may stay anywhere", () => {
    const { geofencingZones: _, ...feed } = parsedFixture("nextbikele", NOW);
    const ends = (f: ParsedFeed) =>
      new GbfsView([buildSystem("x", f)], { now: () => NOW }).canEndRide("x", "196", 51.3, 12.3);
    const { stationInformation: _i, stationStatus: _s, stationStatusAt: _a, ...free } = feed;
    expect(ends(free)).toBe(true);
    expect(ends({ ...feed, stationInformation: [] })).toBe(false);
    const rule = { vehicleTypeIds: [], rideStartAllowed: true, rideThroughAllowed: true };
    const says = (rideEndAllowed: boolean) => ({
      zones: [],
      globalRules: [{ ...rule, rideEndAllowed }],
    });
    expect(ends({ ...feed, stationInformation: [], geofencingZones: says(true) })).toBe(true);
    expect(ends({ ...feed, stationInformation: [], geofencingZones: says(false) })).toBe(false);
  });
});

describe("GbfsStore.freshen", () => {
  it("waits for a publisher that hangs once, not in every plan", async () => {
    const opts = { now: () => NOW, maxWaitMs: 1 };
    const store = new GbfsStore(opts);
    const place = { lat: 51.3446, lon: 12.3796, radiusM: 300 };
    store.update("nextbikele", packFeed(parsedFixture("nextbikele", NOW)));
    let answer = () => {};
    const want = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    store.pollOnDemand(want, 1200);
    await store.freshen([place]);
    // the next plan asks too, but doesn't wait: that would be until the test times out
    opts.maxWaitMs = 1e9;
    await store.freshen([place]);
    expect(want).toHaveBeenCalledTimes(2);
    expect(store.status()[0]?.idle).toBe(true);
    answer();
    await vi.waitFor(() => expect(store.status()[0]?.idle).toBeUndefined());
  });
});

describe("GbfsStore.dropOld", () => {
  const PLACE = { lat: 51.3446, lon: 12.3796, radiusM: 300 };

  it("deletes the status that got too old, packed and built, and keeps the static files", async () => {
    let now = NOW;
    const store = new GbfsStore({ now: () => now });
    const feed = parsedFixture("nextbikele", NOW);
    store.update("nextbikele", packFeed(feed));
    expect((await store.near([PLACE])).pickupsNear(51.3446, 12.3796, 300)).toHaveLength(7);
    // biome-ignore lint/complexity/useLiteralKeys: private, what is in memory is the point
    const [feeds, built] = [store["feeds"], store["built"]];
    const parts = () => Object.keys(feeds.get("nextbikele")?.parts ?? {});
    store.dropOld();
    expect(parts()).toContain("vehicleStatus");
    expect(built.size).toBe(1);

    now = (feed.vehicleStatusAt as number) + 895_000;
    store.dropOld();
    expect(parts()).toEqual([
      "systemInformation",
      "vehicleTypes",
      "stationInformation",
      "geofencingZones",
    ]);
    expect(built.size).toBe(0);
    expect(store.status()[0]).toMatchObject({ vehicles: 0, stations: 4, stale: true });
    // the stations are known, but not whether they take a bike back
    const view = await store.near([PLACE]);
    expect(view.pickupsNear(51.3446, 12.3796, 300)).toEqual([]);
    expect(view.returnStationsNear("nextbikele", "196", 51.3446, 12.3796, 300)).toEqual([]);

    store.update("nextbikele", packFeed(parsedFixture("nextbikele", NOW)));
    now = NOW;
    expect((await store.near([PLACE])).pickupsNear(51.3446, 12.3796, 300)).toHaveLength(7);
  });

  it("still finds a system without stations afterwards, and has it fetched again", async () => {
    let now = NOW;
    const store = new GbfsStore({ now: () => now });
    const {
      stationInformation: _i,
      stationStatus: _s,
      stationStatusAt: _a,
      ...feed
    } = parsedFixture("nextbikele", NOW);
    store.update("nextbikele", packFeed(feed));
    const wanted: string[][] = [];
    store.pollOnDemand(async (ids) => {
      wanted.push(ids);
      store.update("nextbikele", packFeed({ ...feed, vehicleStatusAt: now }));
    }, 1200);
    const { liveAt } = store.status()[0] ?? {};
    now += 3_600_000;
    store.dropOld();
    expect(store.status()[0]).toMatchObject({ vehicles: 0, idle: true, liveAt });
    const v = feed.vehicleStatus?.find((x) => x.lat !== undefined);
    const place = { lat: v?.lat ?? 0, lon: v?.lon ?? 0, radiusM: 300 };
    await store.freshen([place]);
    const view = await store.near([place]);
    expect(wanted).toEqual([["nextbikele"]]);
    expect(view.pickupsNear(v?.lat ?? 0, v?.lon ?? 0, 300).length).toBeGreaterThan(0);
  });
});
