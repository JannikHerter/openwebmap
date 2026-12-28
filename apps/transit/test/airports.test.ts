import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { streetLeg } from "../src/access.ts";
import { Airports, pointInside } from "../src/airports.ts";
import { GbfsStore } from "../src/gbfs/store.ts";
import { distanceM, type LatLon } from "../src/geo.ts";
import type { MotisPlan, MotisStop, PlanOffset } from "../src/motis.ts";
import { plan } from "../src/plan.ts";
import { RentalPlanner } from "../src/rental.ts";
import { type AppDeps, createApp } from "../src/server.ts";
import { FakeMotis, FakeValhalla, offset } from "./fakes.ts";

const O = { lat: 50, lon: 8 };
/** The airport: 4 km by 4 km, its middle 10 km north of the city. */
const MIDDLE = offset(O, 10_000, 0);

type Tags = Record<string, string>;
/** A rectangle around a point, as build-venues.sh writes it. */
function area(id: number, tags: Tags, at: LatLon, northM: number, eastM: number): string {
  const [a, b] = [offset(at, -northM / 2, -eastM / 2), offset(at, northM / 2, eastM / 2)];
  const ring = [
    [a.lon, a.lat],
    [b.lon, a.lat],
    [b.lon, b.lat],
    [a.lon, b.lat],
    [a.lon, a.lat],
  ];
  return JSON.stringify({
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [ring] },
    properties: { "@type": "way", "@id": id, ...tags },
  });
}
const airport = area(1, { aeroway: "aerodrome", name: "Airport" }, MIDDLE, 4000, 4000);
const terminal = (id: number, name: string, at: LatLon, sizeM: number) =>
  area(id, { aeroway: "terminal", name }, at, sizeM, sizeM);
const stopAt = (stopId: string, at: LatLon): MotisStop => ({
  stopId,
  name: stopId,
  ...at,
  modes: ["BUS"],
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "airports-"));
});
afterEach(() => rmSync(dir, { recursive: true }));

function load(...lines: string[]): Promise<Airports> {
  const file = join(dir, "venues.geojsonl");
  writeFileSync(file, `${lines.join("\n")}\n`);
  return Airports.load(file);
}

const names = (a: Airports, at = MIDDLE) => a.terminalsAt(at).map((t) => t.name);

describe("the point search has for an area", () => {
  it("is the middle of the widest part, halfway between the corners around the middle", () => {
    // a U: the corners next to its middle (5) are at 2 and 10, and both arms are 4 wide at 6
    const u = [
      [0, 0],
      [10, 0],
      [10, 10],
      [6, 10],
      [6, 2],
      [4, 2],
      [4, 10],
      [0, 10],
      [0, 0],
    ] as Array<[number, number]>;
    expect(pointInside([[u]])).toEqual({ lat: 6, lon: 2 });
  });
});

describe("an airport's terminals", () => {
  it("come largest first, without small ones, and piers last", async () => {
    const airports = await load(
      airport,
      terminal(2, "Terminal 2", offset(MIDDLE, 1000, 0), 200),
      terminal(3, "Terminal 1", offset(MIDDLE, 1000, 500), 250),
      terminal(4, "Pier A", offset(MIDDLE, 1000, 900), 300),
      terminal(5, "General Aviation Terminal", offset(MIDDLE, -1000, 0), 40),
      // a border object comes twice
      terminal(2, "Terminal 2", offset(MIDDLE, 1000, 0), 200),
      area(6, { shop: "mall" }, MIDDLE, 100, 100),
      '{"aeroway": not JSON',
    );
    expect(airports.size).toBe(1);
    expect(names(airports)).toEqual(["Terminal 1", "Terminal 2", "Pier A"]);
  });

  it("can lie just outside its outline, but not far away", async () => {
    const airports = await load(
      airport,
      terminal(2, "Beside", offset(MIDDLE, 2200, 0), 200),
      terminal(3, "Elsewhere", offset(MIDDLE, 4000, 0), 200),
    );
    expect(names(airports)).toEqual(["Beside"]);
  });

  it("are only for the airport's own point, not for a pin elsewhere in it", async () => {
    const airports = await load(airport, terminal(2, "T", offset(MIDDLE, 1000, 0), 200));
    expect(names(airports, offset(MIDDLE, 0, 10))).toEqual(["T"]);
    expect(names(airports, offset(MIDDLE, 0, 60))).toEqual([]);
  });

  it("are none without the outlines", async () => {
    expect((await Airports.load(join(dir, "missing"))).size).toBe(0);
  });
});

describe("a terminal's door", () => {
  const at = offset(MIDDLE, 1000, 0);
  const north = stopAt("north", offset(at, 200, 0));
  const deps = (stops: MotisStop[]) => ({
    motis: new FakeMotis(stops, () => ({ direct: [], itineraries: [] })).asMotis(),
    valhalla: new FakeValhalla(stops),
  });

  it("is on the side of its stops, looked up once", async () => {
    const airports = await load(airport, terminal(2, "T", at, 200));
    const d = deps([north]);
    const [door] = (await airports.doorsAt(d, MIDDLE)) ?? [];
    expect(door?.name).toBe("T");
    expect(distanceM(door as LatLon, offset(at, 100, 0))).toBeLessThan(2);
    const asked = d.valhalla.calls.length;
    await airports.doorsAt(d, MIDDLE);
    expect(d.valhalla.calls).toHaveLength(asked);
  });

  it("isn't on a side with no way to the stops", async () => {
    const airports = await load(airport, terminal(2, "T", at, 200));
    const d = deps([north]);
    const { expansion } = d.valhalla;
    // the wall by the stops is behind security: no way out within the time
    vi.spyOn(d.valhalla, "expansion").mockImplementation((p, costing, maxS, reverse) =>
      expansion.call(d.valhalla, p, costing, p.lat > offset(at, 50, 0).lat ? 1 : maxS, reverse),
    );
    const [door] = (await airports.doorsAt(d, MIDDLE)) ?? [];
    expect(distanceM(door as LatLon, at)).toBeLessThan(2);
  });

  it("comes later for a terminal without a stop at the building", async () => {
    const old = offset(MIDDLE, -1000, 0);
    const airports = await load(
      airport,
      terminal(2, "Old", old, 300),
      terminal(3, "New", at, 200),
      terminal(4, "Unserved", offset(MIDDLE, 0, 1900), 200),
    );
    const doors = await airports.doorsAt(deps([north, stopAt("s", offset(old, -700, 0))]), MIDDLE);
    expect(doors?.slice(0, 2).map((d) => d.name)).toEqual(["New", "Old"]);
  });

  it("looks at stops farther away when no way leads to those at the building", async () => {
    const airports = await load(airport, terminal(2, "T", at, 200));
    const far = stopAt("far", offset(at, -600, 0));
    const d = deps([far]);
    // (its walking trees only lead to `far`)
    d.motis = new FakeMotis([north, far], () => ({ direct: [], itineraries: [] })).asMotis();
    const [door] = (await airports.doorsAt(d, MIDDLE)) ?? [];
    expect(distanceM(door as LatLon, offset(at, -100, 0))).toBeLessThan(2);
  });

  it("is asked for again after an error", async () => {
    const airports = await load(airport, terminal(2, "T", at, 200));
    const d = deps([north]);
    vi.spyOn(d.valhalla, "expansion").mockRejectedValueOnce(new Error("down"));
    await expect(airports.doorsAt(d, MIDDLE)).rejects.toThrow("down");
    expect(await airports.doorsAt(d, MIDDLE)).toHaveLength(1);
  });
});

describe("a plan with an airport", () => {
  const T1 = offset(MIDDLE, 1500, 0);
  const T2 = offset(MIDDLE, -1500, 0);
  const city = stopAt("city", offset(O, 100, 0));
  const at1 = stopAt("t1", offset(T1, 200, 0));
  const at2 = stopAt("t2", offset(T2, -200, 0));

  /** Trips by bus between the first stops of both sides, if `runs`. */
  const answer =
    (runs: (from: string, to: string) => boolean) =>
    (from: PlanOffset[], to: PlanOffset[]): MotisPlan => {
      const [a, b] = [from[0] as PlanOffset, to[0] as PlanOffset];
      if (!runs(a.stopId, b.stopId)) return { direct: [], itineraries: [] };
      const start = Date.parse("2026-12-02T08:00:00Z");
      let t = start;
      const leg = (mode: string, f: object, g: object, durationS: number) => {
        const startTime = new Date(t).toISOString();
        t += durationS * 1000;
        const endTime = new Date(t).toISOString();
        return {
          mode,
          from: { name: "", lat: 0, lon: 0, ...f },
          to: { name: "", lat: 0, lon: 0, ...g },
          duration: durationS,
          startTime,
          endTime,
          scheduledStartTime: startTime,
          scheduledEndTime: endTime,
          realTime: false,
          legGeometry: { points: "", precision: 6, length: 0 },
        };
      };
      const legs = [
        leg("WALK", { name: "START" }, { name: "A", stopId: a.stopId }, a.duration),
        leg("BUS", { name: "A", stopId: a.stopId }, { name: "B", stopId: b.stopId }, 900),
        leg("WALK", { name: "B", stopId: b.stopId }, { name: "END" }, b.duration),
      ];
      const [startTime, endTime] = [start, t].map((ms) => new Date(ms).toISOString());
      return {
        direct: [],
        itineraries: [
          {
            duration: (t - start) / 1000,
            startTime: startTime as string,
            endTime: endTime as string,
            transfers: 0,
            legs,
          },
        ],
      };
    };

  async function setup(
    runs: (from: string, to: string) => boolean = () => true,
    more: { stops?: MotisStop[]; outlines?: string[] } = {},
  ) {
    const stops = [city, at1, at2, ...(more.stops ?? [])];
    const motis = new FakeMotis(stops, answer(runs));
    const airports = await load(
      airport,
      terminal(2, "Terminal 1", T1, 300),
      terminal(3, "Terminal 2", T2, 200),
      ...(more.outlines ?? []),
    );
    const valhalla = new FakeValhalla(stops);
    const deps: AppDeps & { valhalla: FakeValhalla } = {
      motis: motis.asMotis(),
      valhalla,
      airports,
      maxPrePostS: 1800,
      maxDirectS: 7200,
    };
    const ask = (from: LatLon, to: LatLon, more = {}) =>
      plan(
        deps,
        new URLSearchParams({
          fromPlace: `${from.lat},${from.lon}`,
          toPlace: `${to.lat},${to.lon}`,
          time: "2026-12-02T07:30:00Z",
          numItineraries: "1",
          ...more,
        }),
      );
    return { ask, deps, motis };
  }
  const ends = (res: MotisPlan) => {
    const legs = res.itineraries[0]?.legs ?? [];
    return [legs[0]?.from.name, legs.at(-1)?.to.name];
  };

  it("goes to its main terminal, and starts there", async () => {
    const { ask, motis } = await setup();
    expect(ends(await ask(O, MIDDLE))).toEqual(["START", "Terminal 1"]);
    expect(motis.lastPlan?.to.map((o) => o.stopId)).toEqual(["t1"]);
    expect(ends(await ask(MIDDLE, O))).toEqual(["Terminal 1", "END"]);
    expect(motis.lastPlan?.from.map((o) => o.stopId)).toEqual(["t1"]);
  });

  it("goes to another terminal when nothing runs to the main one", async () => {
    const { ask } = await setup((_, to) => to === "t2");
    expect(ends(await ask(O, MIDDLE))).toEqual(["START", "Terminal 2"]);
  });

  it("walks to the main terminal only if no trip to another one is faster", async () => {
    const village = offset(T1, 3900, 0);
    const stops = [stopAt("village", offset(village, 100, 0))];
    const { ask, deps } = await setup((_, to) => to === "t2", { stops });
    // 15 min on foot to the first terminal, 30 min by bus to the second
    const near = await ask(offset(T1, 1200, 0), MIDDLE, { maxDirectTime: "3600" });
    expect(near.itineraries).toEqual([]);
    expect(near.direct[0]?.legs[0]?.to.name).toBe("Terminal 1");
    // in a wheelchair a walk with steps is none
    deps.valhalla.steps.add(near.direct[0]?.legs[0]?.legGeometry?.points ?? "");
    const wheelchair = { maxDirectTime: "3600", pedestrianProfile: "WHEELCHAIR" };
    expect(ends(await ask(offset(T1, 1200, 0), MIDDLE, wheelchair))[1]).toBe("Terminal 2");
    // 54 min on foot
    const far = await ask(village, MIDDLE, { maxDirectTime: "3600" });
    expect(ends(far)[1]).toBe("Terminal 2");
  });

  // 54 min on foot to the first terminal, 12 by shared bike, 30 or more by bus
  it.each([
    { bus: "another terminal", stop: "t2", goal: "Terminal 2", farther: 0 },
    // (too far to walk to a terminal)
    { bus: "the airport's own point", stop: "middle", goal: "END", farther: 4000 },
  ])("takes the bus to $bus where only a shared bike is quicker", async (c) => {
    const village = offset(T1, 3900 + c.farther, 0);
    const stops = [
      stopAt("village", offset(village, 100, 0)),
      stopAt("middle", offset(MIDDLE, 0, 200)),
    ];
    const { ask, deps } = await setup((_, to) => to === c.stop, { stops });
    const rental = new RentalPlanner(new GbfsStore(), deps.motis, deps.valhalla);
    const [from, to] = [
      { name: "START", ...village },
      { name: "END", ...T1 },
    ];
    const leg = streetLeg("RENTAL", from, to, Date.parse("2026-12-02T07:30:00Z"), 720, 3900, []);
    const { startTime, endTime, duration } = leg;
    const ride = { startTime, endTime, duration, transfers: 0, legs: [leg] };
    vi.spyOn(rental, "plan").mockResolvedValue({ direct: [ride] });
    const modes = "WALK,RENTAL";
    const sharing = { preTransitModes: modes, postTransitModes: modes, directModes: modes };
    // without public transport anywhere the ride stays
    const none = await setup(() => false, { stops });
    none.deps.rental = rental;
    expect((await none.ask(village, MIDDLE, sharing)).direct[0]?.legs[0]?.mode).toBe("RENTAL");
    deps.rental = rental;
    expect(ends(await ask(village, MIDDLE, sharing))[1]).toBe(c.goal);
  });

  it("tries every pair of terminals between two airports", async () => {
    const other = offset(O, -10_000, 0);
    const [N, S] = [offset(other, 1500, 0), offset(other, -1500, 0)];
    const { ask } = await setup((from, to) => from === "n" && to === "t2", {
      stops: [stopAt("n", offset(N, 200, 0)), stopAt("s", offset(S, -200, 0))],
      outlines: [
        area(11, { aeroway: "aerodrome" }, other, 4000, 4000),
        terminal(12, "North", N, 300),
        terminal(13, "South", S, 200),
      ],
    });
    expect(ends(await ask(other, MIDDLE))).toEqual(["North", "Terminal 2"]);
  });

  it("knows the terminals of a new file without a restart", async () => {
    const { deps, motis } = await setup();
    const terminals = deps.airports;
    deps.airports = undefined;
    const app = createApp(deps);
    const ask = () =>
      app.request(
        `/api/v6/plan?fromPlace=${O.lat},${O.lon}&toPlace=${MIDDLE.lat},${MIDDLE.lon}&maxPostTransitTime=2700&numItineraries=1`,
      );
    await ask();
    expect(motis.lastPlan?.query.get("toPlace")).toBe(`${MIDDLE.lat},${MIDDLE.lon}`);
    deps.airports = terminals;
    const res = (await (await ask()).json()) as MotisPlan;
    expect(ends(res)[1]).toBe("Terminal 1");
  });

  it("goes to the airport's own point when nothing runs to any terminal", async () => {
    const { ask, motis } = await setup(() => false);
    const res = await ask(O, MIDDLE, { maxPostTransitTime: "2700" });
    expect(res.itineraries).toEqual([]);
    expect(motis.lastPlan?.query.get("toPlace")).toBe(`${MIDDLE.lat},${MIDDLE.lon}`);
  });

  it("leaves other places in the airport alone", async () => {
    const { ask, motis } = await setup();
    const pin = offset(T2, -100, 50);
    expect(ends(await ask(O, pin))).toEqual(["START", "END"]);
    expect(motis.lastPlan?.query.get("toPlace")).toBe(`${pin.lat},${pin.lon}`);
  });

  it("still plans when the terminals can't be looked up", async () => {
    const { ask, motis } = await setup();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(Airports.prototype, "doorsAt").mockRejectedValue(new Error("down"));
    await ask(O, MIDDLE, { maxPostTransitTime: "2700" });
    expect(motis.lastPlan?.query.get("toPlace")).toBe(`${MIDDLE.lat},${MIDDLE.lon}`);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("terminals failed"), "down");
    vi.restoreAllMocks();
  });
});
