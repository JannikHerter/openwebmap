// One system of each operator family in scripts/data/sharing-feeds.jsonl: what a trip may start
// with and where it may end, from trimmed real files (fixtures/gbfs/SOURCES.md).
import { describe, expect, it } from "vitest";
import { GbfsView } from "../src/gbfs/store.ts";
import type { Pickup } from "../src/gbfs/types.ts";
import { fixtureSystem } from "./gbfs-fixtures.ts";

const NOW = Date.UTC(2026, 11, 25, 8, 27, 0);

function family(id: string, lat: number, lon: number, radiusM = 5000) {
  const sys = fixtureSystem(id, NOW);
  const view = new GbfsView([sys], { now: () => NOW });
  const pickups = view.pickupsNear(lat, lon, radiusM);
  return {
    sys,
    view,
    at: (kind: Pickup["kind"]) => pickups.filter((p) => p.kind === kind),
    rules: new Set(pickups.map((p) => p.returnConstraint)),
    /** Whether a ride may end where the free-standing vehicles are. */
    ends: pickups
      .filter((p) => p.kind === "vehicle")
      .map((p) => view.canEndRide(id, p.vehicleTypeId, p.lat, p.lon)),
  };
}

describe("the operator families", () => {
  it("nextbike without zones to park in (Vienna): back to a station, docked bikes once", () => {
    const f = family("nextbikevienna", 48.2, 16.37);
    expect(f.rules).toEqual(new Set(["ANY_STATION"]));
    expect(f.at("station").length).toBeGreaterThan(3);
    // 9 bikes in the feed, 6 of them docked: those are the stations' own
    expect(f.at("vehicle").every((p) => p.stationId === undefined)).toBe(true);
    expect(f.at("vehicle").length).toBeGreaterThan(0);
    expect(f.ends).not.toContain(true);
    expect(f.view.returnStationsNear("nextbikevienna", "192", 48.2, 16.37, 5000)).toHaveLength(3);
  });

  it("Donkey Republic (Copenhagen): virtual stations, no ride ends between them", () => {
    const f = family("donkeycopenhagen", 55.676, 12.568);
    expect(f.rules).toEqual(new Set(["ANY_STATION"]));
    expect(f.at("station").map((p) => p.vehicleTypeId)).not.toContain("ebike2");
    expect(f.at("vehicle").every((p) => p.stationId === undefined)).toBe(true);
    expect(f.ends).not.toContain(true);
  });

  it("Beryl (Leeds): bays, zones without a rule don't make it free floating", () => {
    const f = family("berylleeds", 53.8, -1.549);
    expect(f.sys.geofence.zoneCount).toBe(0); // (they only have names)
    expect(f.rules).toEqual(new Set(["ANY_STATION"]));
    expect(f.ends).not.toContain(true);
    expect(f.at("station").map((p) => p.formFactor)).toContain("SCOOTER_STANDING");
  });

  it("JCDecaux (Lyon): only stations, as the feed says", () => {
    const f = family("jcdecauxlyon", 45.76, 4.835);
    expect(f.at("station").length).toBeGreaterThan(0);
    expect(f.at("station").every((p) => p.knownReturnConstraint)).toBe(true);
    expect(f.rules).toEqual(new Set(["ANY_STATION"]));
    expect(f.at("vehicle")).toEqual([]);
  });

  it("Ecovelo (Nîmes): bikes that are out of order aren't offered", () => {
    const f = family("ecovelonimes", 43.837, 4.36);
    expect(f.sys.vehicleCount).toBe(9);
    expect(f.at("vehicle")).toHaveLength(2);
    expect(f.rules).toEqual(new Set(["ANY_STATION"]));
    expect(f.ends).not.toContain(true);
  });

  it("Citiz (Rennes): cars with a home station go back there, so no trip can use them", () => {
    const f = family("citizrennes", 48.11, -1.68);
    expect(f.at("station").length).toBeGreaterThan(0);
    expect(f.rules).toEqual(new Set(["ROUNDTRIP_STATION"]));
  });

  it("Urban Sharing (Oslo): stations with an area", () => {
    const f = family("oslobysykkel", 59.913, 10.75);
    expect(f.at("station").length).toBeGreaterThan(0);
    expect(f.rules).toEqual(new Set(["ANY_STATION"]));
    const [s] = f.at("station");
    expect(f.view.canEndRide("oslobysykkel", "bike", s?.lat ?? 0, s?.lon ?? 0)).toBe(true);
    expect(f.view.canEndRide("oslobysykkel", "bike", 59.92, 10.75)).toBe(false);
  });

  it("docked bikes that the feed lists as if they stood free (Calais)", () => {
    const f = family("calais", 50.95, 1.856);
    expect(f.sys.vehicleCount).toBe(3);
    expect(f.at("vehicle")).toEqual([]);
    expect(f.at("station").map((p) => p.stationName)).toContain("66 : Médiathèque");
    expect(f.rules).toEqual(new Set(["ANY_STATION"]));
  });
});
