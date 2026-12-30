import { afterEach, describe, expect, it, vi } from "vitest";
import { walkAccess } from "../src/access.ts";
import { packFeed } from "../src/gbfs/packed.ts";
import { GbfsStore, type GbfsView } from "../src/gbfs/store.ts";
import type { ParsedFeed, Pickup, ReturnStation, VehicleType } from "../src/gbfs/types.ts";
import { distanceM, type LatLon } from "../src/geo.ts";
import { streetLeg } from "../src/plan.ts";
import { choosePickups, RentalPlanner, SWITCH_S } from "../src/rental.ts";
import { ExpansionTree } from "../src/tree.ts";
import {
  compactFromGeoJson,
  FakeMotis,
  FakeValhalla,
  inPieces,
  offset,
  starGeoJson,
} from "./fakes.ts";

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

/** What the planner asks the systems near its ends, over fixed lists. */
function fakeStore(
  pickups: Pickup[],
  stations: ReturnStation[] = [],
  noParking: LatLon[] = [],
  noRide: LatLon[] = [],
): { freshen: () => Promise<void>; near: () => Promise<GbfsView> } {
  const view = {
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
    endRulesKey: (feedId: string, typeId: string) => `${feedId} ${typeId}`,
    rideThroughAllowed: (_f: string, _t: string, lat: number, lon: number) =>
      !noRide.some((z) => distanceM(z, { lat, lon }) < 100),
  } as unknown as GbfsView;
  return { freshen: async () => {}, near: async () => view };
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

  it("counts the way inside the station, as the walk to it does", async () => {
    const scooter = offset(O, 0, 60);
    const stop = { stopId: "s", name: "S", ...offset(O, 0, 2500), modes: ["SUBWAY"] };
    // on the way to the platform, 150 m before it
    const exits = new Map([["s", [{ ...offset(O, 0, 2350), in: 160, out: 130 }]]]);
    const input = {
      from: O,
      to: O,
      preMaxS: 1200,
      postMaxS: 1200,
      directMaxS: 1200,
      direct: false,
      time: new Date("2026-12-02T07:30:00Z"),
      arriveBy: false,
    };
    const leg = {
      mode: "BIKE",
      duration: 600,
      startTime: "2026-12-02T07:30:00Z",
      endTime: "2026-12-02T07:40:00Z",
      scheduledStartTime: "2026-12-02T07:30:00Z",
      scheduledEndTime: "2026-12-02T07:40:00Z",
      realTime: false,
      legGeometry: { points: "", precision: 6, length: 0 },
    };
    const S = { name: "S", stopId: "s", lat: stop.lat, lon: stop.lon };
    const X = { name: "X", lat: O.lat, lon: O.lon };
    const motis = new FakeMotis([stop], () => ({ direct: [], itineraries: [] })).asMotis();
    const sides = async (vehicle: LatLon, e?: typeof exits) => {
      const v = new FakeValhalla([scooter, stop, vehicle, O]);
      const walk = (reverse: boolean) =>
        walkAccess(motis, v, O, 900, reverse, undefined, "pedestrian", e);
      const planner = () => new RentalPlanner(fakeStore([pickup(vehicle)]), motis, v);
      const walkFrom = await walk(false);
      const walkTo = await walk(true);
      if (!walkFrom || !walkTo) throw new Error("no walks");
      const { start } = await planner().plan({ ...input, walkFrom, pre: true, post: false });
      const { dest } = await planner().plan({ ...input, walkTo, pre: false, post: true });
      return { start, dest };
    };
    const before = await sides(scooter);
    const { start } = await sides(scooter, exits);
    const minutes = (side?: typeof start) => (side?.offsets[0]?.duration ?? Number.NaN) / 60;
    // the scooter goes to the exit, not on to the platform
    const inside = 160 - 150 / 4.2;
    expect(minutes(start) - minutes(before.start)).toBe(Math.round(inside / 60));
    const legs = await start?.legsFor({ ...leg, from: X, to: S });
    expect(legs?.map((l) => [l.mode, l.duration]).at(-1)).toEqual(["WALK", Math.round(inside)]);

    // a scooter at the stop, for the ride from there
    const parked = offset(stop, 0, 30);
    const { dest } = await sides(parked, exits);
    const out = await dest?.legsFor({ ...leg, from: S, to: X });
    expect(minutes(dest)).toBeGreaterThan(minutes((await sides(parked)).dest));
    expect(out?.[0]?.mode).toBe("WALK");
    expect(out?.[0]?.duration).toBeCloseTo(130 + 180 / 1.2, -1);
  });

  it("start side: returns the bike on the side where the station has its exit", async () => {
    const bike = offset(O, 0, 12);
    const stop = { stopId: "s", name: "S", ...offset(O, 0, 1200), modes: ["SUBWAY"] };
    const dock = (stationId: string, m: number): ReturnStation => ({
      feedId: "dott",
      stationId,
      name: stationId,
      ...offset(O, 0, m),
      distanceM: 0,
    });
    const docks = [dock("before the stop", 1050), dock("at the exit", 1320)];
    const v = new FakeValhalla([bike, stop, ...docks]);
    const motis = new FakeMotis([stop], () => ({ direct: [], itineraries: [] })).asMotis();
    const exits = new Map([["s", [{ ...offset(O, 0, 1300), in: 90, out: 90 }]]]);
    const walkFrom = await walkAccess(motis, v, O, 900, false, undefined, "pedestrian", exits);
    const store = fakeStore([pickup(bike, { returnConstraint: "ANY_STATION" })], docks);
    const { start } = await new RentalPlanner(store, motis, v).plan({
      from: O,
      to: offset(O, 9000, 0),
      ...(walkFrom ? { walkFrom } : {}),
      pre: true,
      post: false,
      direct: false,
      preMaxS: 1200,
      postMaxS: 900,
      directMaxS: 1200,
      time: new Date("2026-12-02T07:30:00Z"),
      arriveBy: false,
    });
    const time = "2026-12-02T07:30:00Z";
    const legs = await start?.legsFor({
      mode: "BIKE",
      from: { name: "START", ...O },
      to: { name: "S", stopId: "s", lat: stop.lat, lon: stop.lon },
      duration: 600,
      startTime: time,
      endTime: time,
      scheduledStartTime: time,
      scheduledEndTime: time,
      realTime: false,
      legGeometry: { points: "", precision: 6, length: 0 },
    });
    expect(legs?.find((l) => l.mode === "RENTAL")?.to.name).toBe("at the exit");
  });

  it.each([
    // the station is of no use to the stop 150 m before it, but to the one 610 m after it
    { stationM: 250, stopsM: [100, 860], found: { stopId: "860", duration: 660 } },
    // right at the limit of 500 m, which two ways to measure see differently
    { stationM: 750, stopsM: [1250.25], found: { stopId: "1250.25", duration: 720 } },
  ])("start side: a stop far from its return station ($stationM m)", async (far) => {
    const bike = offset(O, 0, 12);
    const station: ReturnStation = {
      feedId: "dott",
      stationId: "dock",
      name: "Dock",
      ...offset(O, 0, far.stationM),
      distanceM: 0,
    };
    const stops = far.stopsM.map((m) => ({ stopId: `${m}`, name: "S", ...offset(O, 0, m) }));
    const v = new FakeValhalla([bike, station, ...stops]);
    const motis = new FakeMotis(stops, () => ({ direct: [], itineraries: [] })).asMotis();
    const walkFrom = await walkAccess(motis, v, O, 900, false);
    const store = fakeStore([pickup(bike, { returnConstraint: "ANY_STATION" })], [station]);
    const { start } = await new RentalPlanner(store, motis, v).plan({
      from: O,
      to: offset(O, 9000, 0),
      ...(walkFrom ? { walkFrom } : {}),
      pre: true,
      post: false,
      direct: false,
      preMaxS: 900,
      postMaxS: 900,
      directMaxS: 1200,
      time: new Date("2026-12-02T07:30:00Z"),
      arriveBy: false,
    });
    expect(start?.offsets).toEqual([{ ...far.found, mode: "BIKE" }]);
  });

  /** The stops of the start side, with a scooter operator's vehicles and return stations. */
  const startStops = async (o: {
    v: FakeValhalla;
    vehicles: Pickup[];
    stations?: ReturnStation[];
    stops: { stopId: string; name: string; lat: number; lon: number }[];
    direct?: boolean;
  }) => {
    const motis = new FakeMotis(o.stops, () => ({ direct: [], itineraries: [] })).asMotis();
    const walkFrom = await walkAccess(motis, o.v, O, o.direct ? 1200 : 900, false);
    const { start } = await new RentalPlanner(fakeStore(o.vehicles, o.stations), motis, o.v).plan({
      from: O,
      to: offset(O, 9000, 0),
      ...(walkFrom ? { walkFrom } : {}),
      pre: true,
      post: false,
      direct: o.direct ?? false,
      preMaxS: 900,
      postMaxS: 900,
      directMaxS: 1200,
      time: new Date("2026-12-02T07:30:00Z"),
      arriveBy: false,
    });
    return (start?.offsets ?? []).map((s) => s.stopId);
  };

  it("start side: looks as far for vehicles whether direct trips are asked for too or not", async () => {
    // The third scooter has the range to the stop. The fourth is farther away than one looks for
    // the way to a stop, but quicker to walk to, and would take its place.
    const third = offset(O, 0, 930);
    const fourth = offset(O, 40, 944);
    const empty = { maxRangeMeters: 1 };
    const vehicles = [
      pickup(offset(O, 0, 100), empty),
      pickup(offset(O, 0, 120), empty),
      pickup(third),
      pickup(fourth, empty),
    ];
    const stop = { stopId: "s", name: "S", ...offset(O, 0, 1190) };
    const v = new FakeValhalla([...vehicles, stop]);
    const real = v.expansion.bind(v);
    vi.spyOn(v, "expansion").mockImplementation(async (at, costing, maxS, reverse) => {
      if (costing !== "pedestrian") return real(at, costing, maxS, reverse);
      const slow = starGeoJson(at, [...vehicles.slice(0, 3), stop], 1.2).features;
      const [quick] = starGeoJson(at, [fourth], distanceM(O, fourth) / 765).features;
      if (!quick) throw new Error("a street");
      quick.properties.edge_id = 1;
      const features = [...slow, quick];
      return new ExpansionTree(compactFromGeoJson({ features }), at, reverse ?? false, 1.2);
    });
    expect(await startStops({ v, vehicles, stops: [stop] })).toEqual(["s"]);
    expect(await startStops({ v, vehicles, stops: [stop], direct: true })).toEqual(["s"]);
  });

  it("start side: walks on from the 16 stations reached first, of use or not", async () => {
    const at = (m: number, i: number) =>
      offset(O, m * Math.cos((i * Math.PI) / 8), m * Math.sin((i * Math.PI) / 8));
    // the first one is of no use: walking to the stop near it is quicker
    const spots = [
      offset(O, 0, 250),
      ...Array.from({ length: 16 }, (_, i) => at(2000 + 20 * i, i)),
    ];
    const stops = [
      offset(O, 0, 100),
      ...Array.from({ length: 16 }, (_, i) => at(2150 + 20 * i, i)),
    ];
    const bike = offset(O, 0, 12);
    const found = await startStops({
      v: new FakeValhalla([bike, ...spots, ...stops]),
      vehicles: [pickup(bike, { returnConstraint: "ANY_STATION" })],
      stations: spots.map((p, i) => ({
        ...{ feedId: "dott", stationId: `${i}`, name: "Dock", distanceM: 0 },
        ...p,
      })),
      stops: stops.map((p, i) => ({ stopId: `${i}`, name: "S", ...p })),
    });
    expect(found.map(Number).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 15 }, (_, i) => i + 1),
    );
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
    (await store.near()).rideThroughAllowed = (id) => id !== "blocked";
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

  it("direct: takes vehicles as near as each other in the order of its own search", async () => {
    // The order of vehicles that are equally far depends on how far one looks. The way to a stop
    // looks farther here, and the direct trip has two candidates per operator.
    const X = offset(O, 0, -1000);
    const [first, west, east] = [offset(O, 20, 0), offset(O, 0, -300), offset(O, 0, 300)];
    const v = new FakeValhalla([first, west, east, X, O]);
    const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis();
    const empty = { maxRangeMeters: 1 };
    const store = fakeStore([]);
    (await store.near()).pickupsNear = (_lat, _lon, r) => {
      const sides = [pickup(west), pickup(east, empty)];
      return [pickup(first, empty), ...(r > 700 ? sides.reverse() : sides)];
    };
    const walkFrom = await walkAccess(motis, v, O, 900, false);
    const walkTo = await walkAccess(motis, v, X, 900, true);
    const plan = async (pre: boolean) => {
      const { direct } = await new RentalPlanner(store, motis, v).plan({
        from: O,
        to: X,
        ...(walkFrom ? { walkFrom } : {}),
        ...(walkTo ? { walkTo } : {}),
        pre,
        post: false,
        direct: true,
        preMaxS: 900,
        postMaxS: 900,
        directMaxS: 580,
        time: new Date("2026-12-02T07:30:00Z"),
        arriveBy: false,
      });
      return direct.length;
    };
    expect([await plan(false), await plan(true)]).toEqual([1, 1]);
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

describe("replanning after the duration preview", () => {
  const pick = offset(O, 0, 60);
  const stop = { stopId: "s", name: "S", ...offset(O, 0, 2500) };
  const time = new Date("2026-12-02T07:30:00Z");
  const type: VehicleType = {
    id: "t",
    name: "Scooter",
    formFactor: "SCOOTER_STANDING",
    propulsionType: "ELECTRIC",
    returnConstraint: "NONE",
  };
  const vehicle = {
    id: "v",
    vehicleTypeId: type.id,
    ...pick,
    isReserved: false,
    isDisabled: false,
  };
  const feed: ParsedFeed = {
    vehicleStatusAt: 0,
    vehicleStatus: [vehicle],
    vehicleTypes: [type],
  };
  const input = {
    from: O,
    to: offset(O, 9000, 0),
    pre: true,
    post: false,
    direct: false,
    preMaxS: 900,
    postMaxS: 900,
    directMaxS: 1200,
    time,
    arriveBy: false,
  };
  const leg = streetLeg("BIKE", { ...O, name: "START" }, stop, time.getTime(), 720, 2500, []);

  it("uses today's vehicle, range, operator, end and through rules even at unchanged coordinates", async () => {
    let now = 0;
    const store = new GbfsStore({ now: () => now });
    const v = new FakeValhalla([pick, stop]);
    const motis = new FakeMotis([stop], () => ({ direct: [], itineraries: [] })).asMotis();
    const planner = new RentalPlanner(store, motis, v);
    const walkFrom = await walkAccess(motis, v, O, 900, false);
    const start = async () => (await planner.plan({ ...input, walkFrom })).start;
    const update = (patch: ParsedFeed) => store.update("second", packFeed({ ...feed, ...patch }));
    store.update("first", packFeed(feed));
    const preview = await start();
    expect(preview?.offsets).toHaveLength(1);
    store.update("first", packFeed({ ...feed, vehicleStatus: [] }));
    update({
      vehicleStatus: [{ ...vehicle, id: "v2", rentalUris: { web: "https://example.com/new" } }],
    });
    const full = await start();
    expect(full?.offsets).toEqual(preview?.offsets);
    const ride = (await full?.legsFor(leg))?.find((l) => l.mode === "RENTAL");
    expect(ride?.rental).toMatchObject({
      providerId: "second",
      rentalUriWeb: "https://example.com/new",
    });
    update({ vehicleStatus: [{ ...vehicle, currentRangeMeters: 1000 }] });
    expect(await start()).toBeUndefined();
    update({ vehicleStatus: [{ ...vehicle, isReserved: true }] });
    expect(await start()).toBeUndefined();
    update({
      geofencingZones: {
        zones: [],
        globalRules: [
          {
            vehicleTypeIds: [],
            rideStartAllowed: true,
            rideThroughAllowed: true,
            rideEndAllowed: false,
          },
        ],
      },
    });
    expect(await start()).toBeUndefined();
    update({ geofencingZones: { zones: [], globalRules: [] } });
    store.setError("second", "publisher offline");
    now = 890_000; // still the last good status
    expect((await start())?.offsets).toEqual(preview?.offsets);
    now++;
    expect(await start()).toBeUndefined();
    expect(v.calls).toEqual(["expansion pedestrian fwd", "expansion bicycle fwd"]);
  });

  it("reuses the walk from the dock but still needs a free, fresh dock of the right type", async () => {
    let now = 0;
    const store = new GbfsStore({ now: () => now });
    const dock = { id: "dock", name: "Dock", isVirtual: false, ...offset(stop, 0, -100) };
    const v = new FakeValhalla([pick, dock, stop]);
    const motis = new FakeMotis([stop], () => ({ direct: [], itineraries: [] })).asMotis();
    const planner = new RentalPlanner(store, motis, v);
    const walkFrom = await walkAccess(motis, v, O, 900, false);
    const start = async () => (await planner.plan({ ...input, walkFrom })).start;
    const docks = (count: number) =>
      store.update(
        "bike",
        packFeed({
          ...feed,
          vehicleTypes: [{ ...type, returnConstraint: "ANY_STATION" }],
          stationInformation: [dock],
          stationStatusAt: 0,
          stationStatus: [
            {
              id: dock.id,
              numVehiclesAvailable: 0,
              isInstalled: true,
              isRenting: false,
              isReturning: true,
              vehicleDocksAvailable: [{ vehicleTypeIds: [type.id], count }],
            },
          ],
        }),
      );
    docks(1);
    const first = await (await start())?.legsFor(leg);
    expect(first?.map((l) => l.mode)).toEqual(["WALK", "RENTAL", "WALK"]);
    expect(await (await start())?.legsFor(leg)).toEqual(first);
    expect(v.calls).toEqual([
      "expansion pedestrian fwd",
      "expansion bicycle fwd",
      "expansion pedestrian fwd",
    ]);
    docks(0);
    expect(await start()).toBeUndefined();
    docks(1);
    now = 890_001; // the status is too old
    expect(await start()).toBeUndefined();
  });

  it("repeats destination rides and fence checks while reusing the exact public walk to the pickup", async () => {
    const X = offset(O, 0, -2300);
    const station = { ...offset(O, 0, 180), stopId: "t", name: "T" };
    const zones: LatLon[] = [];
    const v = new FakeValhalla([pick, station]);
    const motis = new FakeMotis([station], () => ({ direct: [], itineraries: [] })).asMotis();
    const planner = new RentalPlanner(fakeStore([pickup(pick)], [], [], zones), motis, v);
    const walkTo = await walkAccess(motis, v, X, 900, true);
    const dest = async () =>
      (await planner.plan({ ...input, walkTo, pre: false, post: true, to: X })).dest;
    const post = streetLeg("BIKE", station, { ...X, name: "END" }, time.getTime(), 720, 2500, []);
    const first = await (await dest())?.legsFor(post);
    expect(first?.map((l) => l.mode)).toEqual(["WALK", "RENTAL"]);
    expect(await (await dest())?.legsFor(post)).toEqual(first);
    zones.push(offset(O, 0, -1000));
    expect(await dest()).toBeUndefined();
    expect(v.calls).toEqual([
      "expansion pedestrian rev",
      "expansion bicycle rev",
      "expansion pedestrian rev",
      "expansion bicycle rev",
      "expansion bicycle rev",
    ]);
  });
});

describe("the work for a city full of vehicles", () => {
  const time = new Date("2026-12-02T07:30:00Z");
  const X = O;
  const around = (r: number, deg: number) =>
    offset(X, r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180));
  /** 40 stops 2 km around X, and 20 scooters of each fleet within 400 m of every one of them. */
  const stops = Array.from({ length: 40 }, (_, i) => ({
    stopId: `s${i}`,
    name: `S${i}`,
    ...around(2000, i * 9),
  }));
  const scooters = (fleets: number) =>
    stops.flatMap((s) =>
      Array.from({ length: 20 }, (_, i) =>
        Array.from({ length: fleets }, (_, f) =>
          pickup(offset(s, 0, 20 * (i + 1)), { feedId: `f${f}` }),
        ),
      ).flat(),
    );
  const input = {
    from: offset(X, 9000, 0),
    to: X,
    pre: false,
    post: true,
    direct: false,
    preMaxS: 900,
    postMaxS: 900,
    directMaxS: 1200,
    time,
    arriveBy: false,
  };
  const legFrom = (stop: (typeof stops)[number], at: string) =>
    streetLeg("BIKE", { ...stop }, { ...X, name: "END" }, Date.parse(at), 720, 2000, []);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The way from the stops to `x` with these vehicles, on a star of streets to `points`. */
  const toX = async (
    vehicles: Pickup[],
    near: typeof stops,
    points: LatLon[],
    o: {
      v?: FakeValhalla;
      x?: LatLon;
      noRideFor?: string;
      store?: ReturnType<typeof fakeStore>;
      maxS?: number;
    } = {},
  ) => {
    const { v = new FakeValhalla(points), x = X, store = fakeStore(vehicles) } = o;
    if (o.noRideFor) (await store.near()).rideThroughAllowed = (id) => id !== o.noRideFor;
    const motis = new FakeMotis(near, () => ({ direct: [], itineraries: [] })).asMotis();
    const walkTo = await walkAccess(motis, v, x, 900, true);
    return new RentalPlanner(store, motis, v).plan({
      ...{ ...input, to: x, postMaxS: o.maxS ?? 900 },
      ...(walkTo && { walkTo }),
    });
  };

  const planned = async (fleets: number) => {
    const vehicles = scooters(fleets);
    const v = new FakeValhalla([X, ...stops, ...vehicles.filter((p) => p.feedId === "f0")]);
    v.streetM = 50;
    const motis = new FakeMotis(stops, () => ({ direct: [], itineraries: [] })).asMotis();
    const walkTo = await walkAccess(motis, v, X, 900, true);
    const expansion = vi.spyOn(v, "expansion");
    const lookups = vi.spyOn(ExpansionTree.prototype, "snap");
    const { dest } = await new RentalPlanner(fakeStore(vehicles), motis, v).plan({
      ...input,
      ...(walkTo ? { walkTo } : {}),
    });
    const walks = expansion.mock.calls.filter((c) => c[1] === "pedestrian");
    const work = { vehicles: vehicles.length, walks, rides: lookups.mock.calls.length };
    vi.restoreAllMocks();
    return { ...work, trees: expansion.mock.calls.length, dest, v };
  };

  // Building trees with 50 m streets to 800 scooter locations can take over 5 s under load.
  it("looks up the ride of few vehicles, and walks no farther than counts", {
    timeout: 60_000,
  }, async () => {
    const { dest, vehicles, rides, walks } = await planned(1);
    const toScooter = 20 / 1.2 + 2 * SWITCH_S;
    expect(dest?.offsets).toHaveLength(40);
    for (const o of dest?.offsets ?? []) {
      expect(o.duration).toBeGreaterThanOrEqual(Math.ceil((toScooter + 1950 / 4.2) / 60) * 60);
      expect(o.duration).toBeLessThanOrEqual(Math.ceil((toScooter + 2050 / 4.2) / 60) * 60);
    }
    expect(vehicles).toBe(800);
    expect(rides).toBeLessThan(vehicles / 2);
    // 15 min less some 8 min on the scooter and a minute to unlock and return it
    for (const [, , maxS] of walks) expect(maxS).toBeLessThan(400);
  });

  it("needs no more trees for five fleets on the same corners than for one", {
    timeout: 60_000,
  }, async () => {
    const [one, five] = [await planned(1), await planned(5)];
    expect(five.dest?.offsets).toEqual(one.dest?.offsets);
    expect(five.walks.length).toBe(one.walks.length);
    expect(five.rides).toBe(one.rides);
    expect(five.v.calls.length).toBe(one.v.calls.length);
  });

  it("routes a walk to a vehicle beyond the exact trees once, not for every departure", {
    timeout: 60_000,
  }, async () => {
    const { dest, v } = await planned(1);
    // (32 of the 40 vehicles get a tree)
    const routes = () => v.calls.filter((c) => c === "route pedestrian").length;
    for (const at of ["2026-12-02T08:00:00Z", "2026-12-02T08:10:00Z", "2026-12-02T08:20:00Z"])
      for (const stop of stops) expect(await dest?.legsFor(legFrom(stop, at))).toHaveLength(2);
    expect(routes()).toBe(8);
  });

  it("asks the long tree where the small one doesn't reach a stop at all", async () => {
    // (the stop is on a street whose end is too far away for the small tree)
    const stop = { stopId: "s", name: "S", ...offset(X, 0, 2150) };
    const scooter = offset(X, 0, 2000);
    const { dest } = await toX([pickup(scooter)], [stop], [X, scooter, offset(X, 0, 2600)]);
    const totalS = 150 / 1.2 + 2 * SWITCH_S + 2000 / 4.2;
    expect(dest?.offsets).toEqual([
      { stopId: "s", duration: Math.ceil(totalS / 60) * 60, mode: "BIKE" },
    ]);
  });

  it("keeps the estimates of all stops of a vehicle whose long tree fails", async () => {
    const scooter = offset(X, 0, 2000);
    const a = { stopId: "a", name: "A", ...offset(scooter, 150, 0) };
    const b = { stopId: "b", name: "B", ...offset(scooter, 0, 100) };
    const v = new FakeValhalla([X, scooter, a, b]);
    const real = v.expansion.bind(v);
    let walks = 0;
    vi.spyOn(v, "expansion").mockImplementation(async (...args) => {
      const [origin, costing, , reverse] = args;
      if (costing !== "pedestrian" || distanceM(origin, scooter) > 1) return real(...args);
      if (walks++) throw new Error("no tree");
      // the small tree has no street to A, and only a slow one to B: 405 s
      const slow = starGeoJson(origin, [b], distanceM(origin, b) / 405);
      return new ExpansionTree(compactFromGeoJson(slow), origin, reverse ?? false, 1.2);
    });
    const { dest } = await toX([pickup(scooter)], [a, b], [], { v });
    expect(walks).toBe(2);
    const estimate = (m: number) =>
      Math.ceil(((m * 1.4) / 1.2 + 2 * SWITCH_S + 2000 / 4.2) / 60) * 60;
    expect(dest?.offsets).toEqual([
      { stopId: "a", duration: estimate(150), mode: "BIKE" },
      { stopId: "b", duration: estimate(100), mode: "BIKE" },
    ]);
  });

  it("leaves out a ride that takes all of the time, though its vehicle is at the stop", async () => {
    const scooter = offset(X, 0, 2000);
    const stop = { stopId: "s", name: "S", ...scooter };
    const v = new FakeValhalla([X, scooter]);
    v.streetM = 50;
    const real = v.expansion.bind(v);
    vi.spyOn(v, "expansion").mockImplementation(async (...args) => {
      const [origin, costing, , reverse] = args;
      if (costing !== "bicycle") return real(...args);
      // (a quicker way elsewhere, as far: the distance alone doesn't rule the ride out)
      const ways = starGeoJson(origin, [scooter, offset(X, 0, -2100)], 4);
      const [, quicker] = ways.features;
      if (quicker?.properties) quicker.properties.duration = 300;
      return new ExpansionTree(compactFromGeoJson(ways), origin, reverse ?? false, 1.2);
    });
    const offsets = async (maxS: number) =>
      (await toX([pickup(scooter)], [stop], [], { v, maxS })).dest?.offsets;
    const snap = vi.spyOn(ExpansionTree.prototype, "snap");
    expect(await offsets(900)).toHaveLength(1);
    // (exactly as long as the ride is in the tree)
    const rideS = Math.max(...snap.mock.results.map((r) => r.value?.timeS ?? 0));
    expect(rideS).toBeCloseTo(500, 0);
    expect(await offsets(rideS + 2 * SWITCH_S)).toBeUndefined();
    expect(await offsets(rideS + 2 * SWITCH_S + 0.1)).toHaveLength(1);
  });

  it("takes the first of two vehicles that take as long, not the one that looked quicker", async () => {
    // Both rides take 500 s, but the one from nearer X crosses a zone where riding isn't allowed.
    // (binary fractions of a degree: both are exactly as far from the stop, which is on a border
    // of the planner's grid, so that the farther one is listed first)
    const border = Math.round((2033 * 500 * 4096) / 110_574) / 4096;
    const at = (n: number, e: number) => ({ lat: 48.75 + n / 4096, lon: border + e / 4096 });
    const [end, near, far] = [at(0, 40), at(64, 1), at(64, -1)];
    const stop = { stopId: "s", name: "S", ...at(64, 0) };
    const v = new FakeValhalla([end, near, far, stop]);
    vi.spyOn(v, "expansion").mockImplementation(async (origin, costing, _maxS, reverse) => {
      const ends = costing === "bicycle" ? [near, far] : [end, near, far, stop];
      const features = ends
        .filter((p) => distanceM(p, origin) > 0)
        .flatMap(
          (p) =>
            starGeoJson(origin, [p], costing === "bicycle" ? distanceM(origin, p) / 500 : 1.2)
              .features,
        );
      const network = inPieces({ features }, 50);
      return new ExpansionTree(compactFromGeoJson(network), origin, reverse ?? false, 1.2);
    });
    const vehicles = [pickup(far, { feedId: "far" }), pickup(near, { feedId: "near" })];
    const { dest } = await toX(vehicles, [stop], [], { v, x: end, noRideFor: "near" });
    expect(dest?.offsets).toEqual([{ stopId: "s", duration: 600, mode: "BIKE" }]);
  });

  it("asks for no stops where no ride from one is possible", async () => {
    // (a minute is too short for the way from a stop, but there is a direct trip)
    const from = offset(X, 0, 2000);
    const scooter = offset(from, 0, -60);
    const v = new FakeValhalla([X, from, scooter]);
    const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis();
    const walkFrom = await walkAccess(motis, v, from, 900, false);
    const walkTo = await walkAccess(motis, v, X, 900, true);
    const stopsNear = vi.spyOn(motis, "stopsNear").mockRejectedValue(new Error("no stops"));
    const { direct } = await new RentalPlanner(fakeStore([pickup(scooter)]), motis, v).plan({
      ...{ ...input, from, direct: true, postMaxS: 60 },
      ...(walkFrom ? { walkFrom } : {}),
      ...(walkTo ? { walkTo } : {}),
    });
    expect(direct).toHaveLength(1);
    expect(stopsNear).not.toHaveBeenCalled();
  });

  it("keeps the direct trip when the stops fail but no ride from one would be of use", async () => {
    const from = offset(X, 0, 2000);
    const scooter = offset(from, 0, -60);
    const plan = async (more: LatLon) => {
      const v = new FakeValhalla([X, from, scooter, more]);
      const motis = new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis();
      const walkFrom = await walkAccess(motis, v, from, 900, false);
      const walkTo = await walkAccess(motis, v, X, 900, true);
      const stopsNear = vi.spyOn(motis, "stopsNear").mockRejectedValue(new Error("no stops"));
      const planner = new RentalPlanner(fakeStore([pickup(scooter), pickup(more)]), motis, v);
      const { direct } = await planner.plan({
        ...{ ...input, from, direct: true, postMaxS: 150 },
        ...(walkFrom ? { walkFrom } : {}),
        ...(walkTo ? { walkTo } : {}),
      });
      expect(stopsNear).toHaveBeenCalled();
      return direct;
    };
    // (30 m are quicker on foot, 300 m aren't)
    expect(await plan(offset(X, 30, 0))).toHaveLength(1);
    await expect(plan(offset(X, 300, 0))).rejects.toThrow("no stops");
  });

  it("looks up each station once for all types that may be returned there", async () => {
    const stop = { stopId: "s", name: "S", ...offset(X, 0, 2000) };
    const docks = Array.from({ length: 40 }, (_, i) => around(50 + i, i * 9));
    const stations = docks.map((at, i) => ({
      ...{ feedId: "dott", stationId: `d${i}`, name: "Dock", distanceM: 0 },
      ...at,
    }));
    const lookups = async (types: number) => {
      const vehicles = Array.from({ length: types }, (_, i) =>
        pickup(offset(stop, 0, 20), { vehicleTypeId: `t${i}`, returnConstraint: "ANY_STATION" }),
      );
      const snap = vi.spyOn(ExpansionTree.prototype, "snap");
      const v = new FakeValhalla([X, ...docks, stop, offset(stop, 0, 20)]);
      const store = fakeStore(vehicles, stations);
      const { dest } = await toX(vehicles, [stop], [], { v, store });
      expect(dest?.offsets).toHaveLength(1);
      const n = snap.mock.calls.length;
      snap.mockRestore();
      return n;
    };
    expect(await lookups(5)).toBe(await lookups(1));
  });

  it("checks the corners around X once for all types with the same rules", async () => {
    const stop = { stopId: "s", name: "S", ...offset(X, 0, 2000) };
    const corners = Array.from({ length: 40 }, (_, i) => around(5 + i, i * 9));
    const checks = async (types: number) => {
      const vehicles = Array.from({ length: types }, (_, i) =>
        pickup(offset(stop, 0, 20), { vehicleTypeId: `t${i}` }),
      );
      const store = fakeStore(vehicles, [], [X]);
      const view = await store.near();
      view.endRulesKey = (feedId) => feedId;
      const canEndRide = vi.spyOn(view, "canEndRide");
      await toX(vehicles, [stop], [X, offset(stop, 0, 20), ...corners, around(120, 0)], { store });
      return canEndRide.mock.calls.length;
    };
    const one = await checks(1);
    expect(one).toBeGreaterThan(40);
    // (each type also asks for X itself)
    expect(await checks(6)).toBe(one + 5);
  });

  it("a plan that fails ends all of its work before the next one begins", async () => {
    const stop = { stopId: "s", name: "S", ...offset(X, 0, 2000) };
    const scooter = offset(stop, 0, 20);
    const from = offset(X, 9000, 0);
    const dock = offset(X, 0, -400);
    const v = new FakeValhalla([X, dock, stop, scooter, offset(from, 60, 0)]);
    const motis = new FakeMotis([stop], () => ({ direct: [], itineraries: [] })).asMotis();
    const [walkFrom, walkTo] = await Promise.all([
      walkAccess(motis, v, from, 900, false),
      walkAccess(motis, v, X, 900, true),
    ]);
    // (two rides are looked for, to X and to a station near it)
    const vehicles = [
      pickup(scooter),
      pickup(offset(from, 60, 0)),
      pickup(scooter, { vehicleTypeId: "bike", returnConstraint: "ANY_STATION" }),
    ];
    const near = [{ feedId: "dott", stationId: "dock", name: "Dock", distanceM: 0, ...dock }];
    const planner = new RentalPlanner(fakeStore(vehicles, near), motis, v, 1);
    const plan = { ...input, walkFrom, walkTo };
    let ride = () => {};
    const ridden = new Promise<void>((resolve) => {
      ride = resolve;
    });
    const real = v.expansion.bind(v);
    // the first ends when it is told to, the other one later
    let held = 0;
    const expansion = vi.spyOn(v, "expansion").mockImplementation(async (...args) => {
      if (held++) await ridden;
      else
        await new Promise((_, fail) => {
          const signal = (args as unknown[])[4] as AbortSignal | undefined;
          signal?.addEventListener("abort", fail);
        });
      return real(...args);
    });
    const stopsNear = vi.spyOn(motis, "stopsNear").mockRejectedValueOnce(new Error("no stops"));
    let over = false;
    const first = planner.plan({ ...plan, pre: true }).finally(() => {
      over = true;
    });
    first.catch(() => {});
    let began = false;
    let asked = 0;
    const second = planner.plan(plan, () => {
      began = true;
      asked = expansion.mock.calls.length;
      return true;
    });
    await vi.waitFor(() => {
      expect(expansion).toHaveBeenCalledTimes(2);
      expect(stopsNear).toHaveBeenCalled();
    });
    await new Promise(setImmediate);
    expect([over, began]).toEqual([false, false]);
    ride();
    await expect(first).rejects.toThrow("no stops");
    // the failed one asked for the rides, and for nothing after them
    expect((await second).dest?.offsets).toHaveLength(1);
    expect(asked).toBe(2);
  });

  it.each([
    { fenceM: 40, streetM: 0, locateM: 0 },
    // the long tree can't be had: the estimate stays, as for a stop without any tree
    { scooterM: 150, fenceM: 170, streetM: 0, locateM: 0, fails: true },
    // The nearest street is just so much nearer that the other one doesn't count, but not by the
    // distance that Valhalla's place on it gives.
    { fenceM: 35.052, streetM: 20.014, locateM: 20.126 },
  ])(
    "looks farther where a small tree ends before the street of a stop ($streetM m)",
    async (d) => {
      // The scooter is near the stop, but beyond a railway: the way there is 700 m long.
      const stop = { stopId: "s", name: "S", ...offset(X, 0, 2000) };
      const scooter = offset(stop, 0, -(d.scooterM ?? 60));
      const fence = offset(stop, 0, -d.fenceM);
      const v = new FakeValhalla([X, scooter]);
      const motis = new FakeMotis([stop], () => ({ direct: [], itineraries: [] })).asMotis();
      const walkTo = await walkAccess(motis, v, X, 900, true);
      const real = v.expansion.bind(v);
      vi.spyOn(v, "streetDistances").mockResolvedValue([d.locateM]);
      const budgets: number[] = [];
      vi.spyOn(v, "expansion").mockImplementation(async (at, costing, maxS, reverse) => {
        if (costing !== "pedestrian") return real(at, costing, maxS, reverse);
        budgets.push(maxS);
        if (d.fails && maxS > 800) throw new Error("too big");
        const [toFence] = starGeoJson(at, [fence], 1.2).features;
        const [round] = starGeoJson(
          offset(stop, 0, 70),
          [offset(stop, 0, d.streetM)],
          (70 - d.streetM) / 700,
        ).features;
        if (!toFence || !round) throw new Error("two streets");
        // (the way round goes on from the first street, and arrives from the other side)
        round.properties.pred_edge_id = toFence.properties.edge_id;
        round.properties.edge_id = 2;
        const features = [toFence, round].filter((f) => f.properties.duration <= maxS);
        return new ExpansionTree(compactFromGeoJson({ features }), at, reverse ?? false, 1.2);
      });
      const { dest } = await new RentalPlanner(fakeStore([pickup(scooter)]), motis, v).plan({
        ...input,
        ...(walkTo ? { walkTo } : {}),
      });
      expect(budgets).toHaveLength(2);
      expect(budgets[0]).toBeLessThan(500);
      expect(budgets[1]).toBeGreaterThan(800);
      expect(dest?.offsets.map((s) => s.stopId)).toEqual(d.fails ? ["s"] : undefined);
    },
  );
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
