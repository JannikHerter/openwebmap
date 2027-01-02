// @vitest-environment page
import { expect, test, vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  type App,
  act,
  box,
  change,
  click,
  fill,
  later,
  openApp,
  option,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import {
  bodyOf,
  DRIVE,
  DRIVE_FROM_HERE,
  driveRoutes,
  named,
  OTHER_WAY,
  recordDrive,
  recorded,
  START,
} from "../test/drive.ts";
import { noPath, straightRoutes, straightTrip } from "../test/router.ts";
import connections from "../transit/fixtures/plan-koeln-duesseldorf.json" with { type: "json" };

async function chooseStart({ $ }: App) {
  await click(box("Start"));
  await click(await option("Your location"));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
}

test("car routes offer the fastest and shortest choices using the trip estimates", async () => {
  const { trip, trochtelfingen, holzelfingen } = recorded;
  const { $$ } = await openApp(DRIVE, {
    routes: {
      ...driveRoutes,
      "/api/route/route": {
        trip: trochtelfingen.trip,
        alternates: [holzelfingen, { trip: { ...trip, summary: { ...trip.summary, time: 3300 } } }],
      },
    },
  });
  const cards = () => $$(".route-option");
  const pressed = () => cards().map((card) => card.getAttribute("aria-pressed") === "true");
  await waitFor(() => expect(pressed()).toEqual([false, true, false]));
  expect(cards()[1]?.textContent).toContain("Fastest");
  expect(cards()[2]?.textContent).toContain("Shortest");
  const hint = () => screen.queryByText(/^The link and QR code don’t save this/);
  expect(hint()).toBeNull();
  await click(cards()[2]);
  expect(pressed()).toEqual([false, false, true]);
  await click(cards()[0]);
  expect(hint()).not.toBeNull();
});

test("choosing a motorway route warns only about that route when a faster one avoids it", async () => {
  const from: LngLat = [7, 51];
  const to: LngLat = [7.2, 51];
  const trip = straightTrip([from, to], { summary: { time: 1200, has_highway: false } });
  const motorway = straightTrip([from, to], {
    lines: [[from, [7.1, 51.03], to]],
    summary: { time: 1300, has_highway: true },
  });
  const { $$ } = await openApp("/?dir=7,51;7.2,51&mode=auto&avoid=highways", {
    routes: straightRoutes(() => ({ trip, alternates: [{ trip: motorway }] })),
  });
  const cards = () => $$(".route-option");
  await waitFor(() => expect(cards()).toHaveLength(2));
  expect(cards()[0]?.textContent).toContain("Fastest");
  const notice = () => screen.queryByText(/uses a motorway/);
  expect(notice()).toBeNull();
  await click(cards()[1]);
  expect(notice()?.textContent).toBe("This route uses a motorway.");
  await click(cards()[0]);
  expect(notice()).toBeNull();
});

test.each(["primary", "late alternative"])(
  "a failed motorway match on the %s leaves the first route selected without a fastest claim",
  async (partial) => {
    const from: LngLat = [7, 51];
    const to: LngLat = [7.2, 51];
    // Only the motorway needs a speed lookup. The router stub returns no matching edges.
    const trip = straightTrip([from, to], {
      summary: { time: 1300, has_highway: partial === "primary" },
    });
    const other = {
      trip: straightTrip([from, to], {
        lines: [[from, [7.1, 51.03], to]],
        summary: { time: 1200, has_highway: partial === "late alternative" },
      }),
    };
    const { $$ } = await openApp("/?dir=7,51;7.2,51&mode=auto", {
      stored: { "route-options": { speeds: { auto: 90 } } },
      routes: straightRoutes((body) => {
        if (partial === "primary") return { trip, alternates: [other] };
        return body.exclude_locations ? other : { trip };
      }),
    });
    const cards = () => $$(".route-option");
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(cards()[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(cards()[0]?.textContent).toContain("Shortest");
    expect(screen.queryByText("Fastest")).toBeNull();
    await click(cards()[1]);
    expect(cards()[1]?.getAttribute("aria-pressed")).toBe("true");
  },
);

test("car routes compare fuel and time with the selected route, for the chosen engine", async () => {
  const { $, $$ } = await openApp(DRIVE, {
    routes: {
      ...driveRoutes,
      "/api/route/route": { trip: recorded.trip, alternates: [recorded.trochtelfingen] },
    },
  });
  const cards = () => $$(".route-option");
  const texts = () => cards().map((card) => card.textContent);
  await waitFor(() => expect(cards()).toHaveLength(2));
  expect(texts()[0]).toContain("≈ 2.5 l");
  expect(texts()[1]).toContain("≈ 2.9 l");
  expect(texts().join()).not.toContain("less");
  await click(cards()[1]);
  expect(texts()[0]).toContain("≈ 0.4 l less · 11 min faster");
  await click($(".options-toggle"));
  await change(screen.getByLabelText("Engine"), "Diesel");
  expect(texts()[1]).toContain("≈ 2.4 l");
  await click(cards()[0]);
  expect(texts().join()).not.toContain("less");
});

test("a dropped pin routes before its address arrives and keeps a new edit", async () => {
  const drive = recordDrive();
  const address = later<void>();
  const { $, map } = await openApp("/?dir=9.402225,48.234986;&names=Geisingen|&mode=auto", {
    routes: {
      ...drive.routes,
      "/api/search/reverse": async (_, at) => {
        await address.promise;
        return named("Named stop", at);
      },
    },
  });
  await click(screen.getAllByRole("button", { name: "Click on the map to choose" }).at(-1));
  await act(async () => map.pointer("click", [9.21, 48.49]));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  const marker = $(".marker.end");
  const input = box("Destination");
  await fill(input, "Another");
  await address.resolve();
  await drive.extras.resolve();
  await waitFor(() => expect(location.search).toMatch(/Named(?:\+|%20)stop/));
  expect(input.value).toBe("Another");
  expect(marker?.isConnected).toBe(true);
  await act(async () => input.blur());
  await waitFor(() => expect(input.value).toBe("Named stop"));
  expect(drive.count("main")).toBe(1);
});

test("the mode tabs distinguish partial trips from completed ones, even after switching", async () => {
  const start: LngLat = [7, 51];
  const stop: LngLat = [7.05, 51];
  const end: LngLat = [7.1, 51];
  const { $ } = await openApp(`/?dir=${start};${stop};${end}&mode=pedestrian`, {
    routes: straightRoutes((body) => {
      // The car misses the stop by 330 m. The bike preview stops short, but its full route
      // gets there. Walking gets within 110 m of every point.
      const via: LngLat = [7.05, body.costing === "auto" ? 51.003 : 51.001];
      const to: LngLat = body.costing === "bicycle" && body.directions_type ? [7.1, 51.003] : end;
      const trip = straightTrip([start, via, to], { summary: { time: 600 } });
      if (!body.directions_type) return { trip };
      // The previews have lines but no arrival instructions.
      return { trip: { ...trip, legs: trip.legs.map(({ shape }) => ({ shape })) } };
    }),
  });
  const time = (mode: string) => $(`[data-mode="${mode}"] .mode-time`)?.textContent;
  await waitFor(() => expect(time("pedestrian")).toBe("10 min"));
  await waitFor(() => expect(time("auto")).toBe("Part way"));
  await waitFor(() => expect(time("bicycle")).toBe("Part way"));
  expect($(".route-ends-short")).toBeNull();
  await click($("[data-mode=auto]"));
  await waitFor(() => expect($(".route-ends-short")?.textContent).toContain("from stop 1"));
  await click($("[data-mode=bicycle]"));
  await waitFor(() => expect(time("bicycle")).toBe("10 min"));
  await click($("[data-mode=pedestrian]"));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  expect(time("auto")).toBe("Part way");
  expect(time("bicycle")).toBe("10 min");
});

test("the selected route starts first and only what a change affects is asked again", async () => {
  const drive = recordDrive();
  const { asked, count } = drive;
  const app = await openApp(DRIVE_FROM_HERE, { position: START, routes: drive.routes });
  const { $ } = app;
  // no trip yet: nothing of it on the map
  expect(app.map.getSource("owm-routes")).toBeUndefined();
  expect(app.map.getSource("owm-transit")).toBeUndefined();

  await chooseStart(app);
  const time = (mode: string) => $(`[data-mode="${mode}"] .mode-time`)?.textContent;
  await waitFor(() => expect($(".breakdowns")).not.toBeNull());
  await waitFor(() => expect(time("bicycle")).toBe("10 min"));
  await waitFor(() =>
    expect(asked).toEqual(expect.arrayContaining(["reports", "traffic", "breakdown", "transit"])),
  );
  const before = [...asked];
  const first = app.requests.find((r) => /\/api\/(route|transit|traffic)\//.test(r.url));
  expect(await bodyOf(first as Request)).toMatchObject({ costing: "auto", alternates: 2 });
  // late labels don't repeat the map matching
  await drive.extras.resolve();
  await waitFor(() => expect($(".route-summary-via")?.textContent).toContain("B777"));
  await waitFor(() => expect(time("pedestrian")).toBe("10 min"));
  expect(asked).toEqual(before);

  // A driving range changes charging suggestions only. Tolls and ferries affect different tabs.
  await click($(".options-toggle"));
  await change(screen.getByLabelText("Engine"), "Electric");
  await fill(screen.getByLabelText("Electric car: range (km)"), "300");
  await waitFor(() => expect(location.search).toMatch(/[?&]ev=300\b/));
  expect(asked).toEqual(before);
  await click(screen.getByLabelText("Avoid tolls"));
  await waitFor(() => expect(count("main")).toBe(2));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  expect([count("bicycle"), count("pedestrian")]).toEqual([1, 1]);
  drive.router.bikeOffline = true;
  await click(screen.getByLabelText("Avoid ferries"));
  await waitFor(() => expect([count("bicycle"), count("pedestrian")]).toEqual([2, 2]));
  expect(count("transit")).toBe(before.filter((r) => r === "transit").length);

  // A transient failure must be recoverable without changing a route option.
  await waitFor(() => expect(time("bicycle")).toBe("–"));
  drive.router.bikeOffline = false;
  await waitFor(() => expect($(".refresh-route")).not.toBeNull());
  await click($(".refresh-route"));
  await waitFor(() => expect(time("bicycle")).toBe("10 min"));
  expect([count("bicycle"), count("pedestrian")]).toEqual([3, 2]);
});

test("active reports arrive independently of a slow or failed comparison", async () => {
  const drive = recordDrive({ baseline: OTHER_WAY });
  const [active, comparison] = [later<object>(), later<Response>()];
  const app = await openApp(DRIVE_FROM_HERE, {
    position: START,
    routes: {
      ...drive.routes,
      "/api/traffic/v1/events/along": () => {
        drive.asked.push("reports");
        return drive.count("reports") === 1 ? active.promise : comparison.promise;
      },
    },
  });
  const { $ } = app;
  await chooseStart(app);
  await waitFor(() => expect(drive.count("reports")).toBe(1));
  // A late "via" label brings in the comparison before the first reports arrive.
  await drive.extras.resolve();
  await waitFor(() => expect(drive.count("reports")).toBe(2));
  const [first, second] = app.asked("/api/traffic/v1/events/along");
  expect(first?.search).not.toBe(second?.search);
  await active.resolve({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: "jam",
        geometry: { type: "Point", coordinates: [9.402801, 48.23447] },
        properties: { id: "jam", kind: "jam", active: true, title: "A slowdown", description: [] },
      },
    ],
  });
  await waitFor(() => expect($(".route-incidents")?.textContent).toContain("A slowdown"));
  await comparison.resolve(new Response("", { status: 503 }));
  expect($(".route-incidents")?.textContent).toContain("A slowdown");
  expect(drive.count("reports")).toBe(2);
});

test.each([
  // its own roads are jammed: usually they are quicker still than the router's best
  { usualS: 900, says: "5 min slower due to traffic" },
  // its own roads flow, but the usual way is jammed
  { usualS: 1200, says: "2 min slower due to traffic" },
])("a preselected alternative says what traffic costs: $says", async ({ usualS, says }) => {
  const from: LngLat = [7, 51];
  const to: LngLat = [7.2, 51];
  const way = (lat: number, time: number) => ({
    trip: straightTrip([from, to], { lines: [[from, [7.1, lat], to]], summary: { time } }),
  });
  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's request, as the test reads it
  const live = (body: any) => body.costing_options?.auto?.speed_types.includes("current");
  const { $, $$ } = await openApp("/?dir=7,51;7.2,51&names=Origin|Destination&mode=auto", {
    routes: {
      ...straightRoutes((body) =>
        body.exclude_locations ? way(51.03, 1200) : way(51, live(body) ? 1300 : 1080),
      ),
      "/api/route/trace_route": async (request) =>
        live(await bodyOf(request)) === false
          ? { trip: { summary: { time: usualS } } }
          : { matchings: [] },
    },
  });
  await waitFor(() => expect($(".traffic-summary")?.textContent).toBe(says));
  expect($('.route-option[aria-pressed="true"]')?.textContent).toContain("Fastest");
  expect($$(".route-option")[0]?.getAttribute("aria-pressed")).toBe("false");
});

test("a route planned during the reset still warns after the feeds recover", async () => {
  const { $ } = await openApp("/?dir=7,51;7.02,51&names=Origin|Destination&mode=auto", {
    routes: {
      ...straightRoutes(() =>
        Response.json(
          {
            trip: straightTrip([
              [7, 51],
              [7.02, 51],
            ]),
          },
          { headers: { "X-Owm-Traffic-Missing": "nl,de" } },
        ),
      ),
      "/api/traffic/v1/sources": {
        sources: [{ country: "DE", lastSuccessAt: new Date().toISOString() }],
      },
    },
  });
  await screen.findByText(/Live traffic was incomplete/);
  expect($(".traffic-summary")).toBeNull();
  expect($(".route-summary")).not.toBeNull();
});

test.each([
  { usualS: 1500, says: "No delays known from live traffic data" },
  { usualS: 1320, says: "3 min slower due to traffic" },
])("a slower choice counts only traffic on its own roads: $says", async ({ usualS, says }) => {
  const from: LngLat = [7, 51];
  const to: LngLat = [7.2, 51];
  const way = (lat: number, time: number) => ({
    trip: straightTrip([from, to], { lines: [[from, [7.1, lat], to]], summary: { time } }),
  });
  const primary = way(51, 1200);
  const own = later<object>();
  let traces = 0;
  const { $, $$ } = await openApp("/?dir=7,51;7.2,51&names=Origin|Destination&mode=auto", {
    routes: {
      ...straightRoutes(() => ({ ...primary, alternates: [way(51.03, 1500)] })),
      "/api/traffic/v1/sources": {
        sources: [{ country: "DE", lastSuccessAt: new Date().toISOString() }],
      },
      "/api/route/trace_route": async (request) => {
        const body = await bodyOf(request);
        if (body.costing_options?.auto?.speed_types.includes("current") !== false)
          return { matchings: [] };
        traces++;
        return own.promise;
      },
    },
  });
  const summary = () => $(".traffic-summary")?.textContent;
  const select = (i: number) => click($$(".route-option")[i]);
  await waitFor(() => expect(summary()).toContain("No delays known"));
  expect(traces).toBe(0);
  await select(1);
  await waitFor(() => expect(traces).toBe(1));
  expect(summary()).toBeUndefined();
  await own.resolve({ trip: { summary: { time: usualS } } });
  await waitFor(() => expect(summary()).toBe(says));
  await select(0);
  expect(summary()).toContain("No delays known");
  await select(1);
  await waitFor(() => expect(summary()).toBe(says));
  expect(traces).toBe(1);
});

test("the Start bar explains a closure only once lifting it changes the live route", async () => {
  const from: LngLat = [7, 51];
  const to: LngLat = [7.02, 51];
  const way = (...between: LngLat[]) => ({
    // the detour costs no time: there is no delay to explain either
    trip: straightTrip([from, to], { lines: [[from, ...between, to]], summary: { time: 180 } }),
  });
  const probe = later<object>();
  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's request, as the test reads it
  const probes: any[] = [];
  const { $ } = await openApp("/?dir=7,51;7.02,51&names=Origin|Destination&mode=auto&simulate=1", {
    routes: {
      ...straightRoutes((body) => {
        if (body.exclude_locations) return noPath();
        const auto = body.costing_options?.auto;
        if (auto?.ignore_closures) {
          probes.push(auto);
          return probe.promise;
        }
        return auto?.speed_types.includes("current") ? way([7.002, 51.0002], [7.01, 51.01]) : way();
      }),
      "/api/traffic/v1/sources": {
        sources: [{ country: "DE", lastSuccessAt: new Date().toISOString() }],
      },
      "/api/traffic/v1/events/along": {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "LineString", coordinates: [from, [7.001, 51], to] },
            properties: {
              ...{ id: "block", active: true, blocking: true, kind: "closure", road: "K1" },
              ...{ cause: "constructionWork", title: "K1", description: [] },
            },
          },
        ],
      },
    },
  });
  await waitFor(() => expect(probes).toHaveLength(1));
  expect(probes[0].speed_types).toContain("current");
  await waitFor(() => expect($(".traffic-summary")?.textContent).toContain("No delays known"));
  expect($(".route-summary")?.textContent).not.toContain("Avoids");
  await probe.resolve(way());
  await waitFor(() =>
    expect($(".route-summary .route-detour")?.textContent).toBe(
      "Avoids closure on K1 · Construction work",
    ),
  );
  expect(screen.queryByText("No delays known")).toBeNull();
  expect($(".route-incidents")).toBeNull();
});

test("in a village cut off by a closure, the route begins there and says it passes one, also while driving", async () => {
  const village: LngLat = [7, 51];
  const town: LngLat = [7.2, 51];
  const { $ } = await openApp("/?dir=7,51;7.2,51&names=Village|Town&mode=auto&simulate=1", {
    routes: straightRoutes((body) => {
      if (body.exclude_locations) return noPath();
      const { ignore_closures, speed_types } = body.costing_options.auto ?? {};
      // the router starts at the nearest road that leads on, 1.2 km away
      const from: LngLat =
        speed_types?.includes("current") && !ignore_closures ? [7, 51.011] : village;
      return { trip: straightTrip([from, town]) };
    }),
  });
  const warning = "There is no way round a road closure";
  await waitFor(() => expect($(".route-facts")?.textContent).toContain(warning));
  await click(await screen.findByRole("button", { name: "Start" }));
  await waitFor(() => expect($(".nav-banner")?.textContent).toContain(warning));
});

test.each(["auto", "transit"])(
  "a %s trip from a place drops the room the place took on the map",
  async (mode) => {
    const app = await openApp("/?place=6.7942,51.2199&name=Düsseldorf", {
      position: [6.9583, 50.943],
      routes: { ...driveRoutes, "/api/transit/v6/plan": connections },
    });
    const { $, map } = app;
    const room = () => Object.values(map.getPadding()).some(Boolean);
    await waitFor(() => expect(room()).toBe(true));
    // MapLibre adds what is left of it to the room for the new panel
    const left: boolean[] = [];
    const fit = map.fitBounds.bind(map);
    vi.spyOn(map, "fitBounds").mockImplementation((...args) => {
      left.push(room());
      return fit(...args);
    });
    const card = within($(".place-card") as HTMLElement);
    await click(card.getByRole("button", { name: "Directions" }));
    await click($(`[data-mode="${mode}"]`));
    await click(box("Start"));
    await click(await option("Your location"));
    await waitFor(() => expect($(".route-option, .route-summary")).not.toBeNull());
    await waitFor(() => expect(left.length).toBeGreaterThan(0));
    expect(left[0]).toBe(false);
  },
);
