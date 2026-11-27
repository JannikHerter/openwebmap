import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSystem, GbfsStore } from "../src/gbfs/store.ts";
import { FIXTURE_FEEDS, fixtureSystem, fixtureText, parsedFixture } from "./gbfs-fixtures.ts";

const NOW = Date.UTC(2026, 10, 27, 8, 0, 0);
const CAB_TYPE = "CAB:VehicleType:885345af-ce68-30c4-b66d-10861790c4d6";
const DOTT_TYPE = "DOJ:VehicleType:dott_scooter";

function fixtureStore(now = NOW): GbfsStore {
  const store = new GbfsStore({ now: () => now });
  for (const f of FIXTURE_FEEDS) store.setSystem(fixtureSystem(f, NOW));
  return store;
}

describe("GbfsStore.pickupsNear", () => {
  const store = fixtureStore();

  it("nextbike: one pickup per available type at stations, plus parked bikes (MOTIS-shaped rental)", () => {
    const p = store.pickupsNear(51.3446, 12.3796, 300, { feedIds: ["nextbikele"] });
    const at32097 = p.filter((x) => x.stationId === "32097");
    expect(at32097.map((x) => [x.kind, x.vehicleTypeId, x.returnConstraint])).toEqual([
      ["station", "196", "ANY_STATION"],
      ["station", "431", "ANY_STATION"],
      ["vehicle", "196", "NONE"],
      ["vehicle", "431", "NONE"],
    ]);
    // like the live MOTIS leg from Hauptbahnhof/Westhalle
    expect(at32097[2]?.rental).toEqual({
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

  it("drops status older than maxStatusAgeS", () => {
    const later = fixtureStore(NOW + 16 * 60_000);
    expect(later.pickupsNear(51.3446, 12.3796, 300)).toEqual([]);
    expect(later.status().find((s) => s.feedId === "dottstuttgart")?.vehicles).toBe(0);
    // stations still accept returns (no status = defaults, like MOTIS)
    expect(later.returnStationsNear("nextbikele", "196", 51.3446, 12.3796, 300)).toHaveLength(3);
  });

  it("rental app fallback is opt-in", () => {
    const s = new GbfsStore({ now: () => NOW, rentalAppFallback: true });
    s.setSystem(fixtureSystem("esel", NOW));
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
    const s = new GbfsStore({ now: () => NOW });
    s.setSystem(sys);
    const p = s.pickupsNear(54.321, 10.135389, 50);
    expect(p.map((x) => [x.kind, x.vehicleTypeId, x.formFactor])).toEqual([
      ["station", "", "BICYCLE"],
      ["vehicle", "", "BICYCLE"],
    ]);
  });

  it("is fast with ~50k vehicles", () => {
    const base = parsedFixture("dottstuttgart", NOW);
    const s = new GbfsStore({ now: () => NOW });
    const proto = base.vehicleStatus?.[0];
    if (!proto) throw new Error("fixture");
    for (let f = 0; f < 10; f++) {
      const vehicles = Array.from({ length: 5000 }, (_, i) => ({
        ...proto,
        id: `${f}-${i}`,
        lat: 48.6 + ((i * 7919) % 5000) / 5000 / 2.5,
        lon: 9.0 + ((i * 104729) % 5000) / 5000 / 2.5,
      }));
      s.setSystem(buildSystem(`f${f}`, { ...base, vehicleStatus: vehicles }));
    }
    s.pickupsNear(48.78, 9.18, 4000);
    const t0 = performance.now();
    let n = 0;
    for (let i = 0; i < 20; i++) n += s.pickupsNear(48.78 + i * 0.001, 9.18, 4000).length;
    const ms = (performance.now() - t0) / 20;
    expect(n).toBeGreaterThan(0);
    // generous bound for CI; typically ~1-3 ms with ~2000 results per query
    expect(ms).toBeLessThan(30);
  });
});

describe("GbfsStore.returnStationsNear", () => {
  const store = fixtureStore();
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
    const s = new GbfsStore({ now: () => NOW });
    s.setSystem(buildSystem("nextbikele", { ...feed, stationStatus: status }));
    expect(s.returnStationsNear("nextbikele", "196", 51.3446, 12.3796, 500)).toEqual([]);
    expect(
      s.returnStationsNear("nextbikele", "431", 51.3446, 12.3796, 500).map((x) => x.stationId),
    ).toEqual(["32097"]);
  });
});

describe("GbfsStore.canEndRide / rideThroughAllowed", () => {
  const store = fixtureStore();
  it("dott: small zones listed before the city zone win (GBFS: earliest zone first)", () => {
    expect(store.canEndRide("dottstuttgart", DOTT_TYPE, 48.791947, 9.153937)).toBe(true);
    // station-parking zone and no-parking zone, both also inside the later "Stuttgart" zone
    expect(store.canEndRide("dottstuttgart", DOTT_TYPE, 48.779478, 9.180563)).toBe(false);
    expect(store.canEndRide("dottstuttgart", DOTT_TYPE, 48.768857, 9.152079)).toBe(false);
    expect(store.rideThroughAllowed("dottstuttgart", DOTT_TYPE, 48.768857, 9.152079)).toBe(true);
    expect(store.canEndRide("dottstuttgart", "other", 48.791947, 9.153937)).toBe(false);
  });
  it("callabike (known any_station): only at stations", () => {
    expect(store.canEndRide("callabike", CAB_TYPE, 50.936, 6.9, "station")).toBe(false);
    expect(store.canEndRide("callabike", CAB_TYPE, 52.0, 9.0, "station")).toBe(false);
  });
  it("nextbike: business area = station parking, flex zones free, station areas count", () => {
    for (const kind of ["station", "vehicle"] as const) {
      expect(store.canEndRide("nextbikele", "196", 51.367923, 12.363354, kind)).toBe(false);
      expect(store.canEndRide("nextbikele", "196", 51.356649, 12.411038, kind)).toBe(true);
      // inside the station_area of 32097 (in the business area)
      expect(store.canEndRide("nextbikele", "196", 51.3446, 12.3796, kind)).toBe(true);
    }
  });
  it("esel: global rules allow everything", () => {
    expect(store.canEndRide("esel", "bike", 50.77, 6.08)).toBe(true);
    expect(store.canEndRide("unknown", "bike", 50.77, 6.08)).toBe(false);
  });
});

describe("GbfsStore.status / fromSnapshot", () => {
  it("lists registered feeds, errors and counts", () => {
    const store = fixtureStore();
    store.registerFeeds(["missing"]);
    store.setError("missing", "gbfs: HTTP 404");
    const st = store.status();
    expect(st.find((s) => s.feedId === "nextbikele")).toEqual({
      feedId: "nextbikele",
      systemName: "nextbike Leipzig",
      lastUpdate: "2026-11-27T07:51:25.000Z",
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

  it("loads a saved snapshot (never stale)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gbfs-snap-"));
    const files = [
      "system_information",
      "vehicle_types",
      "station_information",
      "station_status",
      "free_bike_status",
      "geofencing_zones",
    ];
    mkdirSync(join(dir, "nextbikele"));
    for (const f of files)
      writeFileSync(join(dir, "nextbikele", `${f}.json`), fixtureText("nextbikele", f));
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        savedAt: new Date(NOW).toISOString(),
        feeds: [
          {
            id: "nextbikele",
            url: "https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_le/gbfs.json",
            files: Object.fromEntries(
              files.map((f) => [f, { url: `https://x/${f}`, fetchedAt: NOW - 86_400_000 }]),
            ),
          },
        ],
      }),
    );
    const store = await GbfsStore.fromSnapshot(dir, { now: () => NOW + 365 * 86_400_000 });
    expect(store.status()[0]).toMatchObject({
      feedId: "nextbikele",
      vehicles: 12,
      stations: 4,
      zones: 3,
    });
    expect(store.pickupsNear(51.3446, 12.3796, 300)).toHaveLength(13);
  });
});
