import { RateLimiter } from "@openwebmap/shared/limits";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GbfsStore } from "../src/gbfs/store.ts";
import { distanceM, type LatLon } from "../src/geo.ts";
import { Line, reachOf, turnsIn } from "../src/line.ts";
import { Motis, type MotisItinerary, type MotisLeg, type MotisStop } from "../src/motis.ts";
import { RentalPlanner } from "../src/rental.ts";
import { createApp, defaultLimits } from "../src/server.ts";
import { FakeValhalla, offset } from "./fakes.ts";

const NEVER = Number.POSITIVE_INFINITY;
/** Lets everything that can go on now do so (no clock: a few turns of the event loop). */
const settled = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};
afterEach(() => vi.useRealTimers());

describe("Line", () => {
  /** Enters, and notes in `into` when it was let in. */
  const enter = (line: Line, reach: "near" | "far", name: string, into: string[]) =>
    line.enter(reach, NEVER).then((leave) => {
      into.push(name);
      return leave;
    });

  it("lets so many work at once, and the others in their order", async () => {
    const line = new Line(3, 1);
    const seen: string[] = [];
    const a = await enter(line, "near", "a", seen);
    await enter(line, "near", "b", seen);
    enter(line, "near", "c", seen);
    enter(line, "near", "d", seen);
    await settled();
    expect(seen).toEqual(["a", "b"]);
    expect(line.status()).toEqual({ active: 2, waiting: 2 });
    a();
    a(); // (a second time does nothing)
    await settled();
    expect(seen).toEqual(["a", "b", "c"]);
  });

  it("keeps places for near trips when far ones wait, and one for a far trip", async () => {
    const line = new Line(4, 2);
    const seen: string[] = [];
    const [far1] = await Promise.all(["far1", "far2"].map((n) => enter(line, "far", n, seen)));
    enter(line, "far", "far3", seen);
    await enter(line, "near", "near1", seen); // past the far one in line
    await enter(line, "near", "near2", seen);
    enter(line, "near", "near3", seen);
    await settled();
    expect(seen).toEqual(["far1", "far2", "near1", "near2"]);
    far1?.();
    await settled();
    expect(seen.at(-1)).toBe("far3");

    const full = new Line(4, 2);
    for (const n of ["n1", "n2", "n3"]) await enter(full, "near", n, []);
    const late: string[] = [];
    enter(full, "near", "n4", late);
    await enter(full, "far", "far", late);
    expect(late).toEqual(["far"]);
  });

  it("refuses when too many of a kind wait", async () => {
    const line = new Line(2, 1, 1);
    await line.enter("far", NEVER);
    line.enter("far", NEVER);
    await expect(line.enter("far", NEVER)).rejects.toMatchObject({ status: 503, message: "busy" });
    await expect(line.enter("near", NEVER)).resolves.toBeTypeOf("function");
  });

  it("refuses who has waited until their time is up", async () => {
    vi.useFakeTimers();
    const line = new Line(1, 1);
    await line.enter("near", Date.now() + 1000);
    const waits = expect(line.enter("near", Date.now() + 1000)).rejects.toMatchObject({
      status: 503,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await waits;
    expect(line.status()).toEqual({ active: 1, waiting: 0 });
    await expect(line.enter("near", Date.now())).rejects.toMatchObject({ status: 503 });
  });

  it("takes out who has gone away", async () => {
    const line = new Line(1, 1);
    const leave = await line.enter("near", NEVER);
    const gone = new AbortController();
    const waits = line.enter("near", NEVER, gone.signal);
    const next = line.enter("near", NEVER);
    gone.abort();
    await expect(waits).rejects.toBe(gone.signal.reason);
    expect(line.status().waiting).toBe(1);
    leave();
    (await next)();
    expect(line.status()).toEqual({ active: 0, waiting: 0 });
  });

  it("lets a client have so many: a new one takes the place of its oldest waiting", async () => {
    const line = new Line(1, 1, 3);
    const ask = (client: string, most?: number) =>
      line.enter("near", NEVER, undefined, { client, most });
    const working = await ask("a", 2);
    const oldest = ask("a", 2);
    const others = [ask("b", 2), ask("a")]; // (a's hike, without a limit, doesn't count)
    const newest = ask("a", 2); // (there is no fourth place to wait: it gets the oldest's)
    await expect(oldest).rejects.toMatchObject({ status: 503, message: "busy" });
    expect(line.status()).toEqual({ active: 1, waiting: 3 });
    working();
    for (const next of [...others, newest]) (await next)();
    expect(line.status()).toEqual({ active: 0, waiting: 0 });
  });

  it("lets another client's go first when a client's work is done", async () => {
    const line = new Line(1, 1);
    const seen: string[] = [];
    const ask = (client: string, name: string) =>
      line.enter("near", NEVER, undefined, { client }).then((leave) => {
        seen.push(name);
        return leave;
      });
    const waiting = ["a1", "a2", "a3", "b1", "b2", "c1"].map((n) => ask(n.charAt(0), n));
    for (const [i, name] of ["a1", "b1", "a2", "b2", "a3", "c1"].entries()) {
      await settled();
      expect(seen[i]).toBe(name);
      (await waiting[["a1", "a2", "a3", "b1", "b2", "c1"].indexOf(name)])?.();
    }
    expect(line.status()).toEqual({ active: 0, waiting: 0 });
  });
});

/** The real client, and a MOTIS that answers a search when the test says so. */
class HeldMotis extends Motis {
  held: Array<{ body: { departures?: unknown[] }; answer: () => void }> = [];
  asked = 0;
  most = 0;
  private readonly stops: MotisStop[];

  constructor(stops: MotisStop[] = []) {
    super("http://motis", ((_: string, init: RequestInit) => {
      this.asked++;
      const body = JSON.parse(String(init.body)) as { departures?: unknown[] };
      return new Promise<Response>((resolve) => {
        const answer = () =>
          resolve(
            Response.json({
              direct: [],
              itineraries: body.departures ? [] : [withChange()],
              debugOutput: { n_departures: body.departures?.length },
            }),
          );
        this.held.push({ body, answer });
        this.most = Math.max(this.most, this.held.length);
      });
    }) as typeof fetch);
    this.stops = stops;
  }
  override async stopsNear(p: LatLon, radiusM: number) {
    return this.stops.filter((s) => distanceM(p, s) <= radiusM);
  }
  /** Answers all searches, those too that come because of the answers. */
  async answerAll() {
    for (await settled(); this.held.length; await settled()) this.held.shift()?.answer();
  }
}

describe("a plan's searches in MOTIS", () => {
  it("keeps the place of a search nobody waits for until MOTIS is done with it", async () => {
    const motis = new HeldMotis();
    const line = new Line(2, 1);
    const gone = new AbortController();
    const turn = turnsIn(line, "far", NEVER);
    const plan = motis.plan(new URLSearchParams(), [], [], gone.signal, turn);
    await settled();
    gone.abort();
    await expect(plan).rejects.toBe(gone.signal.reason);
    expect(line.status().active).toBe(1);
    motis.held[0]?.answer();
    await settled();
    expect(line.status().active).toBe(0);
  });

  it("takes the wait off the time MOTIS gets for missed changes", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const motis = new HeldMotis();
    const line = new Line(1, 1);
    const leave = await line.enter("near", NEVER);
    const departure = { time: "2027-01-12T07:00:00Z", fromOffsets: [] };
    const turn = turnsIn(line, "near", NEVER);
    const found = motis.departures(new URLSearchParams(), [departure], [], 2500, undefined, turn);
    await settled();
    expect(motis.held).toHaveLength(0);
    vi.setSystemTime(Date.now() + 1000);
    leave();
    await settled();
    expect(motis.held[0]?.body).toMatchObject({ departuresTimeout: 1200 });
    motis.held[0]?.answer();
    expect(await found).toEqual([[]]);
  });
});

/** A trip with a change: what missing it costs takes a search of its own. */
function withChange(): MotisItinerary {
  const at = (min: number) => new Date(Date.UTC(2027, 0, 12, 7, min)).toISOString();
  const leg = (mode: string, from: string, start: number, to: string, end: number): MotisLeg => ({
    mode,
    from: { name: from, stopId: from, lat: 52, lon: 10 },
    to: { name: to, stopId: to, lat: 52, lon: 10 },
    duration: (end - start) * 60,
    startTime: at(start),
    endTime: at(end),
    scheduledStartTime: at(start),
    scheduledEndTime: at(end),
    realTime: false,
    legGeometry: { points: "", precision: 6, length: 0 },
    ...(mode === "WALK" ? {} : { tripId: `${from}-${to}` }),
  });
  return {
    ...{ duration: 40 * 60, startTime: at(0), endTime: at(40), transfers: 1 },
    legs: [
      leg("WALK", "START", 0, "a", 5),
      leg("BUS", "a", 5, "change", 15),
      leg("BUS", "change", 20, "near", 35),
      leg("WALK", "near", 35, "END", 40),
    ],
  };
}

describe("plans at once", () => {
  // each test its own places: walks are cached between plans
  let north = 0;
  const setup = (
    more: Partial<Parameters<typeof createApp>[0]> = {},
    rental?: (motis: Motis) => RentalPlanner,
  ) => {
    const A = offset({ lat: 52, lon: 10 }, north++ * 1000, 0);
    const NEAR = offset(A, 0, 10_000);
    const FAR = offset(A, 0, 300_000);
    const stop = (stopId: string, p: typeof A) => ({
      ...{ stopId, name: stopId, modes: ["BUS"] },
      ...offset(p, 100, 0),
    });
    const stops = [stop("a", A), stop("near", NEAR), stop("far", FAR)];
    const motis = new HeldMotis(stops);
    const app = createApp({
      motis,
      valhalla: new FakeValhalla(stops),
      maxPrePostS: 1800,
      maxDirectS: 7200,
      limits: { plans: new RateLimiter(1000, 1), sharing: new RateLimiter(1000, 1) },
      ...(rental && { rental: rental(motis) }),
      ...more,
    });
    const ask = (to: "near" | "far", signal?: AbortSignal, extra = "", client = "192.0.2.1") => {
      const p = to === "near" ? NEAR : FAR;
      const query = `fromPlace=${A.lat},${A.lon}&toPlace=${p.lat},${p.lon}&numItineraries=1${extra}`;
      return Promise.resolve(
        app.request(`/api/v6/plan?${query}`, {
          headers: { "x-client-ip": client },
          ...(signal && { signal }),
        }),
      );
    };
    const health = async () =>
      (await (await app.request("/health")).json()) as Record<
        "plans" | "searches",
        { active: number; waiting: number }
      >;
    return { motis, ask, health };
  };
  /** As `setup`, with vehicles that `release` hands out: until then their plans hold their turn. */
  const withSharing = (more: Parameters<typeof setup>[0] = {}, turns = 3) => {
    const store = new GbfsStore();
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rental = { computing: 0 };
    const held = {
      freshen: async () => {},
      near: async (...q: Parameters<GbfsStore["near"]>) => {
        rental.computing++;
        await released;
        return store.near(...q);
      },
    };
    const planner = (motis: Motis) => new RentalPlanner(held, motis, new FakeValhalla([]), turns);
    const s = setup(more, planner);
    let minute = 10;
    /** A trip of its own each time: the same one at the same minute is computed only once. */
    const share = (to: "near" | "far", client?: string) =>
      s.ask(
        to,
        undefined,
        `&preTransitModes=WALK,RENTAL&time=2027-01-12T07:${minute++}:00Z`,
        client,
      );
    return { ...s, rental, share, release };
  };

  it("asks MOTIS no more than the setting, and answers all", async () => {
    const { motis, ask, health } = setup({ maxSearches: 4, maxFarSearches: 2 });
    const plans = Array.from({ length: 12 }, (_, i) => ask(i % 2 ? "near" : "far"));
    await settled();
    expect(motis.held).toHaveLength(4);
    expect(await health()).toMatchObject({ searches: { active: 4, waiting: 8 } });
    await motis.answerAll();
    expect((await Promise.all(plans)).map((r) => r.status)).toEqual(Array(12).fill(200));
    expect(motis.most).toBe(4);
    expect(await health()).toMatchObject({
      plans: { active: 0, waiting: 0 },
      searches: { active: 0, waiting: 0 },
    });
  });

  it("answers a trip in the city while far trips hold all their places", async () => {
    const { motis, ask } = setup({ maxPlans: 4, maxSearches: 2, maxFarSearches: 1 });
    const far = Array.from({ length: 6 }, () => ask("far"));
    await settled();
    expect(motis.held).toHaveLength(1);
    const near = ask("near");
    await settled();
    expect(motis.held).toHaveLength(2);
    motis.held.pop()?.answer();
    expect((await near).status).toBe(200);
    await motis.answerAll();
    for (const r of await Promise.all(far)) expect(r.status).toBe(200);
  });

  it("counts the searches a plan starts by itself, which don't lock each other out", async () => {
    const { motis, ask } = setup({ maxSearches: 1 });
    const plans = Array.from({ length: 5 }, () => ask("near", undefined, "&missedChanges=true"));
    await motis.answerAll();
    for (const r of await Promise.all(plans)) expect(r.status).toBe(200);
    expect(motis.asked).toBe(15); // each plan's own, and two for what a missed change costs
    expect(motis.most).toBe(1);
  });

  it("forgets a plan whose user has gone away while it waited", async () => {
    const { motis, ask, health } = setup({ maxPlans: 2, maxSearches: 2 });
    const first = ask("far");
    await settled();
    const gone = new AbortController();
    const second = ask("far", gone.signal);
    await settled();
    expect(await health()).toMatchObject({ plans: { active: 1, waiting: 1 } });
    gone.abort();
    expect((await second).status).toBe(499);
    expect(await health()).toMatchObject({ plans: { active: 1, waiting: 0 } });
    await motis.answerAll();
    expect((await first).status).toBe(200);
  });

  it("lets plans that wait for MOTIS hold no turn of the shared vehicles", async () => {
    const { motis, share, rental, release, health } = withSharing({ maxSearches: 1 }, 1);
    release();
    const plans = Array.from({ length: 5 }, () => share("near"));
    await settled();
    // one turn for the vehicles, one search in MOTIS that doesn't end: all five had their turn
    expect(rental.computing).toBe(5);
    expect(await health()).toMatchObject({ searches: { active: 1, waiting: 4 } });
    await motis.answerAll();
    for (const r of await Promise.all(plans)) expect(r.status).toBe(200);
  });

  it("answers others while one client's shared vehicles are being computed", async () => {
    const { motis, ask, share, rental, release, health } = withSharing({
      limits: defaultLimits(),
    });
    const plans = Array.from({ length: 20 }, () => share("near"));
    await settled();
    // what the limit per client lets through, three with their turn, none in MOTIS' line
    const { active } = (await health()).plans;
    expect(rental.computing).toBe(3);
    expect(await health()).toMatchObject({ searches: { active: 0, waiting: 0 } });
    // 10 of the 15 places for trips in a city: with more, a few others who want shared vehicles
    // too, and hold their places for as long, would have to wait in line, up to a 503
    expect(active).toBe(10);
    const others = ["192.0.2.2", "192.0.2.3", "192.0.2.4", "192.0.2.5"].map((c) =>
      share("near", c),
    );
    await settled();
    expect(await health()).toMatchObject({ plans: { active: 14, waiting: 0 } });
    // the free place is for a trip in a city as well as for a far one
    for (const to of ["near", "far"] as const) {
      const onFoot = ask(to);
      await settled();
      expect(motis.held, to).toHaveLength(1);
      motis.held.pop()?.answer();
      expect((await onFoot).status).toBe(200);
    }
    release();
    await motis.answerAll();
    for (const r of await Promise.all(others)) expect(r.status).toBe(200);
    const all = (await Promise.all(plans)).map((r) => r.status);
    expect(all.filter((status) => status === 200)).toHaveLength(active);
    expect(all.filter((status) => status === 429)).toHaveLength(20 - active);
  });

  it("says busy when the line is full", async () => {
    const { motis, ask } = setup({ maxPlans: 2, maxQueued: 1 });
    const plans = [ask("far"), ask("far")];
    await settled();
    const refused = await ask("far");
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: "busy" });
    await motis.answerAll();
    for (const r of await Promise.all(plans)) expect(r.status).toBe(200);
  });

  it("knows a trip across a country from one in a city", () => {
    expect(reachOf({ lat: 52.52, lon: 13.4 }, { lat: 52.4, lon: 13.06 })).toBe("near"); // Potsdam
    expect(reachOf({ lat: 52.52, lon: 13.4 }, { lat: 48.14, lon: 11.56 })).toBe("far"); // Munich
  });
});
