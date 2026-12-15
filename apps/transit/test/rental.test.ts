import { describe, expect, it } from "vitest";
import { walkAccess } from "../src/access.ts";
import type { GbfsStore } from "../src/gbfs/store.ts";
import type { Pickup, ReturnStation } from "../src/gbfs/types.ts";
import { distanceM, type LatLon } from "../src/geo.ts";
import { choosePickups, RentalPlanner, SWITCH_S } from "../src/rental.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

const O = { lat: 48.78, lon: 9.18 };

function pickup(p: LatLon, extra: Partial<Pickup> = {}): Pickup {
  return {
    feedId: "dott",
    kind: "vehicle",
    lat: p.lat,
    lon: p.lon,
    vehicleTypeId: "scooter",
    formFactor: "SCOOTER_STANDING",
    returnConstraint: "NONE",
    knownReturnConstraint: true,
    rental: {
      providerId: "dott",
      providerGroupId: "Dott",
      systemId: "dott_stuttgart",
      systemName: "Dott",
      url: "",
      formFactor: "SCOOTER_STANDING",
      propulsionType: "ELECTRIC",
      returnConstraint: "NONE",
    },
    distanceM: 0,
    ...extra,
  } as Pickup;
}

/** The GbfsStore methods the planner uses, over fixed lists. */
function fakeStore(
  pickups: Pickup[],
  stations: ReturnStation[] = [],
  noParking: LatLon[] = [],
  noRide: LatLon[] = [],
): GbfsStore {
  return {
    pickupsNear: (lat: number, lon: number, r: number) =>
      pickups
        .map((p) => ({ ...p, distanceM: distanceM({ lat, lon }, p) }))
        .filter((p) => p.distanceM <= r)
        .sort((a, b) => a.distanceM - b.distanceM),
    returnStationsNear: (feedId: string, _t: string, lat: number, lon: number, r: number) =>
      stations
        .filter((s) => s.feedId === feedId)
        .map((s) => ({ ...s, distanceM: distanceM({ lat, lon }, s) }))
        .filter((s) => s.distanceM <= r),
    canEndRide: (_f: string, _t: string, lat: number, lon: number) =>
      !noParking.some((z) => distanceM(z, { lat, lon }) < 50),
    rideThroughAllowed: (_f: string, _t: string, lat: number, lon: number) =>
      !noRide.some((z) => distanceM(z, { lat, lon }) < 100),
  } as unknown as GbfsStore;
}

describe("choosePickups", () => {
  it("takes the nearest few per operator and the nearest in each direction", () => {
    const near = [100, 120, 140, 160, 180].map((m) => ({
      pickup: pickup(offset(O, 0, m)),
      walkS: m,
    }));
    const behind = { pickup: pickup(offset(O, 0, -400)), walkS: 400 };
    const other = { pickup: pickup(offset(O, 300, 0), { feedId: "voi" }), walkS: 300 };
    const chosen = choosePickups(O, [...near, behind, other]);
    expect(chosen.map((c) => c.walkS)).toEqual([100, 120, 140, 300, 400]);
  });
});

describe("RentalPlanner", () => {
  it("start side: walk to the scooter, ride to a stop where walking would be slower", async () => {
    const scooter = offset(O, 0, 60);
    const stop = { stopId: "s", name: "S", ...offset(O, 0, 2500), modes: ["TRAM"] };
    const v = new FakeValhalla([scooter, stop]);
    const motis = new FakeMotis([stop], () => ({ direct: [], itineraries: [] }));
    const planner = new RentalPlanner(fakeStore([pickup(scooter)]), motis.asMotis(), v);
    const walk = await walkAccess(motis.asMotis(), v, O, 900, false);
    const trip = await planner.plan({
      from: O,
      to: offset(O, 9000, 0),
      ...(walk ? { walkFrom: walk } : {}),
      pre: true,
      post: false,
      direct: false,
      preMaxS: 900,
      postMaxS: 900,
      directMaxS: 1200,
      time: new Date("2026-12-02T07:30:00Z"),
      arriveBy: false,
    });
    const expected = 60 / 1.2 + SWITCH_S + distanceM(scooter, stop) / 4.2 + SWITCH_S;
    expect(trip.start?.offsets).toEqual([
      { stopId: "s", duration: Math.ceil(expected / 60) * 60, mode: "BIKE" },
    ]);
    const legs = await trip.start?.legsFor({
      mode: "BIKE",
      from: { name: "START", lat: O.lat, lon: O.lon },
      to: { name: "S", stopId: "s", lat: stop.lat, lon: stop.lon },
      duration: 600,
      startTime: "2026-12-02T07:30:00Z",
      endTime: "2026-12-02T07:40:00Z",
      scheduledStartTime: "2026-12-02T07:30:00Z",
      scheduledEndTime: "2026-12-02T07:40:00Z",
      realTime: false,
      legGeometry: { points: "", precision: 6, length: 0 },
    });
    expect(legs?.map((l) => l.mode)).toEqual(["WALK", "RENTAL"]);
    expect(legs?.[1]?.rental?.systemName).toBe("Dott");
    expect(legs?.[1]?.to.stopId).toBe("s");
  });

  it("direct: ends a free-floating ride outside a no-parking zone and walks the rest", async () => {
    const scooter = offset(O, 0, 60);
    const X = offset(O, 0, 3000);
    const allowed = offset(X, 0, -150);
    const v = new FakeValhalla([scooter, allowed, X, O]);
    const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] }));
    const planner = new RentalPlanner(fakeStore([pickup(scooter)], [], [X]), motis.asMotis(), v);
    const [walkFrom, walkTo] = await Promise.all([
      walkAccess(motis.asMotis(), v, O, 900, false),
      walkAccess(motis.asMotis(), v, X, 900, true),
    ]);
    const trip = await planner.plan({
      from: O,
      to: X,
      ...(walkFrom ? { walkFrom } : {}),
      ...(walkTo ? { walkTo } : {}),
      pre: false,
      post: false,
      direct: true,
      preMaxS: 900,
      postMaxS: 900,
      directMaxS: 1200,
      time: new Date("2026-12-02T07:30:00Z"),
      arriveBy: false,
    });
    expect(trip.direct).toHaveLength(1);
    const legs = trip.direct[0]?.legs ?? [];
    expect(legs.map((l) => l.mode)).toEqual(["WALK", "RENTAL", "WALK"]);
    expect(distanceM(legs[1]?.to as LatLon, allowed)).toBeLessThan(1);
  });

  it("checks enough direct rides for three allowed choices, skipping slower operators", async () => {
    const X = offset(O, 0, 3000);
    const vehicles = ["first", "blocked", "third", "fourth", "last"].map((feedId, i) => {
      const p = pickup(offset(O, 0, (i + 1) * 60), { feedId });
      p.rental = { ...p.rental, providerId: feedId };
      return p;
    });
    const v = new FakeValhalla([...vehicles, X, O]);
    const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis();
    const store = fakeStore(vehicles);
    store.rideThroughAllowed = (id) => id !== "blocked";
    const walkFrom = await walkAccess(motis, v, O, 900, false);
    const walkTo = await walkAccess(motis, v, X, 900, true);
    const { direct } = await new RentalPlanner(store, motis, v).plan({
      from: O,
      to: X,
      ...(walkFrom ? { walkFrom } : {}),
      ...(walkTo ? { walkTo } : {}),
      pre: false,
      post: false,
      direct: true,
      preMaxS: 900,
      postMaxS: 900,
      directMaxS: 1200,
      time: new Date("2026-12-02T07:30:00Z"),
      arriveBy: false,
    });
    expect(direct.map((it) => it.legs.find((l) => l.rental)?.rental?.providerId)).toEqual([
      "first",
      "third",
      "fourth",
    ]);
    expect(v.calls.filter((c) => c === "route bicycle")).toHaveLength(4);
  });

  it("ignores the range of bikes without a motor (feeds report 0)", async () => {
    const bike = offset(O, 0, 60);
    const stop = { stopId: "s", name: "S", ...offset(O, 0, 2500), modes: ["TRAM"] };
    const v = new FakeValhalla([bike, stop]);
    const motis = new FakeMotis([stop], () => ({ direct: [], itineraries: [] }));
    const human = pickup(bike, { maxRangeMeters: 0, formFactor: "BICYCLE" });
    human.rental = { ...human.rental, propulsionType: "HUMAN" };
    const planner = new RentalPlanner(fakeStore([human]), motis.asMotis(), v);
    const walk = await walkAccess(motis.asMotis(), v, O, 900, false);
    const trip = await planner.plan({
      from: O,
      to: offset(O, 9000, 0),
      ...(walk ? { walkFrom: walk } : {}),
      pre: true,
      post: false,
      direct: false,
      preMaxS: 900,
      postMaxS: 900,
      directMaxS: 1200,
      time: new Date(),
      arriveBy: false,
    });
    expect(trip.start?.offsets).toHaveLength(1);
  });
});

describe("no-ride zones", () => {
  it("leave out a ride that would cross one", async () => {
    const scooter = offset(O, 0, 60);
    const stop = { stopId: "s", name: "S", ...offset(O, 0, 2500), modes: ["TRAM"] };
    const v = new FakeValhalla([scooter, stop]);
    const motis = new FakeMotis([stop], () => ({ direct: [], itineraries: [] }));
    const zone = offset(O, 0, 1200); // on the straight ride
    const planner = new RentalPlanner(
      fakeStore([pickup(scooter)], [], [], [zone]),
      motis.asMotis(),
      v,
    );
    const walk = await walkAccess(motis.asMotis(), v, O, 900, false);
    const trip = await planner.plan({
      from: O,
      to: offset(O, 9000, 0),
      ...(walk ? { walkFrom: walk } : {}),
      pre: true,
      post: false,
      direct: false,
      preMaxS: 900,
      postMaxS: 900,
      directMaxS: 1200,
      time: new Date(),
      arriveBy: false,
    });
    expect(trip.start).toBeUndefined();
  });
});

describe("worthRiding", () => {
  it("only when the ride beats walking it, unlocking and returning included", async () => {
    const { worthRiding } = await import("../src/rental.ts");
    expect(worthRiding({ timeS: 4, distM: 16 }, 1.2)).toBe(false);
    expect(worthRiding({ timeS: 31, distM: 100 }, 1.2)).toBe(false);
    expect(worthRiding({ timeS: 72, distM: 300 }, 1.2)).toBe(true);
  });
});
