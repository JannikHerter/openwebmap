// @vitest-environment page
import { expect, test } from "vitest";
import {
  type App,
  act,
  button,
  click,
  goBack,
  openApp,
  later as promised,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { bodyOf, driveRoutes } from "../test/drive.ts";
import connections from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };

const PLAN = "/api/transit/v6/plan";
const FOLLOW = "/api/transit/v6/follow";
const CHANCES = "/api/transit/v6/chances";
const KOELN_DUESSELDORF =
  "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit";
const MIN = 60_000;

type Itinerary = (typeof connections.itineraries)[number];
type Leg = Itinerary["legs"][number];
const [own, other] = connections.itineraries as [Itinerary, Itinerary];
const later = (iso: string, min: number) =>
  new Date(Date.parse(iso) + min * MIN).toISOString().replace(".000Z", "Z");

/** A ride of the recorded RB 48 (17:52 to 17:54) or ICE 118 (17:58 to 18:24), `late` minutes behind. */
function ride(at: 1 | 3, late = 0): object {
  const leg = structuredClone(own.legs[at]) as Leg;
  return {
    ...leg,
    startTime: later(leg.startTime, late),
    endTime: later(leg.endTime, late),
    realTime: true,
    legGeometry: { points: "", precision: 6, length: 0 },
  };
}

/** The same connection `min` minutes later. */
const shifted = (it: Itinerary, min: number) => ({
  ...it,
  startTime: later(it.startTime, min),
  endTime: later(it.endTime, min),
  legs: it.legs.map((leg) => ({
    ...leg,
    startTime: later(leg.startTime, min),
    endTime: later(leg.endTime, min),
  })),
});

interface Answer {
  rides: object[];
  /** They can still take the next ride of their trip. */
  own?: boolean;
  /** The service suggests the ICE 104 at 18:11 instead of it. */
  better?: boolean;
  /** They sit in a vehicle, and all ways start in it. */
  aboard?: boolean;
  /** The other way than the ICE 104. */
  way?: object | null;
  /** The walk there. */
  direct?: object[];
  /** No chances this time, or not before this. */
  busy?: boolean | Promise<void>;
  /** They are a guess. */
  guessed?: boolean;
  /** What the service knows of the rides, and since when it has no live data. */
  known?: object[];
  since?: string;
}

/** Follows the first recorded connection, from 17:45 on. `answer`: the service's; none: it is down. */
async function follow(
  answer: () => Answer | undefined,
  {
    mobile = false,
    now = "2026-11-20T17:45:00Z",
    plan = (_url: string): object => connections,
    url = KOELN_DUESSELDORF,
  } = {},
) {
  const app = await openApp(url, {
    now,
    timeZone: "UTC",
    mobile,
    stored: { "route-options": { chances: true } },
    routes: {
      ...driveRoutes,
      [PLAN]: ({ url }) => plan(url),
      [FOLLOW]: () => {
        const found = answer();
        if (!found) return new Response("", { status: 503 });
        const {
          rides,
          own: left = true,
          aboard = false,
          way = other,
          direct = [],
          known,
          since,
        } = found;
        const itineraries = [...(left ? [own] : []), ...(way ? [way] : [])];
        return {
          rides,
          ...{ own: left, known, since },
          at: { aboard },
          plan: { direct, itineraries, ...(way && !since ? { chancesId: "a-follow" } : {}) },
        };
      },
      [CHANCES]: async () => {
        const { own: left = true, better = !left, busy, guessed = false } = answer() ?? {};
        if ((await busy) === true) return new Response("", { status: 503 });
        const trips = [50, 51].map((min, i) => ({
          chances: { likely: "2026-11-20T18:30:00Z", sure: `2026-11-20T18:${min}:00Z`, guessed },
          recommended: better === (i === 1),
        }));
        return { trips: left ? trips : trips.slice(1) };
      },
    },
  });
  await waitFor(() => expect(app.$$(".itinerary-option")).toHaveLength(3));
  await click(app.$$(".itinerary-option")[0]);
  const panel = app.$(".panel-body") as HTMLElement;
  // (the button is far down on a phone, and the next step is what they came for)
  panel.scrollTop = 500;
  await click(button("Follow this trip"));
  expect(panel.scrollTop).toBe(0);
  const text = (selector: string) => app.$(selector)?.textContent ?? "";
  const asked = async () => bodyOf(app.requests.findLast((r) => r.url.endsWith(FOLLOW)) as Request);
  return { ...app, text, asked };
}

const clickMap = ({ map }: Pick<App, "map">) =>
  act(async () => map.pointer("click", [6.96, 50.94]));

test("on the way: the next step by the clock, and when one is there", async () => {
  const app = await follow(() => ({ rides: [ride(1), ride(3)] }));
  const step = () => app.text(".follow-step");
  expect(app.text("h1.visually-hidden, .panel h1")).toBe("Your trip");
  expect(step()).toMatch(/Take RB 48.*Köln Hbf.*in 7 min.*Leave at/);
  await waitFor(() => expect(app.text(".follow-there")).toMatch(/There at .*95% sure by /));
  expect((await app.asked()).rides).toEqual([
    expect.objectContaining({ departure: "2026-11-20T17:52:00Z", walk: 120 }),
    expect.objectContaining({ arrival: "2026-11-20T18:24:00Z", walk: 120 }),
  ]);
  await tick(8 * MIN);
  expect(step()).toMatch(/Get off at.*Köln Messe\/Deutz.*in 1 min.*Then ICE 118/);
  await tick(2 * MIN);
  expect(step()).toMatch(/Take ICE 118.*Köln Messe\/Deutz/);
  await tick(10 * MIN);
  expect(step()).toMatch(/Get off at.*Düsseldorf Hbf.*.*in 19 min/);
  expect(step()).not.toContain("Then");
  // nothing is wrong: no other way
  expect(app.$(".follow-way")).toBeNull();
  await tick(20 * MIN);
  expect(step()).toContain("On to your destination");
});

test("another platform stays while the live data is gone", async () => {
  // (the arrival's times stay live: they say nothing about the platform)
  const at = (track: string, isLive: boolean) => {
    const leg = ride(1) as Leg;
    const departureTimestampReason = isLive ? "PROPAGATED" : "NO_RT_DATA";
    const from = { ...leg.from, track, scheduledTrack: "7", departureTimestampReason };
    return { ...leg, from, to: { ...leg.to, arrivalTimestampReason: "PROPAGATED" } };
  };
  let first = at("99", true);
  let app: Pick<App, "$" | "requests"> = await follow(() => ({ rides: [first, ride(3)] }));
  const step = () => app.$(".follow-step")?.textContent;
  await waitFor(() => expect(step()).toMatch(/Pl\.\s99/));
  first = at("7", false);
  for (const _ of [1, 2]) {
    const { length } = app.requests;
    await tick(MIN);
    await waitFor(() => expect(app.requests.length).toBeGreaterThan(length));
    expect(step()).toMatch(/Pl\.\s99/);
  }
  // also when the phone has forgotten the page meanwhile
  const tab = Object.fromEntries(Object.entries(sessionStorage));
  const plan = { direct: [], itineraries: [own] };
  const routes = { [FOLLOW]: () => ({ rides: [first, ride(3)], own: true, plan }) };
  const now = "2026-11-20T17:48:00Z";
  app = await openApp(KOELN_DUESSELDORF, { keepStorage: true, tab, now, timeZone: "UTC", routes });
  await waitFor(() => expect(app.requests.some((q) => q.url.endsWith(FOLLOW))).toBe(true));
  await tick(1000);
  expect(step()).toMatch(/Pl\.\s99/);
  // back for sure
  first = at("7", true);
  await tick(MIN);
  await waitFor(() => expect(step()).toMatch(/Pl\.\s7/));
});

test("a train that will be missed: how to go on, and that way from then on", async () => {
  let late = 0;
  const app = await follow(() => ({ rides: [ride(1, late), ride(3)], better: late > 0 }));
  expect(app.$(".follow-way")).toBeNull();
  late = 6;
  await tick(8 * MIN);
  await waitFor(() =>
    expect(app.text(".follow-way")).toContain("miss ICE 118 in Köln Messe/Deutz"),
  );
  // what to do first, above what they were told before
  expect(app.text(".follow-way")).toMatch(/ICE 104.*Köln Hbf.*Düsseldorf Hbf/);
  expect(app.$(".following > :first-child")?.className).toBe("follow-way");
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/There at .*95% sure by /));
  // (that change is not promised any more)
  expect(app.text(".follow-step")).not.toContain("Then");
  await click(button("Go this way"));
  await waitFor(async () => expect((await app.asked()).rides).toHaveLength(1));
  expect(app.text(".follow-step")).toMatch(/Take ICE 104/);
  const { query } = await app.asked();
  expect(new URLSearchParams(query).get("toPlace")).toBe("51.219900,6.794200");
});

test("with the Deutschlandticket: who may take an ICE after a missed change", async () => {
  const plan = () => {
    const regional = structuredClone(connections);
    for (const [i, leg] of (regional.itineraries[0]?.legs ?? []).entries()) {
      if (leg.mode !== "WALK") Object.assign(leg, { mode: "REGIONAL_RAIL", displayName: "RE1" });
      if (i === 3) Object.assign(leg, { ifMissed: { risky: true, stranded: "midnight" } });
    }
    return regional;
  };
  const app = await follow(() => undefined, { plan, url: `${KOELN_DUESSELDORF}&reg=1` });
  await waitFor(() => expect(app.text(".following .if-missed")).toMatch(/Deutschlandticket.*€120/));
});

test("the train left without them: what they say counts, until they take it back", async () => {
  let left = true;
  const app = await follow(() => ({ rides: [ride(1), ride(3)], own: left }));
  await tick(15 * MIN);
  expect(app.text(".follow-step")).toContain("Get off at");
  left = false;
  await click(button("I’m not on it"));
  await waitFor(async () => expect((await app.asked()).said).toEqual({ ride: 1, aboard: false }));
  await waitFor(() =>
    expect(app.text(".follow-way")).toMatch(/ICE 118 has left without you.*ICE 104/),
  );
  // the one that has gone is no step any more
  expect(app.$(".follow-step")).toBeNull();
  left = true;
  await click(button("I’m on ICE 118"));
  await waitFor(() => expect(app.text(".follow-step")).toContain("Düsseldorf Hbf"));
  await waitFor(() => expect(app.$(".follow-way")).toBeNull());
});

test("a train that they caught all the same", async () => {
  const app = await follow(() => ({ rides: [ride(1, 6), ride(3)], own: false }));
  await waitFor(() => expect(app.text(".follow-way")).toContain("probably miss ICE 118"));
  // (too early to know)
  expect(screen.queryByRole("button", { name: /I’m on/ })).toBeNull();
  await tick(15 * MIN);
  expect(app.text(".follow-way")).toContain("probably miss ICE 118");
  await click(button("I’m on ICE 118"));
  expect(app.text(".follow-step")).toMatch(/Get off at.*Düsseldorf Hbf/);
  await waitFor(async () => expect((await app.asked()).said).toEqual({ ride: 1, aboard: true }));
  // a page that is opened again still knows it
  await goBack();
  const again = await openApp("/", { keepStorage: true, now: "2026-11-20T18:05:00Z" });
  await click(button(/Back to your trip/));
  await waitFor(() => expect(again.$(".follow-step")?.textContent).toContain("Get off at"));
});

test("a train that is only late has not left without them", async () => {
  let late = 0;
  const app = await follow(() => ({ rides: [ride(1, late), ride(3, late)] }));
  await tick(8 * MIN);
  await click(button("I’m not on it"));
  await waitFor(() => expect(app.text(".follow-way")).toContain("RB 48 has left without you"));
  late = 10;
  await tick(MIN);
  await waitFor(() => expect(app.text(".follow-step")).toMatch(/Take RB 48.*\+10/));
  expect(app.$(".follow-way")).toBeNull();
  // and once it leaves, they are in it
  await tick(9 * MIN);
  await waitFor(() => expect(app.text(".follow-step")).toContain("Get off at"));
});

test("no way is shown that was asked for before they said where they are", async () => {
  let there = true;
  const inIt = { ...own, legs: own.legs.slice(1) };
  const app = await follow(() =>
    there ? { rides: [ride(1), ride(3)], aboard: true, way: inIt, better: true } : undefined,
  );
  await tick(8 * MIN);
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/better way.*Get off at/));
  there = false;
  await click(button("I’m not on it"));
  await waitFor(() => expect(app.text(".following")).toContain("No connection"));
  expect(app.text(".follow-way")).toBe("RB 48 has left without you.");
});

test("a way whose train has gone is none any more", async () => {
  let there = true;
  const gone = { ...ride(1), cancelled: true };
  const app = await follow(() => (there ? { rides: [gone, ride(3)], own: false } : undefined));
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/RB 48 is cancelled.*ICE 104/));
  there = false;
  // (the ICE 104 leaves at 18:11: before that it is what to take, not where to get off)
  await tick(24 * MIN);
  expect(app.text(".follow-way")).not.toContain("Get off");
  expect(app.text(".follow-way")).toContain("ICE 104");
  await tick(5 * MIN);
  expect(app.text(".follow-way")).not.toContain("ICE 104");
});

test("a train that leaves out their stop: how to go on from it", async () => {
  const past = ride(1) as Leg;
  const skips = { ...past, to: { ...past.to, cancelled: true } };
  const app = await follow(() => ({ rides: [skips, ride(3)], own: false, aboard: true }));
  await tick(8 * MIN);
  await waitFor(() =>
    expect(app.text(".follow-way")).toContain("RB 48 does not stop in Köln Messe/Deutz"),
  );
  expect(app.$(".follow-step")).toBeNull();
});

test("a suggestion stays when the chances can't be had once, and isn't worked out again for nothing", async () => {
  let late = 0;
  let busy = false;
  const app = await follow(() => ({ rides: [ride(1, late), ride(3)], better: true, busy }));
  const chances = () => app.requests.filter((r) => r.url.includes(CHANCES)).length;
  await waitFor(() => expect(app.text(".follow-way")).toContain("There is a better way now"));
  expect(chances()).toBe(1);
  const first = await app.asked();
  expect(first.start).toBe("2026-11-20T17:50:00.000Z");
  await tick(3 * MIN);
  expect(chances()).toBe(1);
  expect((await app.asked()).told).toEqual({ better: true });
  busy = true;
  late = 2;
  await tick(MIN);
  await waitFor(() => expect(chances()).toBe(2));
  await tick(1000);
  expect(app.text(".follow-way")).toContain("There is a better way now");
  // but a minute later, as they are about other times
  await tick(MIN);
  await waitFor(() => expect(chances()).toBe(3));
});

test("a way out is none any more when their own trip works again", async () => {
  let late = 6;
  let busy = false;
  const app = await follow(() => ({ rides: [ride(1, late), ride(3)], better: late > 0, busy }));
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/miss ICE 118.*ICE 104/));
  // (and the chances can't be had: nobody knows that the other way is better)
  late = 0;
  busy = true;
  await tick(MIN);
  // (nor were they told that it is)
  expect((await app.asked()).told).toEqual({ missed: 1, better: false });
  await waitFor(() => expect(app.text(".following")).not.toContain("miss ICE 118"));
  expect(app.$(".follow-way")).toBeNull();
  await tick(MIN);
  expect(app.$(".follow-way")).toBeNull();
  expect(app.text(".follow-there")).toContain("95% sure");
});

test("a train that ended before their stop: the way on from there stays", async () => {
  const toStay = { ...ride(1), to: { ...own.legs[1]?.to, cancelled: true } };
  const inIt = { ...own, legs: [own.legs[1], ...other.legs.filter((l) => l.tripId)] };
  let ended = false;
  const app = await follow(() => ({
    ...{ rides: [toStay, ride(3)], own: false },
    ...(ended ? {} : { aboard: true, way: inIt }),
  }));
  await tick(8 * MIN);
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/does not stop.*Get off.*ICE 104/));
  ended = true;
  await tick(3 * MIN);
  await waitFor(() => expect(app.text(".follow-way")).not.toContain("Get off"));
  expect(app.text(".follow-way")).toMatch(/does not stop.*ICE 104/);
});

test("somebody stranded a walk away from there walks", async () => {
  const toStay = { ...ride(1), to: { ...own.legs[1]?.to, cancelled: true } };
  const walk = {
    ...own.legs[0],
    startTime: "2026-11-20T17:54:00Z",
    endTime: "2026-11-20T18:00:00Z",
  };
  const direct = [{ ...own, ...walk, duration: 360, legs: [{ ...walk, duration: 360 }] }];
  let way: object | null = null;
  let down = false;
  const app = await follow(() =>
    down ? undefined : { rides: [toStay, ride(3)], own: false, way, direct },
  );
  await tick(9 * MIN);
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/does not stop.*Walk 6 min/));
  expect(app.text(".follow-way")).toMatch(/There at 7:00\sPM/);
  // (nothing to follow on it)
  expect(app.text(".follow-way")).not.toContain("Go this way");
  expect(app.text(".follow-way")).not.toContain("No other way");
  // the first train of the morning comes after it
  way = shifted(other, 10 * 60);
  await tick(MIN);
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/Walk 6 min.*ICE 104.*Go this way/));
  // next to a train, below it
  way = other;
  await tick(MIN);
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/ICE 104.*Go this way.*Walk 6 min/));
  // without a connection: still where they were, 40 minutes later
  down = true;
  await tick(40 * MIN);
  expect(app.text(".follow-walk")).toMatch(/Walk 6 min · There at 7:4\d\sPM/);
});

test("the walk doesn't wait for the chances of the vehicles", async () => {
  const toStay = { ...ride(1), to: { ...own.legs[1]?.to, cancelled: true } };
  const direct = [{ ...own, duration: 360, legs: [{ ...own.legs[0], duration: 360 }] }];
  const waiting = (way: object) =>
    follow(() => ({
      ...{ rides: [toStay, ride(3)], own: false, direct, way },
      busy: new Promise<void>(() => {}),
    }));
  const morning = await waiting(shifted(other, 10 * 60));
  await waitFor(() => expect(morning.text(".follow-way")).toMatch(/does not stop.*Walk 6 min/));
  expect(morning.text(".follow-way")).not.toContain("ICE 104");
  // (it is the train that leaves then, however long the walk to it is)
  const far = shifted(other, 65);
  const early = { ...far, startTime: other.startTime };
  const later = await waiting({ ...early, legs: far.legs });
  await waitFor(() => expect(later.text(".follow-way")).toMatch(/does not stop.*Walk 6 min/));
  // but when one leaves soon: that is on its way to the page, and they would set off on foot
  const soon = await waiting(other);
  await waitFor(() => expect(soon.text(".follow-way")).toContain("does not stop"));
  expect(soon.text(".follow-way")).not.toContain("Walk");
});

test("without a connection a better way goes when they have passed its stop", async () => {
  const inIt = { ...own, legs: [own.legs[1], ...other.legs.filter((l) => l.tripId)] };
  let down = false;
  const app = await follow(() =>
    down ? undefined : { rides: [ride(1), ride(3)], aboard: true, way: inIt, better: true },
  );
  await tick(8 * MIN);
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/better way now.*ICE 104/));
  down = true;
  await tick(4 * MIN);
  expect(app.$(".follow-way")).toBeNull();
});

test("without a connection the way on stays when they have got off for it", async () => {
  const toStay = { ...ride(1), to: { ...own.legs[1]?.to, cancelled: true } };
  const inIt = { ...own, legs: [own.legs[1], ...other.legs.filter((l) => l.tripId)] };
  let down = false;
  const app = await follow(() =>
    down ? undefined : { rides: [toStay, ride(3)], own: false, aboard: true, way: inIt },
  );
  await tick(8 * MIN);
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/Get off.*ICE 104/));
  down = true;
  await tick(6 * MIN);
  expect(app.text(".follow-way")).toMatch(/does not stop.*ICE 104/);
  expect(app.text(".follow-way")).not.toContain("Get off");
});

test("they are stranded also when the ride after the one they missed runs again", async () => {
  let cancelled = true;
  const known = promised<void>();
  const app = await follow(() => ({
    ...{ rides: [ride(1), { ...ride(3), cancelled }], own: false },
    ...(cancelled ? {} : { busy: known.promise }),
  }));
  await tick(8 * MIN);
  await click(button("I’m not on it"));
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/left without you.*ICE 104/));
  cancelled = false;
  await tick(MIN);
  expect(app.text(".follow-way")).toMatch(/left without you.*ICE 104/);
  await known.resolve();
});

test("a new problem is shown at once, and the way out as soon as it is known", async () => {
  let late = 0;
  const known = promised<void>();
  const app = await follow(() => ({
    rides: [ride(1, late), ride(3)],
    ...(late ? { better: true, busy: known.promise } : {}),
  }));
  late = 6;
  await tick(MIN);
  // (not the next best one for a moment, and not that there is none)
  await waitFor(() =>
    expect(app.text(".follow-way")).toBe("You will probably miss ICE 118 in Köln Messe/Deutz Bf."),
  );
  expect(app.text(".follow-step")).toContain("RB 48");
  await known.resolve();
  await waitFor(() => expect(app.text(".follow-way")).toContain("ICE 104"));
});

test("what is suggested has the times of now, also when nothing is known about it", async () => {
  let late = 0;
  let busy = false;
  const app = await follow(() => {
    const first = other.legs.findIndex((l) => "tripId" in l);
    const legs = other.legs.map((l, i) =>
      i === first ? { ...l, startTime: later(l.startTime, late), realTime: true } : l,
    );
    const way = { ...other, startTime: later(other.startTime, late), legs };
    return { rides: [ride(1), ride(3)], better: true, way, busy };
  });
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/better way now.*95% sure/));
  expect(app.text(".follow-way")).toMatch(/7:11\sPM/);
  late = 7;
  busy = true;
  await tick(MIN);
  await waitFor(() =>
    expect(app.text(".follow-way")).toMatch(/better way now.*7:18\sPM.*There at/),
  );
  // (how sure it was is about the times of before)
  expect(app.text(".follow-way")).not.toContain("95%");
  busy = false;
  await tick(MIN);
  await waitFor(() => expect(app.text(".follow-way")).toContain("95% sure"));
});

test("a train that runs although it is reported as cancelled", async () => {
  const cancelled = { ...ride(1), cancelled: true };
  const app = await follow(() => ({ rides: [cancelled, ride(3)], own: false }));
  await waitFor(() => expect(app.text(".follow-way")).toContain("RB 48 is cancelled"));
  expect(screen.queryByRole("button", { name: /I’m on/ })).toBeNull();
  await tick(8 * MIN);
  await click(button("I’m on RB 48"));
  expect(app.text(".follow-step")).toMatch(/Get off at.*Köln Messe/);
});

test("only the train they wait for can be the one they are on", async () => {
  // the RB 48 is still under way when the ICE 118 leaves
  const app = await follow(() => ({ rides: [ride(1, 12), ride(3)] }));
  await waitFor(() => expect(app.text(".follow-way")).toContain("probably miss ICE 118"));
  await tick(19.5 * MIN);
  expect(app.text(".follow-step")).toMatch(/Get off at.*Köln Messe/);
  expect(screen.queryByRole("button", { name: /I’m on/ })).toBeNull();
  expect(button("I’m not on it")).toBeTruthy();
});

test("without a connection, ways that have all gone are not called none", async () => {
  let there = true;
  const gone = { ...ride(1), cancelled: true };
  const app = await follow(() => (there ? { rides: [gone, ride(3)], own: false } : undefined));
  await waitFor(() => expect(app.text(".follow-way")).toContain("ICE 104"));
  there = false;
  await tick(29 * MIN);
  expect(app.text(".follow-way")).toBe("RB 48 is cancelled.");
  expect(app.text(".following")).toContain("No connection");
});

test("on a phone a place on the map covers the trip, and Back returns to it", async () => {
  const app = await follow(() => ({ rides: [ride(1), ride(3)] }), { mobile: true });
  await tick(8 * MIN);
  await click(button("I’m not on it"));
  await waitFor(() => expect(app.text(".follow-way")).toContain("RB 48 has left without you"));
  await clickMap(app);
  await waitFor(() => expect(app.$(".following")).toBeNull());
  await goBack();
  // with what they said
  await waitFor(() => expect(app.text(".follow-way")).toContain("RB 48 has left without you"));
  await goBack();
  await waitFor(() => expect(app.$$(".itinerary-option")).toHaveLength(3));
});

test("the way they were told stays while they change to it", async () => {
  const known = promised<void>();
  let out = false;
  const { endTime } = other;
  const legs = [...own.legs.slice(1, 3), ...other.legs.filter((l) => l.tripId)];
  const inIt = { ...own, endTime, legs };
  const app = await follow(() => ({
    rides: [ride(1, 6), ride(3)],
    ...(out ? { own: false, busy: known.promise } : { aboard: true, way: inIt, better: true }),
  }));
  await tick(9 * MIN);
  await waitFor(() => expect(app.text(".follow-way")).toMatch(/miss ICE 118.*Get off.*ICE 104/));
  out = true;
  await tick(8 * MIN);
  await waitFor(() => expect(app.text(".follow-way")).not.toContain("Get off"));
  expect(app.text(".follow-way")).toMatch(/miss ICE 118.*ICE 104/);
  await known.resolve();
});

test("on another way they still sit in the train that they said they are on", async () => {
  const cancelled = { ...ride(1), cancelled: true };
  const inIt = { ...own, legs: own.legs.slice(1) };
  let there = false;
  const app = await follow(() => ({
    rides: [cancelled, ride(3)],
    ...(there ? { aboard: true, way: inIt, better: true } : { own: false }),
  }));
  await tick(8 * MIN);
  there = true;
  await click(button("I’m on RB 48"));
  await waitFor(() => expect(app.text(".follow-way")).toContain("There is a better way now"));
  await click(button("Go this way"));
  await waitFor(async () => expect((await app.asked()).said).toEqual({ ride: 0, aboard: true }));
  expect(app.text(".following")).not.toContain("is cancelled.");
  expect(app.text(".follow-step")).toMatch(/Get off at.*Köln Messe/);
});

test("a place beside the trip doesn't keep it from ending", async () => {
  const app = await follow(() => ({ rides: [ride(1), ride(3)] }));
  await clickMap(app);
  await waitFor(() => expect(app.$(".trip-card")).not.toBeNull());
  await click(button("End trip"));
  await waitFor(() => expect(app.$(".following")).toBeNull());
  await goBack();
  await waitFor(() => expect(app.$(".trip-card")).toBeNull());
  expect(app.$(".following")).toBeNull();
  expect(app.$$(".itinerary-option")).toHaveLength(3);
});

test("on another way, taken with a place beside the trip, it ends at once too", async () => {
  const app = await follow(() => ({ rides: [ride(1), ride(3)], better: true }));
  await waitFor(() => expect(app.text(".follow-way")).toContain("There is a better way now"));
  await clickMap(app);
  await waitFor(() => expect(app.$(".trip-card")).not.toBeNull());
  await click(button("Go this way"));
  await waitFor(() => expect(app.text(".follow-step")).toContain("ICE 104"));
  await click(button("End trip"));
  await waitFor(() => expect(app.$(".following")).toBeNull());
});

test("what another version of the app has kept is no trip", async () => {
  const end = Date.parse("2026-11-20T19:00:00Z");
  const stored = { following: { trip: { end }, query: "" } };
  await openApp("/", { now: "2026-11-20T18:00:00Z", stored, routes: driveRoutes });
  expect(screen.queryByRole("button", { name: /Back to your trip/ })).toBeNull();
});

test("without a connection it goes on with the last times, and says so", async () => {
  let there = true;
  const app = await follow(() => (there ? { rides: [ride(1), ride(3, 2)] } : undefined));
  await waitFor(() => expect(app.text(".legs")).toContain("+2"));
  there = false;
  await tick(11 * MIN);
  await waitFor(() =>
    expect(app.text(".following")).toContain("No connection: the times are from"),
  );
  expect(app.text(".follow-step")).toMatch(/Take ICE 118.*\+2/);
});

test("a page that was closed goes back to the trip, until it is ended", async () => {
  const app = await follow(() => ({ rides: [ride(1), ride(3)] }));
  await goBack();
  // the connections as they were
  await waitFor(() => expect(app.$$(".itinerary-option")).toHaveLength(3));
  const again = await openApp("/", { keepStorage: true, now: "2026-11-20T18:00:00Z" });
  await click(button(/Back to your trip/));
  await waitFor(() => expect(again.$(".follow-step")?.textContent).toContain("Get off at"));
  // (the service is down here)
  await waitFor(() => expect(again.$(".following")?.textContent).toContain("No connection"));
  await click(button("End trip"));
  await waitFor(() => expect(again.$(".following")).toBeNull());
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /Back to your trip/ })).toBeNull(),
  );
});

test("a tab that was reloaded opens the trip again, and only then", async () => {
  await follow(() => ({ rides: [ride(1), ride(3)] }));
  const reload = () => {
    // (as the page leaves them: `openApp` closes the one before first)
    const tab = Object.fromEntries(Object.entries(sessionStorage));
    return openApp(KOELN_DUESSELDORF, { keepStorage: true, tab, now: "2026-11-20T18:00:00Z" });
  };
  const again = await reload();
  await waitFor(() => expect(again.$(".follow-step")?.textContent).toContain("Get off at"));
  await click(button("End trip"));
  await waitFor(() => expect(again.$(".following")).toBeNull());
  expect((await reload()).$(".following")).toBeNull();
});

test("a train is as late as it was while the live data is gone, also on a page opened again", async () => {
  const known = [{ arrival: { time: "2026-11-20T18:00:00Z" } }, {}];
  let answer: Answer = { rides: [ride(1, 6), ride(3)], known };
  const app = await follow(() => answer);
  await waitFor(() => expect(app.text(".follow-way")).toContain("probably miss ICE 118"));
  // (held by the service, which has it from the app)
  const held = { ...ride(1, 6), realTime: false };
  answer = { rides: [held, ride(3)], known, since: "2026-11-20T17:45:00Z" };
  await tick(MIN);
  await waitFor(async () => expect((await app.asked()).known).toEqual(known));
  await waitFor(() =>
    expect(app.text(".following")).toMatch(/delays are those known at .*5:45\sPM/),
  );
  expect(app.text(".follow-step")).toMatch(/RB 48.*\+6/);
  expect(app.$(".follow-when .on-time, .follow-when .late")).toBeNull();
  const tab = Object.fromEntries(Object.entries(sessionStorage));
  const again = await openApp(KOELN_DUESSELDORF, {
    ...{ keepStorage: true, tab, now: "2026-11-20T17:50:00Z", timeZone: "UTC" },
  });
  await waitFor(() => expect(again.$(".following")?.textContent).toContain("No connection"));
  expect(again.$(".following")?.textContent).toMatch(/the times are from 5:45\sPM/);
  expect(again.$(".follow-way")?.textContent).toContain("probably miss ICE 118");
});

test("without live data there is no percentage, also when no time changes", async () => {
  let since: string | undefined;
  const app = await follow(() => ({ rides: [ride(1), ride(3)], ...(since ? { since } : {}) }));
  await waitFor(() => expect(app.text(".follow-there")).toContain("95% sure"));
  since = "2026-11-20T17:45:00Z";
  await tick(MIN);
  await waitFor(() => expect(app.text(".following")).toContain("delays are those known at"));
  expect(app.text(".following")).not.toContain("95%");
  // (and it is back with the next answer that has live times)
  since = undefined;
  await tick(MIN);
  await waitFor(() => expect(app.text(".follow-there")).toContain("95% sure"));
});

test("a trip that was ended in another tab doesn't come back with this tab's next answer", async () => {
  let late = 0;
  const app = await follow(() => ({ rides: [ride(1, late), ride(3)] }));
  const kept = () => localStorage.getItem("owm:following");
  await waitFor(() => expect(kept()).toContain("tripId"));
  await act(async () => {
    localStorage.setItem("owm:following", "null");
    window.dispatchEvent(new StorageEvent("storage", { key: "owm:following" }));
  });
  late = 3;
  await tick(MIN);
  await waitFor(() => expect(app.text(".follow-step")).toContain("6:55"));
  expect(kept()).toBe("null");
});

test("a way that arrives after midnight says which day that is", async () => {
  const [first, ...more] = other.legs;
  const legs = [first, ...more].map((l) =>
    "tripId" in (l as object)
      ? { ...l, startTime: "2026-11-20T22:30:00Z", endTime: "2026-11-20T23:20:00Z" }
      : l,
  );
  const app = await follow(() => ({
    ...{ rides: [ride(1), ride(3)], better: true, way: { ...other, legs } },
  }));
  await waitFor(() =>
    expect(app.text(".follow-way .leg-stops")).toMatch(/^11:30\sPM.*Sat, Nov 21.*12:20\sAM/),
  );
});

test("a departure is live only when that stop's is, not when the arrival is", async () => {
  const leg = ride(1) as Leg;
  const from = { ...leg.from, departureTimestampReason: "NO_RT_DATA" };
  const to = { ...leg.to, arrivalTimestampReason: "PROPAGATED" };
  const app = await follow(() => ({ rides: [{ ...leg, from, to }, ride(3)] }));
  await waitFor(() => expect(app.$(".follow-then .on-time, .legs .on-time")).not.toBeNull());
  expect(app.$(".follow-step .on-time")).toBeNull();
  await tick(8 * MIN);
  expect(app.$(".follow-step > .follow-when .on-time")).not.toBeNull();
});

test("without measured delays there is no percentage", async () => {
  const app = await follow(() => ({ rides: [ride(1), ride(3)], guessed: true }));
  await waitFor(() => expect(app.text(".follow-there")).toMatch(/Probably there by .*a guess/));
  expect(app.text(".following")).not.toContain("95%");
});

test("a trip found with long walks is followed with them", async () => {
  const app = await follow(() => ({ rides: [ride(1), ride(3)] }), {
    plan: (url) =>
      new URL(url).searchParams.get("maxPreTransitTime") === "2700"
        ? connections
        : { ...connections, itineraries: [] },
  });
  await waitFor(async () => expect(new URLSearchParams((await app.asked()).query).get("maxPreTransitTime")).toBe("2700")); // biome-ignore format: a row
});

test("a way that wasn't checked for steps says so", async () => {
  const legs = other.legs.map((l, i) => (i ? l : { ...l, stepsUnchecked: true }));
  const app = await follow(() => ({
    ...{ rides: [ride(1), ride(3)], better: true, way: { ...other, legs } },
  }));
  await waitFor(() =>
    expect(app.text(".follow-way")).toMatch(/ICE 104.*Couldn’t check for steps to the first stop/),
  );
});

test.each([
  ["FLEX", "43", "needs advance booking"],
  ["BUS", "AST 43", "whether advance booking is needed"],
])("another way by a bus that has to be booked says so (%s)", async (mode, displayName, says) => {
  const legs = other.legs.map((l) => (l.tripId ? { ...l, mode, displayName } : l));
  const app = await follow(() => ({
    ...{ rides: [ride(1), ride(3)], better: true, way: { ...other, legs } },
  }));
  await waitFor(() => expect(app.text(".follow-way .leg-alert")).toContain(says));
});

test("a day before, its times say so, and hardly anything is asked for", async () => {
  const app = await follow(() => ({ rides: [ride(1), ride(3)] }), { now: "2026-11-19T17:45:00Z" });
  const asked = () => app.requests.filter((r) => r.url.endsWith(FOLLOW)).length;
  await waitFor(() => expect(app.text(".follow-there")).toContain("95% sure"));
  const first = asked();
  expect(app.text(".follow-step")).toMatch(/Friday, November 20.*Leave at Fri, Nov 20/);
  expect(app.text(".follow-there")).toMatch(/There at Fri, Nov 20/);
  await tick(20 * MIN);
  expect(asked()).toBe(first);
  await tick(11 * MIN);
  await waitFor(() => expect(asked()).toBe(first + 1));
});

test("a trip that is over is deleted", async () => {
  const app = await follow(() => ({ rides: [ride(1), ride(3)] }));
  const asked = () => app.requests.filter((r) => r.url.endsWith(FOLLOW)).length;
  const kept = () => localStorage.getItem("owm:following");
  await waitFor(() => expect(kept()).toContain("tripId"));
  const stored = JSON.parse(kept() ?? "");
  // (an hour after they should have been there it is asked for now and then only)
  await tick(105 * MIN);
  const before = asked();
  await tick(20 * MIN);
  expect(asked() - before).toBeLessThanOrEqual(1);
  await tick(100 * MIN);
  expect(kept()).toBe("null");
  // also by a page that opens long after it, whatever it shows
  await openApp("/", { now: "2026-11-21T08:00:00Z", stored: { following: stored } });
  expect(kept()).toBe("null");
});

test("following is part of the trial: only with the chances switched on", async () => {
  const app = await openApp(KOELN_DUESSELDORF, {
    routes: { ...driveRoutes, [PLAN]: connections },
  });
  await waitFor(() => expect(app.$$(".itinerary-option")).toHaveLength(3));
  expect(screen.queryByRole("button", { name: "Follow this trip" })).toBeNull();
});
