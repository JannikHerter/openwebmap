// @vitest-environment page
import { expect, test, vi } from "vitest";
import {
  type AppOptions,
  act,
  button,
  click,
  goBack,
  goForward,
  openApp,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import connections from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import type { MotisLeg } from "./motis.ts";

const PLAN = "/api/transit/v6/plan";
const TRIP = "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit";
const SHARING = `${TRIP}&rent=1`;
/** A few minutes before the recorded connections leave. */
const NOW = "2026-11-20T17:45:00Z";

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
async function openTrip(url: string, reply: (url: URL) => Reply, options: AppOptions = {}) {
  const app = await openApp(url, {
    ...options,
    routes: { ...driveRoutes, ...options.routes, [PLAN]: (_request, at) => reply(at) },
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

const chances = (min: number) => ({
  trips: connections.itineraries.map(({ endTime }) => {
    const sure = new Date(Date.parse(endTime) + min * 60_000).toISOString();
    return { chances: { likely: endTime, sure } };
  }),
});

test("each list says how sure its arrivals are, the first without waiting for the other", async () => {
  const { reply, answer } = later();
  const app = await openTrip(
    SHARING,
    (url) => {
      const plan = reply(url);
      return plan === connections ? { ...connections, chancesId: "first" } : plan;
    },
    {
      now: NOW,
      stored: { "route-options": { sharing: true, chances: true } },
      routes: {
        "/api/transit/v6/chances": (_request: Request, url: URL) =>
          chances(url.searchParams.get("id") === "first" ? 9 : 20),
      },
    },
  );
  const sure = () => app.lists().map((rows) => rows.map((r) => /95% sure by/.test(r.textContent)));
  await waitFor(() => expect(sure()).toEqual([[true, true, true]]));
  const before = app.lists()[0]?.map((r) => r.textContent);
  answer({ ...withBikes(), chancesId: "with-bikes" });
  await waitFor(() => expect(sure()).toEqual([Array(3).fill(true), Array(3).fill(true)]));
  expect(app.lists()[0]?.map((r) => r.textContent)).toEqual(before);
});

test("the trips without shared bikes come first, and those with them in a list of their own", async () => {
  const { reply, answer } = later();
  const app = await openTrip(SHARING, reply, { now: NOW });
  const { $, $$, plans, counts, line, selected } = app;
  await waitFor(() => expect(counts()).toEqual([3]));
  expect(line()).toBe("Shared bikes and scootersLooking for trips…");
  expect($(".sharing-line")?.getAttribute("role")).toBe("status");
  await waitFor(() => expect(plans().map(asksForBikes)).toEqual([false, true]));
  const before = app.lists()[0];
  await click(before?.[1]);
  /** All there is but the credits, the last line: buttons too, to pin the route for example. */
  const shown = [...($(".transit-results")?.children ?? [])].slice(0, -1);
  expect(shown.map((el) => el.textContent)).toContain("Pin route");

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
  // and what comes is below everything
  const now = [...($(".transit-results")?.children ?? [])];
  expect(now.slice(0, shown.length)).toEqual(shown);
  expect(now[shown.length]).toBe($(".sharing-title"));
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

/** (No layout here.) The panel is `high()` px high, the line is `above()` px down in the panel, and the second list 608 px under it. */
function layOut(above: () => number, high = () => 600) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const under = this.className === "sharing-title" ? 608 : 0;
    const placed = under || this.matches(".sharing-line button");
    const scrolled = this.closest(".panel-body")?.scrollTop ?? 0;
    const height = this.matches(".panel-body") ? high() : 40;
    return new DOMRect(0, placed ? above() + under - scrolled : 0, 300, height);
  });
}

test("the line above the connections leads to the list with shared bikes, and Back returns", async () => {
  const app = await openTrip(SHARING, (url) => (asksForBikes(url) ? withBikes() : connections));
  await waitFor(() => expect(app.counts()).toEqual([3, 3]));
  const panel = app.$(".panel-body") as HTMLElement;
  panel.scrollTop = 120;
  layOut(() => 300);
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

test("a failed page of the shared list can be retried on its own", async () => {
  let failed = false;
  const app = await openTrip(SHARING, (url) => {
    if (!asksForBikes(url)) return connections;
    if (!url.searchParams.has("pageCursor")) return withBikes();
    if (failed) return connections; // no trips with bikes in that interval
    failed = true;
    return new Response("", { status: 429 });
  });
  await waitFor(() => expect(app.counts()).toEqual([3, 3]));
  const more = () => screen.getAllByText("Later connections")[1];
  await click(more());
  expect(app.$('[role="alert"]')?.textContent).toContain("too many requests");
  expect(app.line()).toContain("3 trips");
  await click(more());
  expect(await screen.findByText(/No new connections/)).toBeTruthy();
  expect(app.$('[role="alert"]')).toBeNull();
  expect(app.counts()).toEqual([3, 3]);
  expect(
    app
      .asked(PLAN)
      .slice(-2)
      .map((u) => u.searchParams.get("pageCursor")),
  ).toEqual(["bikes-later", "bikes-later"]);
});

test("a page of the first list leaves the order of the second one", async () => {
  // a ride all the way leaves before the others and is there after them
  const slow = withBikes((plan) => {
    const [first] = structuredClone(plan.itineraries);
    if (!first) return;
    const ride = { ...first, endTime: moved(first.endTime, 60), legs: first.legs.slice(-1) };
    Object.assign(plan, { direct: [ride] });
  });
  const held = later();
  const app = await openTrip(SHARING, (url) => {
    if (asksForBikes(url)) return slow;
    return url.searchParams.has("pageCursor") ? held.promise : connections;
  });
  await waitFor(() => expect(app.counts()).toEqual([3, 4]));
  const texts = () => app.lists()[1]?.map((row) => row.textContent);
  const before = texts();
  await click(screen.getAllByText("Later connections")[0] as HTMLElement);
  await waitFor(() => expect(screen.getAllByText("Later connections")).toHaveLength(1));
  held.answer({ ...connections, itineraries: [], nextPageCursor: "LATER|2" });
  await waitFor(() => expect(screen.getAllByText("Later connections")).toHaveLength(2));
  expect(texts()).toEqual(before);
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

test("a way on foot found first is left when the search with shared bikes fails or has none", async () => {
  const [trip] = connections.itineraries;
  const walk = { ...trip, legs: trip?.legs.slice(0, 1) };
  const none = { ...connections, itineraries: [], direct: [] };
  for (const whole of [new Response("", { status: 503 }), none]) {
    const app = await openTrip(SHARING, (url) =>
      asksForBikes(url) ? whole : { ...none, direct: [walk] },
    );
    await waitFor(() => expect(app.counts()).toEqual([1]));
    expect(app.line()).toBeUndefined();
    expect(app.$("[role=alert]")).toBeNull();
  }
});

test("when the trips with shared bikes come first, the others follow without moving them", async () => {
  const ordinary = later();
  const estimates = later();
  const app = await openTrip(
    SHARING,
    (url) => {
      if (!isList(url)) return connections;
      return asksForBikes(url) ? { ...withBikes(), chancesId: "bikes" } : ordinary.promise;
    },
    {
      now: NOW,
      stored: { "route-options": { sharing: true, chances: true } },
      routes: {
        "/api/transit/v6/chances": (_request: Request, url: URL) =>
          url.searchParams.get("id") === "bikes" ? estimates.promise : chances(9),
      },
    },
  );
  // it has the service to itself at first
  await tick(400);
  expect(app.plans().map(asksForBikes)).toEqual([false]);
  await tick(300);
  await waitFor(() => expect(app.counts()).toEqual([3]));
  expect(app.plans().map(asksForBikes)).toEqual([false, true]);
  const [rides] = app.lists();
  await click(rides?.[1]);
  const details = app.$(".route-details");
  expect(details?.querySelector(".rental-leg")).not.toBeNull();
  await act(async () => ordinary.answer({ ...connections, chancesId: "ordinary" }));
  await waitFor(() => expect(app.lists()[1]?.[0]?.textContent).toContain("95% sure by"));
  await act(async () => estimates.answer(chances(20)));
  await waitFor(() => expect(app.lists()[0]?.[0]?.textContent).toContain("95% sure by"));
  expect(app.counts()).toEqual([3, 3]);
  expect(app.lists()[0]).toEqual(rides);
  expect(app.selected()).toBe(1);
  expect(app.$(".route-details")).toBe(details);
  expect(app.line()).toContain("More trips without rentals");
  expect(app.$(".sharing-title")?.textContent).toBe("More trips without rentals");
  await click(app.lists()[1]?.[0]);
  expect(app.selected()).toBe(3);
  expect(app.$(".rental-leg")).toBeNull();
});

test("a mixed answer keeps its pages and only missing trips are added to the other list", async () => {
  const ordinary = later();
  const mixed = withBikes((plan) => {
    plan.itineraries.push(...connections.itineraries.slice(0, 1));
  });
  const app = await openTrip(
    SHARING,
    (url) => {
      if (!isList(url)) return connections;
      const plan = asksForBikes(url) ? mixed : connections;
      if (url.searchParams.has("pageCursor"))
        return JSON.parse(JSON.stringify(plan).replaceAll("2026-11-20T", "2026-11-21T"));
      return asksForBikes(url) ? plan : ordinary.promise;
    },
    { now: NOW },
  );
  await tick(700);
  await waitFor(() => expect(app.counts()).toEqual([4]));
  // Even the page requested before the second answer belongs to the mixed list.
  await click(button("Later connections"));
  await waitFor(() => expect(app.counts()).toEqual([8]));
  expect(app.plans().at(-1)?.searchParams.get("pageCursor")).toBe("bikes-later");
  expect(asksForBikes(app.plans().at(-1) as URL)).toBe(true);
  await act(async () => ordinary.answer(connections));
  await waitFor(() => expect(app.counts()).toEqual([8, 2]));
  const [shown] = app.lists();
  await click(screen.getAllByText("Later connections")[1]);
  await waitFor(() => expect(app.counts()).toEqual([8, 4]));
  expect(app.plans().at(-1)?.searchParams.get("pageCursor")).toBe(connections.nextPageCursor);
  expect(asksForBikes(app.plans().at(-1) as URL)).toBe(false);
  expect(app.lists()[0]).toEqual(shown);
});

test("an answer without rental legs is shown once when it comes first", async () => {
  const ordinary = later();
  const app = await openTrip(
    SHARING,
    (url) => (asksForBikes(url) ? connections : ordinary.promise),
    {
      now: NOW,
    },
  );
  await tick(700);
  await waitFor(() => expect(app.counts()).toEqual([3]));
  await act(async () => ordinary.answer(connections));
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

test("a question changed at once never asks for shared bikes", async () => {
  const app = await openTrip(SHARING, (url) => (isList(url) ? later().promise : connections), {
    now: NOW,
  });
  await tick(400);
  await click(app.$(".options-toggle"));
  await click(screen.getByLabelText("Shared bikes and scooters"));
  await tick(1000);
  const asked = app.requests.map((r) => new URL(r.url)).filter((at) => at.pathname === PLAN);
  expect(asked.filter((at) => isList(at) && asksForBikes(at))).toEqual([]);
});

/** Both lists are there. `jump`: to the second one. */
async function openBoth(options: AppOptions = {}) {
  const reply = (url: URL) => (asksForBikes(url) ? withBikes() : connections);
  const app = await openTrip(SHARING, reply, options);
  await waitFor(() => expect(app.counts()).toEqual([3, 3]));
  const atList = () => history.state.owm.atSharing !== undefined;
  const jump = async () => {
    await click(button(/^Shared bikes and scooters/));
    await waitFor(() => expect(atList()).toBe(true));
  };
  const tap = () =>
    act(async () => {
      app.map.pointer("click", [6.9, 51.1]);
    });
  return { ...app, atList, jump, tap };
}

test("on a phone the arrow leads from a place over the second list to the trip, not around", async () => {
  const { $, atList, jump, tap } = await openBoth({ mobile: true });
  const panel = () => $(".panel-body") as HTMLElement;
  let above = 400;
  layOut(() => above);
  panel().scrollTop = 350;
  await jump();
  const pushed = vi.spyOn(history, "pushState");
  await tap();
  await waitFor(() => expect($(".place-card")).not.toBeNull());
  expect(pushed).toHaveBeenCalledTimes(1);
  // (the options were open, and are closed when the trip comes back)
  above = 160;
  await click(button("Back"));
  await waitFor(() => expect($(".sharing-line")).not.toBeNull());
  expect(atList()).toBe(true);
  await click(button("Back"));
  await waitFor(() => expect(atList()).toBe(false));
  expect($(".place-card")).toBeNull();
  expect($(".sharing-line")).not.toBeNull();
  // where the line was before the way to the second list
  expect(panel().scrollTop).toBe(110);
  expect(pushed).toHaveBeenCalledTimes(1);
});

test("Back shows the line above the connections in a panel that got lower meanwhile", async () => {
  const { $, atList, jump, tap } = await openBoth({ mobile: true });
  const panel = () => $(".panel-body") as HTMLElement;
  let high = 500;
  layOut(
    () => 700,
    () => high,
  );
  // 440 px under the panel's top
  panel().scrollTop = 260;
  await jump();
  await tap();
  await waitFor(() => expect($(".place-card")).not.toBeNull());
  high = 300;
  await goBack();
  await waitFor(() => expect($(".sharing-line")).not.toBeNull());
  await goBack();
  await waitFor(() => expect(atList()).toBe(false));
  expect(700 - panel().scrollTop).toBe(130);
});

test("beside a small card the way to the second list is a page too", async () => {
  const { $, atList, jump, tap, counts } = await openBoth();
  await tap();
  await waitFor(() => expect($(".trip-card")).not.toBeNull());
  await jump();
  expect($(".trip-card")).toBeNull();
  await goBack();
  await waitFor(() => expect($(".trip-card")).not.toBeNull());
  expect(atList()).toBe(false);
  await goForward();
  await waitFor(() => expect($(".sharing-title")).toBe(document.activeElement));
  expect(atList()).toBe(true);
  expect($(".trip-card")).toBeNull();
  await goBack();
  await waitFor(() => expect($(".trip-card")).not.toBeNull());
  expect(atList()).toBe(false);
  await goBack();
  await waitFor(() => expect($(".trip-card")).toBeNull());
  expect(atList()).toBe(false);
  expect(counts()).toEqual([3, 3]);
});

test("a small card closed after the way back to the trip doesn't lead to the second list again", async () => {
  const { $, atList, jump, tap } = await openBoth();
  await jump();
  await tap();
  await waitFor(() => expect($(".trip-card")).not.toBeNull());
  await click($(".directions-panel [aria-label=Back]"));
  await click($(".trip-card [aria-label=Close]"));
  await waitFor(() => expect($(".trip-card")).toBeNull());
  await act(async () => {});
  expect(atList()).toBe(false);
  expect($(".sharing-title")).not.toBe(document.activeElement);
});

test("another question or a refresh at the second list adds no page", async () => {
  const { $, atList, jump, counts } = await openBoth();
  const pushed = vi.spyOn(history, "pushState");
  await jump();
  expect(pushed).toHaveBeenCalledTimes(1);
  await click($("[data-mode=bicycle]"));
  await waitFor(() => expect(atList()).toBe(false));
  expect(pushed).toHaveBeenCalledTimes(1);
  // Back (which counts from 0): the trip by public transport, looked for again
  await goBack();
  await waitFor(() => expect(counts()).toEqual([3, 3]));
  expect(atList()).toBe(false);
  expect(pushed).toHaveBeenCalledTimes(0);

  await jump();
  await click(button("Refresh route"));
  await waitFor(() => expect(atList()).toBe(false));
  await waitFor(() => expect(counts()).toEqual([3, 3]));
  expect(pushed).toHaveBeenCalledTimes(1);
});

const moved = (iso: string, min: number) =>
  new Date(Date.parse(iso) + min * 60_000).toISOString().replace(".000", "");

test("the line goes by the delays known by now", async () => {
  // one trip: the direct train, 20 minutes sooner
  const bikes = withBikes((plan) => {
    const trip = JSON.stringify(plan.itineraries[1]);
    const sooner = trip.replace(/2026-11-20T\d\d:\d\d:00Z/g, (iso) => moved(iso, -20));
    plan.itineraries = [JSON.parse(sooner)];
  });
  const train = bikes.itineraries[0]?.legs[1] as unknown as MotisLeg;
  let late = 0;
  let cancelled = false;
  const app = await openTrip(SHARING, (url) => (asksForBikes(url) ? bikes : connections), {
    now: "2026-11-20T17:40:00Z",
    routes: {
      "/api/transit/v6/trip": () => {
        const from = { ...train.from, departure: moved(train.startTime, late) };
        const to = { ...train.to, arrival: moved(train.endTime, late) };
        return { legs: [{ ...train, from, to, realTime: true, cancelled }] };
      },
    },
  });
  await waitFor(() => expect(app.line()).toMatch(/1 trip, 25 min · there 12 min sooner$/));
  await click(app.lists()[1]?.[0]);
  late = 15;
  await tick(60_000);
  await waitFor(() => expect(app.line()).toMatch(/1 trip, 25 min$/));
  // it stays in the list, but is nothing to go for
  cancelled = true;
  await tick(60_000);
  await waitFor(() => expect(app.line()).toMatch(/No longer possible$/));
});

test("the line has room for the longest text there can be", async () => {
  // the others leave in an hour and three quarters, a slow one with a shared bike at once
  const late = structuredClone(connections);
  for (const it of late.itineraries) {
    it.startTime = moved(it.startTime, 100);
    it.endTime = moved(it.endTime, 100);
    it.duration = 45 * 60;
  }
  const slow = withBikes((plan) => {
    for (const it of plan.itineraries) it.duration = 72 * 60;
  });
  const app = await openTrip(
    `${SHARING}&at=2026-11-20T17:45:00Z`,
    (url) => (asksForBikes(url) ? slow : late),
    { now: NOW },
  );
  await waitFor(() =>
    expect(app.line()).toContain("3 trips from 1 h 12 min · there 1 h 40 min sooner"),
  );
  const rooms = app.$$("[data-room]").map((el) => el.dataset.room);
  expect(rooms).toContain("20 trips from 2 h 58 min · there 2 h 58 min sooner");
});

test("the line counts only the trips that still work", async () => {
  const bikes = withBikes((plan) => {
    Object.assign(plan.itineraries[1]?.legs[1] ?? {}, { cancelled: true });
  });
  const app = await openTrip(SHARING, (url) => (asksForBikes(url) ? bikes : connections));
  await waitFor(() => expect(app.counts()).toEqual([3, 3]));
  expect(app.line()).toMatch(/2 trips from 28 min/);
});

test("trips with shared bikes only on a later page are found from the first list", async () => {
  const app = await openTrip(SHARING, (url) => {
    if (!url.searchParams.has("pageCursor")) return connections;
    const page = JSON.stringify(asksForBikes(url) ? withBikes() : connections);
    return JSON.parse(page.replaceAll("2026-11-20T", "2026-11-21T"));
  });
  await waitFor(() => expect(app.line()).toContain("No trips found"));
  await click(screen.getByText("Later connections"));
  await waitFor(() => expect(app.counts()).toEqual([6, 3]));
  expect(app.line()).toContain("3 trips");
});

test("a page asked for while shared bikes are looked for is looked at for them as well", async () => {
  const first = later();
  const next = (plan: Plan) =>
    JSON.parse(JSON.stringify(plan).replaceAll("2026-11-20T", "2026-11-21T"));
  const app = await openTrip(SHARING, (url) => {
    if (!url.searchParams.has("pageCursor")) return first.reply(url);
    return next(asksForBikes(url) ? withBikes() : connections);
  });
  await waitFor(() => expect(app.counts()).toEqual([3]));
  await click(screen.getByText("Later connections"));
  await waitFor(() => expect(app.counts()).toEqual([6]));
  first.answer(connections);
  await waitFor(() => expect(app.counts()).toEqual([6, 3]));
});

test("neither a place opened over the trip nor another page gives that search up", async () => {
  const held = later();
  const app = await openTrip(
    SHARING,
    (url) => {
      const page = url.searchParams.has("pageCursor");
      if (page && asksForBikes(url)) return held.promise;
      return page ? { ...connections, itineraries: [] } : connections;
    },
    { mobile: true },
  );
  await waitFor(() => expect(app.line()).toContain("No trips found"));
  const asked = () =>
    app.requests.filter((r) => /pageCursor.*RENTAL|RENTAL.*pageCursor/.test(r.url));
  await click(screen.getByText("Later connections"));
  await waitFor(() => expect(asked()).toHaveLength(1));
  await click(screen.getByText("Earlier connections"));
  await waitFor(() => expect(app.requests.at(-1)?.url).toContain("EARLIER"));
  await act(async () => {
    app.map.pointer("click", [6.9, 51.1]);
  });
  await waitFor(() => expect(app.$(".place-card")).not.toBeNull());
  // the first one is still under way, and the second waits for it
  expect(asked().map((r) => r.signal.aborted)).toEqual([false]);
  held.answer(withBikes());
  await goBack();
  await waitFor(() => expect(app.counts()).toEqual([3, 3]));
});

/** Two pages asked for while there are no trips with shared bikes yet; their pages wait. */
async function openPaged() {
  const held = [later(), later()];
  let sent = 0;
  let refused = false;
  const app = await openTrip(SHARING, (url) => {
    const page = url.searchParams.has("pageCursor");
    if (page && asksForBikes(url)) return held[sent++]?.promise ?? withBikes();
    if (refused) return Promise.reject(new Error("offline"));
    return page ? { ...connections, itineraries: [] } : connections;
  });
  await waitFor(() => expect(app.line()).toContain("No trips found"));
  await click(screen.getByText("Later connections"));
  await waitFor(() => expect(sent).toBe(1));
  await click(screen.getByText("Later connections"));
  await act(async () => {});
  return {
    ...app,
    held,
    sent: () => sent,
    refuse: () => {
      refused = true;
    },
  };
}

test("a failed check for shared bikes is distinct from finding none on a new page", async () => {
  const app = await openTrip(SHARING, (url) => {
    if (!url.searchParams.has("pageCursor")) return connections;
    if (asksForBikes(url)) return new Response("", { status: 503 });
    return JSON.parse(JSON.stringify(connections).replaceAll("2026-11-20T", "2026-11-21T"));
  });
  await waitFor(() => expect(app.line()).toContain("No trips found"));
  await click(button("Later connections"));
  await waitFor(() => expect(app.counts()).toEqual([6]));
  await waitFor(() => expect(app.line()).toContain("Couldn't be checked"));
  expect(app.$('[role="alert"]')).toBeNull();
});

test("after a page that failed the next one is asked for", async () => {
  const app = await openPaged();
  expect(app.sent()).toBe(1);
  app.held[0]?.answer(Promise.reject(new Error("offline")));
  await waitFor(() => expect(app.sent()).toBe(2));
  app.held[1]?.answer(withBikes());
  await waitFor(() => expect(app.counts()).toEqual([3, 3]));
});

test("a refresh that fails isn't followed by a page of the old list", async () => {
  const app = await openPaged();
  app.refuse();
  await click(button("Refresh route"));
  await waitFor(() => expect(app.lists()).toHaveLength(0));
  for (const page of app.held) page.answer(withBikes());
  await act(async () => {});
  await act(async () => {});
  expect(app.lists()).toHaveLength(0);
  expect(app.sent()).toBe(1);
});

test("the second list changes nothing in the first: neither its dates nor its note", async () => {
  const { reply, answer } = later();
  const app = await openTrip(SHARING, reply, {
    now: NOW,
    timeZone: "Europe/Berlin",
    stored: { "preferred-transit-modes": ["subway"] },
  });
  await waitFor(() => expect(app.counts()).toEqual([3]));
  const note = "No trips without shared vehicles use your preferred modes";
  const shown = () => app.$(".transit-results")?.textContent;
  expect(shown()).toContain(note);
  const [first] = app.lists();
  answer(
    withBikes((plan) => {
      Object.assign(plan.itineraries[0]?.legs[1] ?? {}, { mode: "SUBWAY" });
      Object.assign(plan.itineraries[2] ?? {}, { startTime: "2026-11-21T18:15:00Z" });
    }),
  );
  await waitFor(() => expect(app.counts()).toEqual([3, 3]));
  expect(shown()).toContain(note);
  const dates = app.$$(".route-list").map((list) => list.querySelectorAll(".route-date").length);
  expect(dates).toEqual([0, 2]);
  expect(app.lists()[0]).toEqual(first);
});

test("in a wheelchair or with a bike along there is one search", async () => {
  for (const option of ["wc=1", "bikes=1"]) {
    const app = await openTrip(`${SHARING}&${option}`, () => connections);
    await waitFor(() => expect(app.counts()).toEqual([3]));
    expect(app.plans()).toHaveLength(1);
    expect(app.line()).toBeUndefined();
  }
});
