// @vitest-environment page
import { expect, test, vi } from "vitest";
import { button, click, goBack, openApp, screen, tick, waitFor } from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import connections from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import type { MotisLeg } from "./motis.ts";

const PLAN = "/api/transit/v6/plan";
const TRIP = "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit";
const SHARING = `${TRIP}&rent=1`;

type Plan = typeof connections;

/** The recorded connections, as the service answers with shared bikes: the last walk is a ride. */
function withBikes(change: (plan: Plan) => void = () => {}): Plan {
  const plan = structuredClone(connections);
  for (const it of plan.itineraries) {
    const walk = it.legs.at(-1) as unknown as MotisLeg;
    Object.assign(walk, {
      mode: "RENTAL",
      distance: 1200,
      duration: 300,
      rental: {
        systemName: "nextbike Köln",
        formFactor: "BICYCLE",
        fromStationName: "Düsseldorf Hbf",
        rentalUriWeb: "https://nextbike.example/42",
      },
    } satisfies Partial<MotisLeg>);
  }
  plan.previousPageCursor = "bikes-earlier";
  plan.nextPageCursor = "bikes-later";
  change(plan);
  return plan;
}

const asksForBikes = (url: URL) => url.searchParams.get("directModes") === "WALK,RENTAL";
/** (the Transit tab's time is a plan of its own) */
const isList = (url: URL) => url.searchParams.get("numItineraries") !== "1";

type Reply = object | Promise<object>;

/** The app with answers for the plan without shared vehicles and, later, for the one with them. */
async function openTrip(url: string, reply: (url: URL) => Reply, now?: string) {
  const app = await openApp(url, {
    ...(now ? { now } : {}),
    routes: { ...driveRoutes, [PLAN]: (_request, at) => reply(at) },
  });
  const { $, $$ } = app;
  const lists = () =>
    $$(".route-list").map((ul) => [...ul.querySelectorAll(".itinerary-option")] as HTMLElement[]);
  return {
    ...app,
    /** The plans asked for and not given up (React's strict mode asks twice). */
    plans: () =>
      app.requests
        .filter((r) => !r.signal.aborted)
        .map((r) => new URL(r.url))
        .filter((at) => at.pathname === PLAN && isList(at)),
    lists,
    counts: () => lists().map((rows) => rows.length),
    line: () => $(".sharing-line")?.textContent,
    selected: () =>
      $$(".itinerary-option").findIndex((el) => el.getAttribute("aria-pressed") === "true"),
  };
}

/** Answers the plan with shared vehicles only when told to. */
function later() {
  let resolve: (answer: object) => void = () => {};
  const promise = new Promise<object>((done) => {
    resolve = done;
  });
  const reply = (url: URL): Reply => (isList(url) && asksForBikes(url) ? promise : connections);
  return { reply, promise, answer: (plan: object) => resolve(plan) };
}

test("the trips without shared bikes come first, and those with them in a list of their own", async () => {
  const { reply, answer } = later();
  const app = await openTrip(SHARING, reply, "2026-11-20T17:45:00Z");
  const { $, $$, plans, counts, line, selected } = app;
  await waitFor(() => expect(counts()).toEqual([3]));
  expect(line()).toBe("Shared bikes and scootersLooking for trips…");
  expect($(".sharing-line")?.getAttribute("role")).toBe("status");
  await waitFor(() => expect(plans().map(asksForBikes)).toEqual([false, true]));
  const before = app.lists()[0];
  await click(before?.[1]);

  // half an hour sooner there than the quickest without
  answer(
    withBikes((plan) => {
      const [first] = plan.itineraries;
      const end = Date.parse(connections.itineraries[0]?.endTime ?? "") - 30 * 60_000;
      Object.assign(first ?? {}, { duration: 600, endTime: new Date(end).toISOString() });
    }),
  );
  await waitFor(() => expect(counts()).toEqual([3, 3]));
  // the first list is as it was: the same rows, the chosen one still open
  expect(app.lists()[0]).toEqual(before);
  expect(selected()).toBe(1);
  expect($(".rental-leg")).toBeNull();
  expect(line()).toMatch(/3 trips from 10 min · there 30 min sooner$/);

  const [ride] = app.lists()[1] ?? [];
  expect(ride?.querySelector(".rental-chip")).not.toBeNull();
  await click(ride);
  const leg = $(".rental-leg");
  expect(leg?.textContent).toContain("nextbike Köln");
  expect(leg?.textContent).toContain("1.2 km");
  expect(leg?.querySelector("a")?.href).toBe("https://nextbike.example/42");
  expect($(".transit-attribution")?.textContent).toMatch(/nextbike|MobiData BW/);
  expect($$(".transit-attribution")).toHaveLength(1);
});

test("the line above the connections leads to the list with shared bikes, and Back returns", async () => {
  const app = await openTrip(SHARING, (url) => (asksForBikes(url) ? withBikes() : connections));
  await waitFor(() => expect(app.counts()).toEqual([3, 3]));
  const panel = app.$(".panel-body") as HTMLElement;
  panel.scrollTop = 120;
  // (no layout here: the list is 780 px below the panel's top unless the panel is scrolled)
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const top = this.className === "sharing-title" ? 908 - panel.scrollTop : 0;
    return new DOMRect(0, top, 300, 40);
  });
  const line = button(/^Shared bikes and scooters/);
  const there = () => document.activeElement?.className;
  await click(line);
  await waitFor(() => expect(there()).toBe("sharing-title"));
  expect(panel.scrollTop).toBe(900);
  // scrolled away and tapped again
  panel.scrollTop = 0;
  await click(line);
  expect(panel.scrollTop).toBe(900);
  const [, rides] = app.lists();
  await click(rides?.[1]);

  await goBack();
  await waitFor(() => expect(document.activeElement).toBe(line));
  expect(panel.scrollTop).toBe(120);
  // still the trip, with what was chosen
  expect(app.selected()).toBe(4);
  // the arrow does the same
  await click(line);
  await waitFor(() => expect(there()).toBe("sharing-title"));
  await click(button("Back"));
  await waitFor(() => expect(document.activeElement).toBe(line));
  expect(app.plans()).toHaveLength(2);
});

test("each list has pages of its own", async () => {
  const shifted = (plan: Plan, days: number) => {
    const text = JSON.stringify(plan).replaceAll("2026-11-20T", `2026-11-${20 + days}T`);
    return JSON.parse(text) as Plan;
  };
  const app = await openTrip(SHARING, (url) => {
    const plan = asksForBikes(url) ? withBikes() : connections;
    return url.searchParams.has("pageCursor") ? shifted(plan, 1) : plan;
  });
  await waitFor(() => expect(app.counts()).toEqual([3, 3]));
  const cursors = () => app.plans().map((url) => url.searchParams.get("pageCursor"));
  const [more, moreBikes] = screen.getAllByText("Later connections");
  await click(moreBikes);
  await waitFor(() => expect(app.counts()).toEqual([3, 6]));
  expect(cursors().at(-1)).toBe("bikes-later");
  expect(app.plans().map(asksForBikes)).toEqual([false, true, true]);
  await click(more);
  await waitFor(() => expect(app.counts()).toEqual([6, 6]));
  expect(cursors().at(-1)).toBe(connections.nextPageCursor);
  expect(asksForBikes(app.plans().at(-1) as URL)).toBe(false);
});

test("without trips by shared bike, or when that search fails, the list stays without an error", async () => {
  const none = await openTrip(SHARING, () => connections);
  await waitFor(() => expect(none.line()).toContain("No trips found"));
  expect(none.counts()).toEqual([3]);

  const failed = await openTrip(SHARING, (url) =>
    asksForBikes(url) ? new Response("", { status: 503 }) : connections,
  );
  await waitFor(() => expect(failed.line()).toContain("Couldn't be checked"));
  expect(failed.counts()).toEqual([3]);
  expect(failed.$("[role=alert]")).toBeNull();
});

test("without a first list the whole plan is shown as one, or its error", async () => {
  const empty = { ...connections, itineraries: [], direct: [] };
  for (const first of [empty, new Response("", { status: 503 })]) {
    const app = await openTrip(SHARING, (url) => (asksForBikes(url) ? withBikes() : first));
    await waitFor(() => expect(app.counts()).toEqual([3]));
    expect(app.line()).toBeUndefined();
    expect(app.$(".rental-chip")).not.toBeNull();
  }
  const down = await openTrip(SHARING, () => new Response("", { status: 503 }));
  await waitFor(() => expect(down.$("[role=alert]")).not.toBeNull());
});

test("a slow first search doesn't hold up the one with shared bikes for long", async () => {
  const first = later();
  const app = await openTrip(
    SHARING,
    (url) => (!isList(url) ? connections : asksForBikes(url) ? withBikes() : first.promise),
    "2026-11-20T17:45:00Z",
  );
  await tick(700);
  await waitFor(() => expect(app.counts()).toEqual([3]));
  expect(app.plans().map(asksForBikes)).toEqual([false, true]);
  // too late: the whole plan is there
  first.answer(connections);
  await tick(100);
  expect(app.counts()).toEqual([3]);
  expect(app.line()).toBeUndefined();
});

test("another question ends the search with shared bikes of the one before", async () => {
  const app = await openTrip(SHARING, later().reply);
  await waitFor(() => expect(app.plans()).toHaveLength(2));
  await click(app.$(".options-toggle"));
  const option = screen.getByLabelText<HTMLInputElement>("Shared bikes and scooters");
  expect(option.checked).toBe(true);
  // one option on: the Options button says so
  expect(app.$(".options-toggle .chip-value")?.textContent).toBe("1");
  await click(option);
  // off: one search and one list, as ever
  await waitFor(() => expect(app.counts()).toEqual([3]));
  expect(app.line()).toBeUndefined();
  // (the one still running was given up)
  expect(app.plans().map(asksForBikes)).toEqual([false]);
});

test("in a wheelchair or with a bike along there is one search", async () => {
  for (const option of ["wc=1", "bikes=1"]) {
    const app = await openTrip(`${SHARING}&${option}`, () => connections);
    await waitFor(() => expect(app.counts()).toEqual([3]));
    expect(app.plans()).toHaveLength(1);
    expect(app.line()).toBeUndefined();
  }
});
