// @vitest-environment page
import { expect, test, vi } from "vitest";
import {
  type App,
  button,
  click,
  later,
  openApp,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import intercity from "./fixtures/plan-amsterdam-utrecht.json" with { type: "json" };
import connections from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import board from "./fixtures/stoptimes-koeln-hbf.json" with { type: "json" };

const PLAN = "/api/transit/v6/plan";
const KOELN_DUESSELDORF =
  "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit";

/** The three recorded connections: RB 48 + ICE, then two direct trains. */
async function openPlan(
  change: (plan: typeof connections) => void = () => {},
  url = KOELN_DUESSELDORF,
) {
  const plan = structuredClone(connections);
  change(plan);
  const app = await openApp(url, {
    now: "2026-11-20T17:45:00Z",
    routes: { ...driveRoutes, [PLAN]: plan },
  });
  const { $$ } = app;
  const rows = () => $$(".itinerary-option");
  await waitFor(() => expect(rows()).toHaveLength(3));
  const row = (n: number) => rows()[n] as HTMLElement;
  const rides = () => $$(".legs .transit-leg").map((el) => el.textContent);
  const pressed = () => rows().map((el) => el.getAttribute("aria-pressed") === "true");
  return { ...app, row, rides, pressed };
}

/** A leg of a recorded connection, to change it. */
function leg(legs: object[] | undefined, at: number): object {
  const found = legs?.at(at);
  if (!found) throw new Error("not in the Köln fixture");
  return found;
}

const text = (app: App, selector: string) => app.$(selector)?.textContent;

test("a connection shows its lines and stops, on the map only while the tab is open", async () => {
  const app = await openPlan();
  const { map, $, row } = app;
  expect($('[data-mode="transit"]')?.getAttribute("aria-selected")).toBe("true");
  expect(row(0).querySelector(".line-chip")?.textContent).toBe("RB 48");
  expect(app.rides()).toEqual([
    expect.stringMatching(/Köln Hbf.*Köln Messe\/Deutz/),
    expect.stringMatching(/Köln Messe\/Deutz.*Düsseldorf Hbf/),
  ]);
  expect(text(app, ".transit-attribution")).toContain("all publishers and licences");
  const drawn = () => ["owm-transit", "owm-transit-stops"].map((id) => map.data(id).length > 0);
  await waitFor(() => expect(drawn()).toEqual([true, true]));
  // The trip and its stop labels disappear together when switching modes.
  await click($('[data-mode="auto"]'));
  await waitFor(() => expect(drawn()).toEqual([false, false]));
});

test("a trip to an airport says which terminal it goes to", async () => {
  const walk = (name: string) => async () => {
    const app = await openPlan((plan) => {
      const legs = plan.itineraries[0]?.legs;
      Object.assign(leg(legs, -1), { mode: "WALK", to: { name, lat: 51.2199, lon: 6.7942 } });
    });
    return app.$$(".legs .walk-leg").at(-1)?.textContent;
  };
  expect(await walk("Terminal 2")()).toMatch(/^Walk .*Terminal 2$/);
  // MOTIS' own name for the destination says nothing
  expect(await walk("END")()).not.toContain("END");
});

test("dates separate the days when a connection leaves on another day than searched for", async () => {
  const dates = (app: App) => app.$$(".route-date").map((el) => el.textContent);
  // the recorded connections all leave on the day searched for: the time field has the date
  const sameDay = await openPlan(undefined, `${KOELN_DUESSELDORF}&at=2026-11-20T17:45:00Z`);
  expect(dates(sameDay)).toEqual([]);

  const nextDay = await openPlan(
    (plan) => Object.assign(plan.itineraries[2] ?? {}, { startTime: "2026-11-21T18:15:00Z" }),
    `${KOELN_DUESSELDORF}&at=2026-11-21T18:20:00Z`,
  );
  expect(dates(nextDay)).toEqual(["Friday, November 20", "Saturday, November 21"]);
  const above = (n: number) => nextDay.row(n).previousElementSibling?.textContent;
  expect([above(0), above(1), above(2)]).toEqual([dates(nextDay)[0], undefined, dates(nextDay)[1]]);
  expect(text(nextDay, ".route-summary")).toContain("Fri, Nov 20");
});

test("fewer transfers puts direct trains first without losing the earlier arrival", async () => {
  const { asked, $, row, rides, pressed } = await openPlan();
  expect(row(0).textContent).toContain("RB 48");
  const before = asked(PLAN).length;
  await click($(".options-toggle"));
  const preference = screen.getByLabelText("Fewer transfers");
  await click(preference);
  expect($(".options-toggle .chip-value")?.textContent).toBe("1");
  expect(row(0).textContent).toContain("direct");
  expect(pressed()).toEqual([true, false, false]);
  expect(rides()).toHaveLength(1);
  expect(row(2).textContent).toContain("RB 48");
  await click(row(2));
  expect(rides()).toHaveLength(2);
  await click(preference);
  expect(row(0).textContent).toContain("RB 48");
  expect(pressed()).toEqual([true, false, false]);
  expect(asked(PLAN)).toHaveLength(before);
});

test("trips using a preferred mode come first, also after a reload", async () => {
  // one of the recorded direct trips by metro
  const metroTrip = (plan: typeof connections) => {
    Object.assign(leg(plan.itineraries[1]?.legs, 1), { mode: "SUBWAY", displayName: "U5" });
  };
  const url = `${KOELN_DUESSELDORF}&at=2026-11-20T17:45:00Z`;
  const first = await openPlan(metroTrip, url);
  const line = (n: number) => first.row(n).querySelector(".line-chip")?.textContent;
  expect(line(0)).toBe("RB 48");
  const before = first.asked(PLAN).length;
  await click(button(/^Modes/));
  await click(button("Metro"));
  expect([line(0), line(1)]).toEqual(["U 5", "RB 48"]);
  expect(first.pressed()).toEqual([true, false, false]);
  expect(first.rides()).toEqual([expect.stringContaining("U 5")]);
  // no trip by bus: the timetable's order again, with the open trip still open
  await click(button("Metro"));
  await click(button("Bus"));
  expect(screen.queryByText(/Showing alternatives/)).not.toBeNull();
  expect(line(0)).toBe("RB 48");
  expect(first.pressed()).toEqual([false, true, false]);
  expect(first.asked(PLAN)).toHaveLength(before);
  await click(button("Metro"));

  const plan = structuredClone(connections);
  metroTrip(plan);
  const again = await openApp(url, {
    keepStorage: true,
    routes: { ...driveRoutes, [PLAN]: plan },
  });
  await waitFor(() => expect(again.$(".itinerary-option .line-chip")?.textContent).toBe("U 5"));
  expect(again.$(".itinerary-option")?.getAttribute("aria-pressed")).toBe("true");
});

test.each(["ODM", "FLEX"])(
  "booking is visible before choosing a trip with mode %s",
  async (mode) => {
    const { row, pressed } = await openPlan((plan) => {
      Object.assign(leg(plan.itineraries[0]?.legs, 3), { mode });
      Object.assign(plan.itineraries[1] ?? {}, { recommended: true });
      Object.assign(leg(plan.itineraries[1]?.legs, 1), { mode: "BUS", headsign: "Alt-Tegel" });
      Object.assign(leg(plan.itineraries[2]?.legs, 1), {
        mode: "BUS",
        routeLongName: "Rufbus A26",
      });
    });
    // The two direct buses share both stops. A name alone should neither hide the
    // ordinary bus in a departure picker nor count as a confirmed on-call service.
    expect(pressed()).toEqual([false, true, false]);
    expect(button(/On-call service · Usually needs advance booking/)).toBe(row(0));
    expect(row(1).textContent).not.toContain("booking");
    expect(button(/Check with the operator whether advance booking is needed/)).toBe(row(2));
    expect(row(2).textContent).not.toContain("On-call service");
  },
);

test("a seat forecast stays with its departure when switching connections", async () => {
  // As in the Android UI test, give just the first ride a synthetic forecast.
  const { row, rides } = await openPlan((plan) => {
    Object.assign(leg(plan.itineraries[0]?.legs, 1), {
      secondClassDepartureForecast: "standingRoomOnly",
    });
  });
  expect(rides()[0]).toContain("2nd class · Expect standing room only at departure");
  expect(rides()[1]).not.toContain("2nd class");
  await click(row(1));
  expect(rides()).toHaveLength(1);
  expect(rides()[0]).not.toContain("2nd class");
});

test("only the regional connection shows the Deutschlandticket", async () => {
  // Keep the RB + ICE and the direct ICE, and make the third connection a regional train.
  const { $$ } = await openPlan((plan) => {
    Object.assign(leg(plan.itineraries[2]?.legs, 1), {
      ...{ mode: "REGIONAL_RAIL", displayName: "RE1", routeShortName: "RE1" },
    });
  });
  // (as soon as the shared code is there)
  await waitFor(() => {
    const covered = $$(".itinerary-option").filter((el) =>
      el.textContent?.includes("Deutschlandticket"),
    );
    expect(covered.map((el) => el.querySelector(".line-chip")?.textContent)).toEqual(["RE 1"]);
  });
});

test("the nearby station exit belongs to the selected connection’s last walk", async () => {
  const nearbyExit = "Konrad-Adenauer-Platz, Treppe zur Straßenbahnhaltestelle";
  const { $$, row } = await openPlan((plan) => {
    Object.assign(leg(plan.itineraries[0]?.legs, -1), { nearbyExit });
  });
  const walks = () => $$(".legs .walk-leg").map((el) => el.textContent);
  expect(walks().at(-1)).toContain(`Nearby station exit · ${nearbyExit}`);
  expect(walks().filter((walk) => walk?.includes(nearbyExit))).toHaveLength(1);
  await click(row(1));
  expect(walks().join()).not.toContain(nearbyExit);
});

test("wheelchair walks warn on each connection before selection, even for short walks", async () => {
  const app = await openPlan((plan) => {
    Object.assign(leg(plan.itineraries[0]?.legs, -1), { steps: true, duration: 45, distance: 50 });
    Object.assign(leg(plan.itineraries[1]?.legs, 0), { stepsUnchecked: true });
  }, `${KOELN_DUESSELDORF}&wc=1`);
  const { $$, row } = app;
  const steps = "Steps or escalator from the last stop";
  const unchecked = "Couldn’t check for steps to the first stop";
  // in the buttons' names: heard before a connection is chosen
  expect(button(/line RB 48.*Steps or escalator from the last stop/)).toBe(row(0));
  expect(button(new RegExp(unchecked))).toBe(row(1));
  expect(row(2).querySelector(".leg-alert")).toBeNull();

  await click(row(0));
  const summary = () => text(app, ".transit-results .route-summary");
  expect(summary()).toContain(steps);
  expect($$(".legs .walk-leg").at(-1)?.textContent).toMatch(/50 m.*This walk has steps/);
  await click(row(1));
  expect(summary()).toContain(unchecked);
  expect(summary()).not.toContain(steps);
});

test("switch direct departures from the results and the journey details", async () => {
  const app = await openApp(
    "/?dir=4.9003,52.3791;5.1101,52.0894&names=Amsterdam Centraal|Utrecht Centraal&mode=transit",
    { routes: { ...driveRoutes, [PLAN]: intercity } },
  );
  const { $, $$ } = app;
  const cards = () => $$(".itinerary-option").map((el) => el.textContent);
  await waitFor(() => expect(cards()).toEqual([expect.stringContaining("Pl. 5")]));
  // the borders and the shared code say what it costs
  await waitFor(() => expect(text(app, ".fare-note")).toMatch(/^≈ €\d+\.\d0 · /));
  expect(cards()[0]).toContain("≈ €");
  const headsign = () => text(app, ".legs .headsign");
  const picker = () => within(screen.getByRole("dialog", { name: "Departures" }));
  const results = $(".route-list .journey-departures");
  expect(results?.textContent).toContain("Departures (3)");
  await click(results);
  // one is late: the timetable's time next to the expected one
  expect($$(".journey-dialog .scheduled")).toHaveLength(1);
  await click(picker().getByRole("button", { name: /Maastricht/ }));
  expect(cards()).toEqual([expect.stringContaining("Pl. 4")]);
  expect(headsign()).toBe("Maastricht");
  await click($(".route-details .journey-departures"));
  expect(picker().getByRole("button", { pressed: true }).textContent).toContain("Maastricht");
  await click(picker().getByRole("button", { name: /Pl\. 5.*Nijmegen/ }));
  expect(headsign()).toBe("Nijmegen");
  expect(cards()).toEqual([expect.stringContaining("Pl. 5")]);
});

test("removing a skipped stop keeps the chosen transit connection", async () => {
  const { $, $$, asked, row, pressed } = await openPlan(
    undefined,
    "/?dir=6.9583,50.9430;6.99,51;6.7942,51.2199&names=Köln|Via|Düsseldorf&mode=transit",
  );
  await click(row(1));
  expect(pressed()).toEqual([false, true, false]);
  const before = asked(PLAN).length;
  const skipped = within($(".waypoint.skipped") as HTMLElement);
  await click(skipped.getByRole("button", { name: "Remove stop" }));
  await waitFor(() => expect($$(".waypoint")).toHaveLength(2));
  expect(pressed()).toEqual([false, true, false]);
  expect(asked(PLAN)).toHaveLength(before);
});

test.each([
  ["Earlier", connections.previousPageCursor, 19, /Many trips are being planned/],
  ["Later", connections.nextPageCursor, 21, /Couldn’t load more connections/],
] as const)(
  "%s can be retried without losing the selected train",
  async (direction, cursor, day, reason) => {
    const held = later<void>();
    const pages: string[] = [];
    const plan = async (_: Request, { searchParams }: URL) => {
      const page = searchParams.get("pageCursor");
      if (!page) return connections;
      pages.push(page);
      if (pages.length === 1) {
        await held.promise;
        if (direction === "Earlier") return new Response("", { status: 503 });
        throw new DOMException("Timed out", "TimeoutError");
      }
      return JSON.parse(JSON.stringify(connections).replaceAll("2026-11-20T", `2026-11-${day}T`));
    };
    const { $, $$ } = await openApp(KOELN_DUESSELDORF, {
      routes: { ...driveRoutes, [PLAN]: plan },
    });
    const more = () => button(`${direction} connections`);
    const selected = () => $('.itinerary-option[aria-pressed="true"]')?.textContent;
    await waitFor(() => expect($$(".itinerary-option")).toHaveLength(3));
    await click($$(".itinerary-option")[1]);
    const chosen = selected();
    expect(chosen).toContain("ICE 104");
    await click(more());
    await waitFor(() => expect(pages).toEqual([cursor]));
    expect(button("Finding routes…").hasAttribute("disabled")).toBe(true);
    expect(selected()).toBe(chosen);
    await held.resolve();
    expect($('[role="alert"]')?.textContent).toMatch(reason);
    expect($$(".itinerary-option")).toHaveLength(3);
    expect(selected()).toBe(chosen);
    await click(more());
    await waitFor(() => expect($$(".itinerary-option")).toHaveLength(6));
    expect(pages).toEqual([cursor, cursor]);
    expect($('[role="alert"]')).toBeNull();
    expect(selected()).toBe(chosen);
  },
);

test("a page with no new trains can still lead to another time range", async () => {
  const plan = (_: Request, { searchParams }: URL) => {
    const page = searchParams.get("pageCursor");
    if (!page) return connections;
    if (page === connections.nextPageCursor) return { ...connections, nextPageCursor: "next" };
    return { itineraries: [], direct: [] };
  };
  const { $, asked } = await openApp(KOELN_DUESSELDORF, {
    routes: { ...driveRoutes, [PLAN]: plan },
  });
  await click(await screen.findByText("Later connections"));
  expect(await screen.findByText(/No new connections/)).toBeTruthy();
  await click(button("Later connections"));
  expect(asked(PLAN).at(-1)?.searchParams.get("pageCursor")).toBe("next");
  expect(await screen.findByText(/No new connections/)).toBeTruthy();
  expect(screen.queryByText("Later connections")).toBeNull();
  expect(button("Earlier connections").hasAttribute("disabled")).toBe(false);
  expect($('[role="alert"]')).toBeNull();
});

test("refreshing during a page request drops the old request without an error", async () => {
  const held = later();
  const plan = (_: Request, at: URL) =>
    at.searchParams.has("pageCursor") ? held.promise : connections;
  const { $, requests } = await openApp(KOELN_DUESSELDORF, {
    routes: { ...driveRoutes, [PLAN]: plan },
  });
  await click(await screen.findByText("Earlier connections"));
  const request = requests.find((r) => r.url.includes("pageCursor"));
  expect(request?.signal.aborted).toBe(false);
  await click(button("Refresh route"));
  await waitFor(() => expect(request?.signal.aborted).toBe(true));
  await held.resolve(new Response("", { status: 503 }));
  await waitFor(() => expect(button("Earlier connections").hasAttribute("disabled")).toBe(false));
  expect($('[role="alert"]')).toBeNull();
});

test("the walk is shown when there is no connection, with later ones a tap away", async () => {
  const [first] = structuredClone(connections).itineraries;
  const legs = [{ ...leg(first?.legs, 0), duration: 3993, distance: 4700 }];
  const walk = { ...first, duration: 3993, transfers: 0, legs };
  const plan = (_: Request, { searchParams }: URL) =>
    searchParams.has("pageCursor")
      ? structuredClone(connections)
      : { ...structuredClone(connections), itineraries: [], direct: [walk] };
  const app = await openApp(KOELN_DUESSELDORF, { routes: { ...driveRoutes, [PLAN]: plan } });
  const rows = () => app.$$(".itinerary-option");
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(rows()[0]?.textContent).toContain("1 h 7 min");
  expect(app.$(".status.error")).toBeNull();
  // the walk stays next to the connections of the next page
  await click(button("Later connections"));
  await waitFor(() => expect(rows()).toHaveLength(4));
});

test("the walk is listed and open when no connection is faster, but not one with steps", async () => {
  const [first] = connections.itineraries;
  const list = async (startTime: string, walk: object, change = {}, url = KOELN_DUESSELDORF) => {
    const legs = [{ ...leg(first?.legs, 0), duration: 100, distance: 90, ...walk }];
    const direct = [{ ...first, startTime, duration: 100, ...walk, legs }];
    const plan = { ...structuredClone(connections), direct, ...change };
    const app = await openApp(url, { routes: { ...driveRoutes, [PLAN]: plan } });
    await waitFor(() => expect(app.$(".itinerary-option")).not.toBeNull());
    const open = app.$$(".itinerary-option").map((el) => el.getAttribute("aria-pressed"));
    return { open, rows: app.$$(".itinerary-option").map((el) => el.textContent) };
  };
  const [early, late] = ["2026-11-20T17:45:00Z", "2026-11-20T19:45:00Z"];
  const now = await list(early, {});
  expect(now.rows[0]).toContain("walk 2 min");
  expect(now.open).toEqual(["true", "false", "false", "false"]);
  // arriving by a time one leaves as late as possible: the last row is the one to take
  const by = await list(late, {}, {}, `${KOELN_DUESSELDORF}&at=${late}&arrive=1`);
  expect(by.rows[3]).toContain("walk 2 min");
  expect(by.open).toEqual(["false", "false", "false", "true"]);
  // slower than the trains: it is on the Walk tab
  expect((await list(early, { duration: 20_000 })).rows).toHaveLength(3);
  // in a wheelchair the trains are the way, unless there are none
  expect((await list(early, { steps: true })).rows).toHaveLength(3);
  const only = await list(early, { steps: true }, { itineraries: [] });
  expect(only.rows).toEqual([expect.stringContaining("This walk has steps or an escalator.")]);
});

test("a station's place card shows its departures, other cards don't ask for them", async () => {
  const routes = { "/api/transit/v6/stoptimes": board };
  const station = await openApp("/?place=6.9583,50.943&name=Köln Hbf&cat=railway=station", {
    now: "2026-11-20T17:45:00Z",
    routes,
  });
  await waitFor(() => expect(station.$$(".departure-list li")).toHaveLength(8));
  const [first] = station.$$(".departure-list li");
  expect(first?.querySelector(".line-chip")?.textContent).toBe("S 12");
  // the board has the stops nearby too: which one a train leaves from
  expect(first?.querySelector(".departure-headsign")?.textContent).toBe("Hennef Bf · Köln Hbf");
  expect(first?.querySelector(".departure-time")?.textContent).toBe("in 5 min");
  const asked = station.asked("/api/transit/*").length;
  await tick(60_000); // refreshed every minute
  await waitFor(() => expect(station.asked("/api/transit/*").length).toBeGreaterThan(asked));

  const pub = await openApp("/?place=6.9578,50.9405&name=Brauhaus Früh&cat=amenity=restaurant", {
    routes,
  });
  await waitFor(() => expect(pub.$(".place-card h2")?.textContent).toBe("Brauhaus Früh"));
  expect(pub.$(".departures")).toBeNull();
  expect(pub.asked("/api/transit/*")).toEqual([]);
});

test("a departure opens its earlier and onward stops, with where each time comes from", async () => {
  const [row] = board.stopTimes;
  if (!row) throw new Error("no S 12 in the Köln fixture");
  // a through service: MOTIS answers with the id of its first trip
  const trip = {
    legs: [
      {
        tripId: "first-through-service",
        from: {
          name: "Köln Hansaring",
          stopId: "start",
          scheduledDeparture: "2026-11-20T17:47:00Z",
        },
        intermediateStops: [
          {
            ...row.place,
            arrival: "2026-11-20T17:52:00Z",
            arrivalTimestampReason: "OBSERVED",
            departure: "2026-11-20T17:53:00Z",
            departureTimestampReason: "PREDICTED",
          },
        ],
        to: { name: "Hennef Bf", stopId: "end", scheduledArrival: "2026-11-20T18:20:00Z" },
      },
    ],
  };
  let available = false;
  const { $, asked } = await openApp("/?place=6.9583,50.943&name=Köln Hbf&cat=railway=station", {
    now: "2026-11-20T17:45:00Z",
    routes: {
      "/api/transit/v6/stoptimes": board,
      "/api/transit/v6/trip": () => (available ? trip : new Response("", { status: 503 })),
    },
  });
  await click(await screen.findByRole("button", { name: /Hennef Bf/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Hennef Bf" }));
  await dialog.findByText(/Stops are unavailable/);
  available = true;
  await click(dialog.getByRole("button", { name: "Try again" }));
  await dialog.findByText("Boarding stop");
  expect(asked("/api/transit/v6/trip").at(-1)?.searchParams.get("tripId")).toBe(row.tripId);

  const boarding = $(".trip-stops .boarding")?.textContent;
  expect(boarding).toMatch(/Actual · Arr\. [^·]*:52/);
  expect(boarding).toMatch(/Estimated · Dep\. [^·]*:53/);
  expect(boarding).toMatch(/Scheduled · Arr\. [^·]*:49.* Dep\. [^·]*:50/);
  const stops = () => dialog.getAllByRole("listitem").map((el) => el.textContent);
  expect(stops()).toEqual([
    expect.stringContaining("Köln Hbf"),
    expect.stringMatching(/Hennef Bf.*:20/),
  ]);
  await click(dialog.getByRole("button", { name: "Show previous stops" }));
  expect(stops()).toHaveLength(3);
  expect(stops()[0]).toMatch(/Köln Hansaring.*:47/);
  expect(dialog.queryByText(/international trains/)).toBeNull();
  expect($(".trip-stops .transit-attribution")?.textContent).toContain(
    "all publishers and licences",
  );
  await click(dialog.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the last listed stop of an international train can be short of its destination", async () => {
  const place = {
    name: "Wien Hauptbahnhof",
    stopId: "wien",
    lat: 48.1845,
    lon: 16.3783,
    scheduledDeparture: "2026-12-30T15:10:00Z",
  };
  const row = {
    place,
    mode: "LONG_DISTANCE",
    tripId: "ec",
    displayName: "EC 202",
    headsign: "Kraków Główny",
  };
  const to = {
    name: "Břeclav",
    lat: 48.754,
    lon: 16.893,
    scheduledArrival: "2026-12-30T16:04:00Z",
  };
  await openApp("/?place=16.3783,48.1845&name=Wien Hauptbahnhof&cat=railway=station", {
    now: "2026-12-30T15:00:00Z",
    routes: {
      "/api/transit/v6/stoptimes": { stopTimes: [row] },
      "/api/transit/v6/trip": { legs: [{ from: place, to }] },
    },
  });
  await click(await screen.findByRole("button", { name: /Kraków Główny/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Kraków Główny" }));
  await dialog.findByText("Břeclav");
  expect(dialog.getAllByRole("listitem")).toHaveLength(2);
  await dialog.findByText(/international trains.*some stops may be missing/);
});

const HERE = {
  title: "RB 48 hält hier nicht.",
  text: "Ursache: Stromausfall.\nBitte S 6 nehmen.",
  from: "2026-11-20T15:00:00Z",
  until: "2026-11-20T19:30:00Z",
};
const HOLIDAYS = { title: "Ferienfahrplan", from: "2026-11-01T00:00:00Z", general: true };

test("a connection says what the operator reports: at the stop, on the ride, and once for all", async () => {
  const app = await openPlan((plan) => {
    const rides = plan.itineraries[0]?.legs.filter((l) => l.mode !== "WALK") ?? [];
    const [first, second] = rides;
    Object.assign(first?.from ?? {}, { notices: [HERE] });
    // (`alerts` are for released Android apps)
    const alerts = [{ headerText: `Köln Hbf: ${HERE.title}` }];
    Object.assign(first ?? {}, { notices: [HOLIDAYS], alerts });
    Object.assign(second ?? {}, { notices: [{ title: "Bistro geschlossen" }, HOLIDAYS] });
    // a transit service from before `notices`
    const old = plan.itineraries[1]?.legs.find((l) => l.mode !== "WALK");
    Object.assign(old ?? {}, { alerts: [{ headerText: "Bauarbeiten" }] });
  });
  const { $$, row } = app;
  // in the list only what may keep one from boarding
  expect(row(0).querySelector(".notice-line")?.textContent).toContain(HERE.title);
  expect(row(0).textContent).not.toMatch(/Bistro|Ferienfahrplan/);
  expect(row(1).querySelector(".notice-line")).toBeNull();

  const [atStop, onRide] = $$(".legs .notice");
  expect($$(".legs .notice")).toHaveLength(2);
  expect(atStop?.closest(".transit-leg")?.textContent).toContain("RB 48");
  expect(atStop?.querySelector(".notice-body")?.textContent).toMatch(
    /Ursache: Stromausfall\.\nBitte S 6 nehmen\.Fri, Nov 20, 4:00.PM – Fri, Nov 20, 8:30.PM/,
  );
  expect(onRide?.textContent).toContain("Bistro geschlossen");
  // on both rides, said once
  const all = $$(".notice").map((el) => el.querySelector("summary")?.textContent);
  expect(all.filter((title) => title === HOLIDAYS.title)).toHaveLength(1);
  expect(all).toHaveLength(3);
  expect($$(".notice").at(-1)?.textContent).toMatch(/Since .*Nov 1\b/);

  await click(row(1));
  expect($$(".legs .notice").map((el) => el.textContent)).toEqual(["Bauarbeiten"]);
});

test("a board flags the departure a notice is about, and keeps general ones above", async () => {
  const [first, second, ...rest] = structuredClone(board).stopTimes;
  const strike = { title: "Streik", general: true };
  const stopTimes = [
    { ...first, notices: [HERE, { title: "Kein WLAN" }, HOLIDAYS, strike] },
    { ...second, notices: [HOLIDAYS, strike] },
    ...rest,
  ];
  const { $, $$ } = await openApp("/?place=6.9583,50.943&name=Köln Hbf&cat=railway=station", {
    now: "2026-11-20T17:45:00Z",
    routes: { "/api/transit/v6/stoptimes": { ...board, stopTimes } },
  });
  await waitFor(() => expect($$(".departure-list li")).toHaveLength(8));
  expect($$(".departure-list .notice-line").map((el) => el.textContent)).toEqual([
    `${HERE.title} ${HERE.text}+1`,
  ]);
  const above = $(".departures > .notice");
  expect(above?.querySelector("summary")?.textContent).toBe("General notices (2)");
  expect(above?.querySelectorAll(".notice")).toHaveLength(2);

  // all of them with the departure's stops, there also when those can't be loaded
  await click($(".departure-list button"));
  const titles = $$(".trip-stops .notice summary").map((el) => el.textContent);
  expect(titles).toHaveLength(4);
  expect(titles[0]).toContain(HERE.title);
});

/** The recorded RB 48 + ICE, with the direct train as the way on when the ICE is missed. */
function missIce(plan: typeof connections, ifMissed: object) {
  Object.assign(leg(plan.itineraries[0]?.legs, -2), { ifMissed });
}

test("a change says how to go on if it is missed, a risky one in the list too", async () => {
  const app = await openPlan((plan) =>
    missIce(plan, { risky: true, itinerary: plan.itineraries[2] }),
  );
  expect(app.row(0).textContent).toMatch(
    /Short change in Köln Messe\/Deutz.* min\): miss it and you arrive .* later\./,
  );
  expect(app.row(1).textContent).not.toContain("Short change");
  const missed = app.$(".if-missed");
  expect(missed?.textContent).toMatch(/If you miss ICE \d+: arrive .*, .* later/);
  // the trains of the way on, right before the ride that would be missed
  expect(missed?.querySelectorAll("li")).toHaveLength(1);
  expect(missed?.nextElementSibling?.textContent).toContain("Köln Messe/Deutz");
});

test("a missed change without a way on says so", async () => {
  const app = await openPlan((plan) => missIce(plan, { risky: true }));
  expect(app.row(0).textContent).toContain("no other connection within a day");
  expect(text(app, ".if-missed")).toContain("no other connection within a day");
});

test("nobody arrives before midnight after a missed change: who may take an ICE is told so", async () => {
  const midnight = "No later connection arrives before midnight";
  const missed = (stranded: string, mode: string) => (plan: typeof connections) => {
    missIce(plan, { risky: true, stranded, itinerary: plan.itineraries[2] });
    Object.assign(leg(plan.itineraries[0]?.legs, -2), { mode, displayName: "RE1" });
  };
  const localOnly = `${KOELN_DUESSELDORF}&reg=1`;
  // nothing about the ticket until the shared code has said what the trip costs
  let compile = () => {};
  const compiled = new Promise<void>((resolve) => {
    compile = resolve;
  });
  const { instantiate } = WebAssembly;
  const compiling = vi.spyOn(WebAssembly, "instantiate").mockImplementation(async (...module) => {
    await compiled;
    return instantiate(...module);
  });
  const local = await openPlan(missed("midnight", "REGIONAL_RAIL"), localOnly);
  await waitFor(() => expect(compiling).toHaveBeenCalled());
  expect(text(local, ".if-missed")).toContain(midnight);
  expect(text(local, ".if-missed")).not.toContain("Deutschlandticket");
  compile();
  await waitFor(() => expect(text(local, ".if-missed")).toMatch(/Deutschlandticket.*€120/));
  const any = await openPlan(missed("midnight", "REGIONAL_RAIL"));
  await waitFor(() => expect(text(any, ".fare-note")).toContain("Deutschlandticket"));
  expect(text(any, ".if-missed")).toContain(midnight);
  expect(text(any, ".if-missed")).not.toContain("Deutschlandticket");
  // planned for the night: an hour later, but midnight was over anyway
  const night = await openPlan(missed("night", "REGIONAL_RAIL"), localOnly);
  await waitFor(() => expect(text(night, ".if-missed")).toMatch(/Deutschlandticket.*€120/));
  expect(text(night, ".if-missed")).not.toContain(midnight);
  // at two changes: what the ticket allows once
  const twice = await openPlan((plan) => {
    missed("midnight", "REGIONAL_RAIL")(plan);
    const again = { ifMissed: { risky: false, stranded: "midnight" } };
    Object.assign(leg(plan.itineraries[0]?.legs, 1), again);
  }, localOnly);
  const advice = () => twice.$$(".if-missed").map((el) => /€120/.test(el.textContent ?? ""));
  await waitFor(() => expect(advice()).toEqual([true, false]));
  // a train that ticket isn't valid on anyway
  const ice = await openPlan((plan) => {
    missed("midnight", "HIGHSPEED_RAIL")(plan);
    // (the direct one a regional train: its price tells that they are worked out)
    for (const l of plan.itineraries[2]?.legs ?? [])
      if (l.mode !== "WALK") Object.assign(l, { mode: "REGIONAL_RAIL", displayName: "RE1" });
  }, localOnly);
  await waitFor(() => expect(ice.row(2).textContent).toContain("Deutschlandticket"));
  expect(text(ice, ".if-missed")).not.toContain("Deutschlandticket");
});

const CHANCES = "/api/transit/v6/chances";
interface Chance {
  chances?: { likely: string; sure?: string; inTime?: number; guessed?: boolean };
  recommended?: boolean;
}

/** The recorded connections with "Show how sure the arrival is" on; `answer` lets the chances in. */
async function openChances(trips: Chance[], url = KOELN_DUESSELDORF, more: object = {}) {
  const plan = { ...structuredClone(connections), chancesId: "a-plan", ...more };
  Object.assign(plan.itineraries[2] ?? {}, { recommended: true });
  let answer = () => {};
  const promise = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const app = await openApp(url, {
    now: "2026-11-20T17:45:00Z",
    stored: { "route-options": { chances: true } },
    routes: {
      ...driveRoutes,
      [PLAN]: plan,
      [CHANCES]: async () => {
        await promise;
        return { trips };
      },
    },
  });
  await waitFor(() => expect(app.$$(".itinerary-option")).toHaveLength(3));
  const row = (n: number) => app.$$(".itinerary-option")[n] as HTMLElement;
  return { ...app, row, answer };
}

test("how sure the arrival is comes after the connections and leaves the chosen one open", async () => {
  const later = (i: number, min: number) =>
    new Date(Date.parse(connections.itineraries[i]?.endTime ?? "") + min * 60_000).toISOString();
  const app = await openChances([
    { chances: { likely: later(0, 5), sure: later(0, 63) } },
    { chances: { likely: later(1, 1), sure: later(1, 9), guessed: true }, recommended: true },
    { chances: { likely: later(2, 2) } },
  ]);
  const { row } = app;
  expect(app.asked(PLAN).some((url) => url.searchParams.get("chances") === "true")).toBe(true);
  expect(row(0).textContent).toContain("Working out how sure");
  expect(row(2).textContent).toContain("Recommended");
  await click(row(0));
  app.answer();
  await waitFor(() => expect(row(0).textContent).toMatch(/95% sure by \d/));
  expect(app.asked(CHANCES).map((url) => url.searchParams.get("id"))).toEqual(["a-plan"]);
  expect(row(0).textContent).not.toContain("a guess");
  // (no percentage where the delays aren't measured)
  expect(row(1).textContent).toMatch(/Probably there by \d.* \(a guess\)/);
  expect(row(1).textContent).not.toContain("%");
  expect(row(2).textContent).toContain("50% sure by");
  expect(row(1).textContent).toContain("Recommended");
  expect(row(2).textContent).not.toContain("Recommended");
  // (somebody may be reading it)
  expect(row(0).getAttribute("aria-pressed")).toBe("true");
  expect(text(app, ".route-details")).toContain("in 95 of 100.");
});

test("to be there by a time: how sure each connection is, and to look at earlier ones", async () => {
  const inTime = (chance: number) => ({
    chances: { likely: "2026-11-20T19:00:00Z", inTime: chance },
  });
  const app = await openChances(
    [inTime(0.94), inTime(0.8), inTime(0.4)],
    `${KOELN_DUESSELDORF}&at=2026-11-20T19:00:00Z&arrive=1`,
    { previousPageCursor: "before" },
  );
  expect(app.row(2).getAttribute("aria-pressed")).toBe("true");
  app.answer();
  await waitFor(() => expect(app.row(0).textContent).toContain("94% sure to be in time"));
  expect(app.row(0).textContent).toContain("Recommended");
  // (nobody had chosen the last one)
  expect(app.row(0).getAttribute("aria-pressed")).toBe("true");
  expect(app.row(2).querySelector(".leg-alert")?.textContent).toContain("40% sure");
  expect(text(app, ".transit-results")).toContain("Look at earlier ones");
});

test("how sure each of several departures is that share a card", async () => {
  const sure = (i: number) => {
    const likely = intercity.itineraries[i]?.endTime ?? "";
    return { likely, sure: new Date(Date.parse(likely) + 300_000).toISOString() };
  };
  const trips = [
    { chances: sure(0) },
    { chances: sure(1), recommended: true },
    { chances: { ...sure(2), guessed: true } },
  ];
  const app = await openApp(
    "/?dir=4.9003,52.3791;5.1101,52.0894&names=Amsterdam Centraal|Utrecht Centraal&mode=transit",
    {
      now: "2026-11-20T17:50:00Z",
      stored: { "route-options": { chances: true } },
      routes: {
        ...driveRoutes,
        [PLAN]: { ...intercity, chancesId: "a-plan" },
        [CHANCES]: { trips },
      },
    },
  );
  await waitFor(() => expect(text(app, ".itinerary-option")).toContain("95% sure"));
  await click(app.$(".route-list .journey-departures"));
  expect(app.$$(".journey-choices button").map((el) => el.textContent)).toEqual([
    expect.stringContaining("95% sure by"),
    expect.stringMatching(/Recommended.*95% sure by/),
    expect.stringContaining("(a guess)"),
  ]);
  // like in the list: a trip that has started without them isn't the one to take
  await tick(3_600_000);
  expect(text(app, ".journey-choices")).not.toContain("Recommended");
});

test("a service that can't say how sure an arrival is leaves the connections as they were", async () => {
  const app = await openChances([]);
  app.answer();
  await waitFor(() => expect(app.row(0).textContent).not.toContain("Working out"));
  expect(app.row(2).textContent).toContain("Recommended");
  expect(text(app, ".transit-results")).not.toContain("95%");
});

test("the connection the service suggests is open, unless fewer transfers are asked for", async () => {
  const app = await openPlan((plan) => {
    Object.assign(plan.itineraries[2] ?? {}, { recommended: true });
  }, `${KOELN_DUESSELDORF}&at=2026-11-20T17:45:00Z`);
  expect(app.pressed()).toEqual([false, false, true]);
  expect(app.row(2).textContent).toContain("Recommended");
  expect(app.asked(PLAN).some((url) => url.searchParams.has("missedChanges"))).toBe(true);
  await click(app.$(".options-toggle"));
  await click(screen.getByLabelText("Fewer transfers"));
  expect(app.pressed()).toEqual([true, false, false]);
});

/**
 * The app while the service, which has sent its first trips, is still looking for better ones.
 * `finish` sends the plan, or ends the connection without it.
 */
async function openEarly(first: number[], url = KOELN_DUESSELDORF) {
  const only = (trips: number[], suggested?: number) => ({
    ...connections,
    itineraries: trips.map((n) => ({
      ...connections.itineraries[n],
      ...(n === suggested ? { recommended: true } : {}),
    })),
  });
  const utf8 = new TextEncoder();
  const line = (plan: object) => utf8.encode(`${JSON.stringify(plan)}\n`);
  let answer: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      answer = controller;
      // (an answer arrives in whatever pieces)
      const sent = line(only(first));
      controller.enqueue(sent.slice(0, 5000));
      controller.enqueue(sent.slice(5000));
    },
  });
  const reply = new Response(body, { headers: { "content-type": "application/jsonl" } });
  const app = await openApp(url, {
    now: "2026-11-20T17:45:00Z",
    routes: {
      ...driveRoutes,
      [PLAN]: (_request: Request, at: URL) => {
        if (at.searchParams.get("numItineraries") === "1") return connections;
        return at.searchParams.get("early") === "true" ? reply : only([1]);
      },
    },
  });
  const rows = () => app.$$(".itinerary-option");
  await waitFor(() => expect(rows()).toHaveLength(first.length));
  const selected = (el: Element) => (el.getAttribute("aria-pressed") === "true" ? " *" : "");
  return {
    ...app,
    rows,
    /** When each connection leaves, the selected one marked. */
    listed: () =>
      rows().map((el) => `${/\d+:\d\d/.exec(el.textContent ?? "")?.[0]}${selected(el)}`),
    pages: () => app.$$(".transit-page button") as HTMLButtonElement[],
    finish: (trips?: number[], suggested?: number) => {
      if (!trips) return answer?.error(new TypeError("network error"));
      answer?.enqueue(line(only(trips, suggested)));
      answer?.close();
    },
  };
}

test("the first trips are there while the service looks for better ones", async () => {
  const { listed, pages, finish, asked } = await openEarly([0, 1]);
  const labels = () => pages().map((el) => `${el.textContent}${el.disabled ? " (off)" : ""}`);
  expect(listed()).toEqual(["6:50 *", "7:09"]);
  // nothing to page from yet, and the buttons have their place
  expect(labels()).toEqual(["Earlier connections (off)", "Finding routes… (off)"]);
  finish([1, 2], 2);
  await waitFor(() => expect(listed()).toEqual(["7:09", "7:15 *"]));
  expect(labels()).toEqual(["Earlier connections", "Later connections"]);
  const lists = asked(PLAN).filter((url) => url.searchParams.get("numItineraries") !== "1");
  expect(lists.map((url) => url.searchParams.get("early"))).not.toContain(null);
});

test("a trip picked from the first ones stays open, also when the plan hasn't got it", async () => {
  const kept = await openEarly([0, 1]);
  await click(kept.rows()[1]);
  kept.finish([0, 1, 2], 0);
  await waitFor(() => expect(kept.listed()).toEqual(["6:50", "7:09 *", "7:15"]));

  const dropped = await openEarly([0, 1]);
  await click(dropped.rows()[1]);
  dropped.finish([0, 2], 2);
  await waitFor(() => expect(dropped.listed()).toEqual(["6:50", "7:09 *", "7:15"]));

  const refreshed = await openEarly([0, 1]);
  await click(refreshed.rows()[1]);
  await tick(1000);
  await click(button("Refresh route"));
  refreshed.finish([0, 2], 2);
  await waitFor(() => expect(refreshed.listed()).toEqual(["6:50", "7:15 *"]));
});

test("the first trips stay when the connection is lost before the others", async () => {
  const { listed, pages, finish } = await openEarly([0, 1]);
  finish();
  await waitFor(() => expect(pages().map((el) => el.disabled)).toEqual([false, false]));
  expect(listed()).toEqual(["6:50 *", "7:09"]);
});

test("with shared vehicles on, the first trips come before both lists", async () => {
  const { $, listed, finish } = await openEarly([0, 1], `${KOELN_DUESSELDORF}&rent=1`);
  expect($(".sharing-line")?.textContent).toContain("Looking for trips…");
  expect(listed()).toEqual(["6:50 *", "7:09"]);
  finish([0, 1, 2], 1);
  await waitFor(() => expect(listed()).toEqual(["6:50", "7:09 *", "7:15"]));
});
