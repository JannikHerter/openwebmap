import { describe, expect, it } from "vitest";
import {
  cleanText,
  cleanUri,
  parseDiscovery,
  parseGeofencingZones,
  parseRule,
  parseStationInformation,
  parseStationStatus,
  parseSystemInformation,
  parseTimestamp,
  parseVehicleStatus,
  parseVehicleTypes,
} from "../src/gbfs/parse.ts";
import { fixture } from "./gbfs-fixtures.ts";

describe("parseDiscovery", () => {
  it("reads 3.x data.feeds", () => {
    const d = parseDiscovery(fixture("callabike", "gbfs"));
    expect(d.version).toBe("3.0");
    expect(d.ttlS).toBe(86400);
    expect(d.data.feeds.get("vehicle_status")).toBe(
      "https://api.mobidata-bw.de/sharing/gbfs/v3/callabike/vehicle_status",
    );
    expect(d.data.feeds.has("free_bike_status")).toBe(false);
  });
  it("reads 2.x data.<language>.feeds, taking the first language like MOTIS", () => {
    const d = parseDiscovery(fixture("nextbikele", "gbfs"));
    expect(d.version).toBe("2.3");
    expect(d.lastUpdated).toBe(1795765885_000);
    expect(d.data.feeds.get("free_bike_status")).toBe(
      "https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_le/de/free_bike_status.json",
    );
  });
  it("drops entries without a http(s) url", () => {
    const d = parseDiscovery({
      data: { feeds: [{ name: "a", url: "file:///etc/passwd" }, { name: "b" }, 3] },
    });
    expect(d.data.feeds.size).toBe(0);
    expect(d.skipped).toBe(3);
  });
  it("throws without a data object", () => {
    expect(() => parseDiscovery({ feeds: [] })).toThrow();
  });
});

describe("parseSystemInformation", () => {
  it("3.x localized names", () => {
    const s = parseSystemInformation(fixture("callabike", "system_information")).data;
    expect(s).toMatchObject({
      systemId: "callabike",
      name: "Call a Bike",
      shortName: "CaB",
      operator: "Deutsche Bahn Connect GmbH",
      url: "https://www.callabike.de/",
    });
    expect(s.rentalApps.android?.storeUri).toContain("play.google.com");
  });
  it("2.x plain strings", () => {
    const s = parseSystemInformation(fixture("nextbikele", "system_information")).data;
    expect(s).toMatchObject({
      systemId: "nextbike_le",
      name: "nextbike Leipzig",
      url: "https://www.nextbike.de/leipzig/",
    });
    expect(s.rentalApps.ios?.discoveryUri).toBe("nextbike://");
  });
});

describe("parseVehicleTypes", () => {
  it("maps form factor, propulsion and return constraint (hybrid = free floating)", () => {
    const [dott] = parseVehicleTypes(fixture("dottstuttgart", "vehicle_types")).data;
    expect(dott).toEqual({
      id: "DOJ:VehicleType:dott_scooter",
      name: "",
      formFactor: "SCOOTER_STANDING",
      propulsionType: "ELECTRIC",
      returnConstraint: "NONE",
      maxRangeMeters: 30000,
    });
    const [cab] = parseVehicleTypes(fixture("callabike", "vehicle_types")).data;
    expect(cab?.returnConstraint).toBe("ANY_STATION");
    expect(cab?.name).toBe("bike");
  });
  it("leaves the return constraint unknown when the feed has none (2.3)", () => {
    const types = parseVehicleTypes(fixture("nextbikele", "vehicle_types")).data;
    expect(types).toHaveLength(9);
    expect(types.every((t) => t.returnConstraint === undefined)).toBe(true);
    const cargo = types.find((t) => t.id === "121");
    expect(cargo).toMatchObject({
      formFactor: "CARGO_BICYCLE",
      propulsionType: "ELECTRIC_ASSIST",
      maxRangeMeters: 60000,
      name: "e-CARGObike",
    });
  });
  it("unknown values: OTHER / HUMAN; < 3.0 'scooter'", () => {
    const t = parseVehicleTypes({
      data: {
        vehicle_types: [
          { vehicle_type_id: "x", form_factor: "hoverboard", propulsion_type: "magic" },
          { vehicle_type_id: "y", form_factor: "scooter" },
          { form_factor: "car" },
        ],
      },
    });
    expect(t.data.map((v) => [v.formFactor, v.propulsionType])).toEqual([
      ["OTHER", "HUMAN"],
      ["SCOOTER_STANDING", "HUMAN"],
    ]);
    expect(t.skipped).toBe(1);
  });
});

describe("parseStationInformation", () => {
  it("3.x stations with localized names", () => {
    const st = parseStationInformation(fixture("callabike", "station_information")).data;
    expect(st).toHaveLength(5);
    expect(st[0]).toMatchObject({
      id: "CAB:Station:b9fe97da-4de8-3eaf-854a-ecb18287bd3f",
      name: "Maarweg (Stadtbahn) / Kitschburger Str.",
      rentalUris: { android: "https://www.callabike.de/app", ios: "https://www.callabike.de/app" },
      isVirtual: false,
    });
  });
  it("2.x stations with station_area", () => {
    const st = parseStationInformation(fixture("nextbikele", "station_information")).data;
    const s = st.find((x) => x.id === "8308");
    expect(s?.isVirtual).toBe(true);
    expect(s?.area?.polygons).toHaveLength(1);
    expect(s?.area?.bbox).toEqual([12.357805, 51.326512, 12.358429, 51.326962]);
    expect(s?.rentalUris?.web).toBe("https://nxtb.it/p/8308");
  });
  it("cleans names (Dott has a leading tab)", () => {
    const st = parseStationInformation(fixture("dottstuttgart", "station_information")).data;
    for (const s of st) expect(s.name).toBe(s.name.trim());
  });
  it("skips stations without id or a valid position", () => {
    const r = parseStationInformation({
      data: { stations: [{ station_id: "a", lat: 91, lon: 1 }, { lat: 1, lon: 1 }, null] },
    });
    expect(r.data).toEqual([]);
    expect(r.skipped).toBe(3);
  });
});

describe("parseStationStatus", () => {
  it("3.x num_vehicles_available + typed counts", () => {
    const [s] = parseStationStatus(fixture("callabike", "station_status")).data;
    expect(s?.numVehiclesAvailable).toBeGreaterThan(0);
    expect(s?.vehicleTypesAvailable?.[0]?.vehicleTypeId).toBe(
      "CAB:VehicleType:885345af-ce68-30c4-b66d-10861790c4d6",
    );
    expect(s).toMatchObject({ isInstalled: true, isRenting: true, isReturning: true });
  });
  it("2.x num_bikes_available", () => {
    const st = parseStationStatus(fixture("nextbikele", "station_status")).data;
    expect(st.find((s) => s.id === "16337")).toEqual({
      id: "16337",
      numVehiclesAvailable: 27,
      vehicleTypesAvailable: [
        { vehicleTypeId: "71", count: 1 },
        { vehicleTypeId: "196", count: 14 },
        { vehicleTypeId: "431", count: 12 },
      ],
      isInstalled: true,
      isRenting: true,
      isReturning: true,
    });
  });
  it("1.x: 0/1 flags, no vehicle types; docks per type", () => {
    // shape of a GBFS 1.1 station_status entry
    const [a, b] = parseStationStatus({
      last_updated: 1700000000,
      ttl: 10,
      data: {
        stations: [
          {
            station_id: "72",
            num_bikes_available: "3",
            num_docks_available: 10,
            is_installed: 1,
            is_renting: 0,
            is_returning: 1,
          },
          {
            station_id: "73",
            num_vehicles_available: -2,
            vehicle_docks_available: [{ vehicle_type_ids: ["x", 5], count: 2 }, { count: 1 }],
          },
        ],
      },
    }).data;
    expect(a).toEqual({
      id: "72",
      numVehiclesAvailable: 3,
      isInstalled: true,
      isRenting: false,
      isReturning: true,
    });
    expect(b?.numVehiclesAvailable).toBe(0);
    expect(b?.vehicleDocksAvailable).toEqual([{ vehicleTypeIds: ["x", "5"], count: 2 }]);
  });
});

describe("parseVehicleStatus", () => {
  it("3.x vehicles", () => {
    const v = parseVehicleStatus(fixture("dottstuttgart", "vehicle_status"));
    expect(v.ttlS).toBe(300);
    expect(v.data[0]).toEqual({
      id: "DOJ:Vehicle:10bbcb20-e7fe-40d4-93e6-3c5aa577a221",
      lat: 48.775961,
      lon: 9.183415,
      vehicleTypeId: "DOJ:VehicleType:dott_scooter",
      isReserved: false,
      isDisabled: false,
      rentalUris: {
        android:
          "https://go.ridedott.com/vehicles/10bbcb20-e7fe-40d4-93e6-3c5aa577a221?platform=android",
        ios: "https://go.ridedott.com/vehicles/10bbcb20-e7fe-40d4-93e6-3c5aa577a221?platform=ios",
      },
      currentRangeMeters: 16434,
    });
  });
  it("2.x bikes with bike_id and station_id", () => {
    const v = parseVehicleStatus(fixture("nextbikele", "free_bike_status")).data;
    expect(v[0]).toMatchObject({
      id: "1RkPKr20mD3vwEJuaY4XwZgxvB4Q7XGA",
      stationId: "8308",
      vehicleTypeId: "196",
    });
  });
  it("1.x: no vehicle type, position from station only", () => {
    const v = parseVehicleStatus({
      data: {
        bikes: [
          { bike_id: "1", lat: "50.1", lon: "8.2", is_reserved: 0, is_disabled: "1" },
          { bike_id: "2", station_id: "s1" },
          { bike_id: "3" },
          { bike_id: "4", lat: "x", lon: 1 },
        ],
      },
    });
    expect(v.data).toEqual([
      { id: "1", lat: 50.1, lon: 8.2, vehicleTypeId: "", isReserved: false, isDisabled: true },
      { id: "2", vehicleTypeId: "", stationId: "s1", isReserved: false, isDisabled: false },
    ]);
    expect(v.skipped).toBe(2);
  });
  it("throws without vehicles/bikes", () => {
    expect(() => parseVehicleStatus({ data: {} })).toThrow(/vehicles/);
  });
});

describe("parseGeofencingZones", () => {
  it("3.x zones with per-type rules", () => {
    const g = parseGeofencingZones(fixture("dottstuttgart", "geofencing_zones")).data;
    expect(g.zones).toHaveLength(3);
    expect(g.zones[1]?.rules).toEqual([
      {
        vehicleTypeIds: ["DOJ:VehicleType:dott_scooter"],
        rideStartAllowed: false,
        rideEndAllowed: false,
        rideThroughAllowed: true,
        stationParking: true,
      },
    ]);
    expect(g.globalRules).toEqual([]);
  });
  it("2.x ride_allowed, rings with holes", () => {
    const g = parseGeofencingZones(fixture("nextbikele", "geofencing_zones")).data;
    expect(g.zones.map((z) => z.name)).toEqual([
      "LE_Blau_Schoenefeld",
      "LE_Pink_Schoenefeld",
      "Leipzig Business Area",
    ]);
    expect(g.zones[1]?.geometry.polygons[0]?.rings).toHaveLength(3);
    expect(g.zones[2]?.rules[0]).toEqual({
      vehicleTypeIds: [],
      rideStartAllowed: true,
      rideEndAllowed: true,
      rideThroughAllowed: true,
      stationParking: true,
    });
  });
  it("skips zones without rules, reads global_rules (esel.ac 3.2)", () => {
    const g = parseGeofencingZones(fixture("esel", "geofencing_zones"));
    expect(g.data.zones).toEqual([]);
    expect(g.skipped).toBe(1);
    expect(g.data.globalRules).toEqual([
      {
        vehicleTypeIds: [],
        rideStartAllowed: true,
        rideEndAllowed: true,
        rideThroughAllowed: true,
      },
    ]);
    expect(g.lastUpdated).toBe(Date.parse("2026-11-27T07:51:37.000+00:00"));
  });
  it("parseRule: vehicle_type_id fallback, explicit values win over ride_allowed", () => {
    expect(
      parseRule({ vehicle_type_id: "a", ride_allowed: false, ride_through_allowed: true }),
    ).toEqual({
      vehicleTypeIds: ["a"],
      rideStartAllowed: false,
      rideEndAllowed: false,
      rideThroughAllowed: true,
    });
  });
  it("skips invalid geometries, closes open rings", () => {
    const g = parseGeofencingZones({
      data: {
        geofencing_zones: {
          type: "FeatureCollection",
          features: [
            { properties: { rules: [{}] }, geometry: { type: "Point", coordinates: [1, 2] } },
            {
              properties: { rules: [{}] },
              geometry: {
                type: "Polygon",
                coordinates: [
                  [
                    [0, 0],
                    [1, 0],
                    [1, 1],
                  ],
                ],
              },
            },
          ],
        },
      },
    });
    expect(g.skipped).toBe(1);
    expect([...(g.data.zones[0]?.geometry.polygons[0]?.rings[0] ?? [])]).toEqual([
      0, 0, 1, 0, 1, 1, 0, 0,
    ]);
  });
});

describe("helpers", () => {
  it("parseTimestamp: POSIX seconds and RFC 3339", () => {
    expect(parseTimestamp(1795765885)).toBe(1795765885000);
    expect(parseTimestamp("1795765885")).toBe(1795765885000);
    expect(parseTimestamp("2026-11-26T10:23:06Z")).toBe(Date.UTC(2026, 10, 26, 10, 23, 6));
    expect(parseTimestamp("2026-11-26T11:23:06+01:00")).toBe(Date.UTC(2026, 10, 26, 10, 23, 6));
    expect(parseTimestamp("2026-11-26T10:23:06")).toBe(Date.UTC(2026, 10, 26, 10, 23, 6));
    expect(parseTimestamp("soon")).toBeUndefined();
  });
  it("cleanUri rejects script schemes and junk", () => {
    expect(cleanUri("https://a.b/c")).toBe("https://a.b/c");
    expect(cleanUri("nextbike://")).toBe("nextbike://");
    expect(cleanUri("javascript:alert(1)")).toBeUndefined();
    expect(cleanUri(" DATA:text/html,x")).toBeUndefined();
    expect(cleanUri("/relative")).toBeUndefined();
    expect(cleanUri("https://a\n.b")).toBeUndefined();
  });
  it("cleanText strips control characters and caps the length", () => {
    expect(cleanText("\tA\u0000B ")).toBe("A B");
    expect(cleanText("x".repeat(1000))).toHaveLength(300);
  });
});
