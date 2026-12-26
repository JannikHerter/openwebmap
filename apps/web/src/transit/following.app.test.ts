// @vitest-environment page
import { expect, test } from "vitest";
import { button, click, goBack, openApp, screen, tick, waitFor } from "../test/app.tsx";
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

interface Answer {
  rides: object[];
  /** They can still take the next ride of their trip. */
  own?: boolean;
  /** The service suggests the ICE 104 at 18:11 instead of it. */
  better?: boolean;
}

/** Follows the first recorded connection, from 17:45 on. `answer`: the service's; none: it is down. */
async function follow(answer: () => Answer | undefined) {
  const app = await openApp(KOELN_DUESSELDORF, {
    now: "2026-11-20T17:45:00Z",
    timeZone: "UTC",
    stored: { "route-options": { chances: true } },
    routes: {
      ...driveRoutes,
      [PLAN]: connections,
      [FOLLOW]: () => {
        const found = answer();
        if (!found) return new Response("", { status: 503 });
        const { rides, own: left = true } = found;
        const itineraries = left ? [own, other] : [other];
        return {
          rides,
          own: left,
          plan: { direct: [], itineraries, chancesId: "a-follow" },
        };
      },
      [CHANCES]: () => {
        const { own: left = true, better = !left } = answer() ?? {};
        const trips = [50, 51].map((min, i) => ({
          chances: { likely: "2026-11-20T18:30:00Z", sure: `2026-11-20T18:${min}:00Z` },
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
  expect(step()).toContain("Walk to your destination");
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
  await click(button("I’m on it after all"));
  await waitFor(() => expect(app.text(".follow-step")).toContain("Düsseldorf Hbf"));
  await waitFor(() => expect(app.$(".follow-way")).toBeNull());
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
  await waitFor(() => expect(again.$(".following")?.textContent).toContain("No live times now"));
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

test("following is part of the trial: only with the chances switched on", async () => {
  const app = await openApp(KOELN_DUESSELDORF, {
    routes: { ...driveRoutes, [PLAN]: connections },
  });
  await waitFor(() => expect(app.$$(".itinerary-option")).toHaveLength(3));
  expect(screen.queryByRole("button", { name: "Follow this trip" })).toBeNull();
});
