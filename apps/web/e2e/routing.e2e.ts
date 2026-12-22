import { encodePolyline } from "@openwebmap/shared/polyline";
import recorded from "../src/directions/fixtures/alternatives-geisingen-reutlingen.json" with {
  type: "json",
};
import { expect, mapIdle, type Page, type Route, test } from "./fixtures.ts";

function recordRoutes(page: Page, baseline?: string, passReports = false) {
  // Hold back the walking time and the "via" label until the car route and its details
  // are on screen. Record calls where they're issued, before the browser schedules them.
  return page.evaluateHandle(
    ({ trip, baseline, passReports }) => {
      let release!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      const requests: string[] = [];
      const starts: number[] = [];
      let finishReroute!: () => void;
      let bikeOffline = false;
      const send = window.fetch;
      window.fetch = async (input, init) => {
        if (typeof input === "string" && input.startsWith("/api/transit/v6/plan?")) {
          requests.push("transit");
          return Response.json({ itineraries: [], direct: [] });
        }
        if (typeof input === "string" && input.startsWith("/api/traffic/v1/events/along?")) {
          requests.push("reports");
          if (passReports) return send(input, init);
          return Response.json({ type: "FeatureCollection", features: [] });
        }
        if (input === "/api/route/route") {
          const body = JSON.parse(String(init?.body));
          if (body.exclude_locations) return Response.json({ error_code: 442 }, { status: 400 });
          // The bike tab's time can come with its alternatives too.
          const main = body.alternates && body.costing === "auto";
          if (main) starts.push(body.locations[0].lon);
          requests.push(main ? "main" : body.costing);
          if (main && requests.includes("limits")) {
            await new Promise<void>((resolve) => {
              finishReroute = resolve;
            });
          }
          if (body.costing === "bicycle" && bikeOffline) throw new TypeError("offline");
          if (body.costing === "pedestrian") await wait;
          if (body.costing !== "auto") return Response.json({ trip: { summary: { time: 600 } } });
          if (baseline && !body.alternates) {
            return Response.json({
              trip: { ...trip, legs: [{ ...trip.legs[0], shape: baseline }] },
            });
          }
          return Response.json({ trip });
        }
        if (input === "/api/route/trace_route") {
          requests.push("lanes");
          if (starts.length > 1) return Response.json({ matchings: [] });
          await wait;
          const intersection = {
            location: [9.40294, 48.234266], // the first turn, onto Im Brünnle
            lanes: [
              { indications: ["left"], valid: false },
              { indications: ["right"], valid: true },
            ],
          };
          const steps = [{ intersections: [intersection] }];
          return Response.json({ matchings: [{ legs: [{ steps }] }] });
        }
        if (input === "/api/route/trace_attributes") {
          const attrs: string[] = JSON.parse(String(init?.body)).filters.attributes;
          if (attrs.includes("edge.speed_limit")) {
            requests.push("limits");
            return Response.json({
              edges: [{ speed_limit: starts.length > 1 ? 30 : 75, length: 38 }],
            });
          }
          if (attrs.includes("edge.names")) {
            await wait;
            return Response.json({ edges: [{ names: ["B 777"], length: 38 }] });
          }
          requests.push(attrs.includes("edge.speeds_non_faded") ? "traffic" : "breakdown");
          return Response.json({ edges: [{ length: 38, road_class: "primary" }] });
        }
        return send(input, init);
      };
      return {
        requests,
        starts,
        release,
        finishReroute: () => finishReroute(),
        setOffline: (offline: boolean) => {
          bikeOffline = offline;
        },
      };
    },
    { trip: recorded.trip, baseline, passReports },
  );
}

async function chooseStart(page: Page, baseline?: string, passReports = false) {
  const pending = await recordRoutes(page, baseline, passReports);
  await page.getByRole("combobox", { name: "Start", exact: true }).click();
  await page.getByRole("option", { name: "Your location" }).click();
  await expect(page.locator(".route-summary")).toBeVisible();
  return pending;
}

test("car routes offer the fastest and shortest choices using the trip estimates", async ({
  page,
}) => {
  const { trip, trochtelfingen, holzelfingen } = recorded;
  await page.route("**/api/route/route", (route) =>
    route.fulfill({
      json: {
        trip: trochtelfingen.trip,
        alternates: [holzelfingen, { trip: { ...trip, summary: { ...trip.summary, time: 3300 } } }],
      },
    }),
  );
  await page.goto(
    "/?dir=9.402225,48.234986;9.211414,48.491951&names=Geisingen|Reutlingen&mode=auto",
  );
  const cards = page.locator(".route-option");
  await expect(cards.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(cards.nth(1)).toContainText("Fastest");
  await expect(cards.nth(2)).toContainText("Shortest");
  const hint = page.getByText("The link and QR code don’t save this alternative.");
  await expect(hint).toBeHidden();
  await cards.nth(2).click();
  await expect(cards.nth(2)).toHaveAttribute("aria-pressed", "true");
  await expect(cards.nth(1)).toHaveAttribute("aria-pressed", "false");
  await cards.first().click();
  await expect(hint).toBeVisible();
});

test("the Start bar leaves room to edit a route in a short sheet", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 256 });
  await page.addInitScript(() => localStorage.setItem("owm:language", JSON.stringify("de")));
  await page.route("**/api/route/route", (route) =>
    route.fulfill({ json: { trip: recorded.trip, alternates: [recorded.trochtelfingen] } }),
  );
  await page.goto(
    "/?dir=9.402225,48.234986;9.211414,48.491951&names=Geisingen|Reutlingen&mode=auto",
  );
  const notice = page.locator(".start-from-here");
  await expect(notice).toBeVisible();
  const transit = page.locator("[data-mode=transit]");
  await transit.click({ trial: true });
  const origin = page.getByRole("combobox", { name: "Start", exact: true });
  await origin.click();
  await expect(origin).toBeFocused();
  await origin.blur();

  await page.setViewportSize({ width: 320, height: 300 });
  await page.locator(".start-button").click({ trial: true });
  await expect(notice).toBeInViewport();
  await transit.click({ trial: true });
  // With enough space, Start and its notice stay in reach at the top of the sheet.
  await page.setViewportSize({ width: 320, height: 560 });
  await expect(notice).toBeInViewport({ ratio: 1 });
  await expect(transit).toBeInViewport();
});

test("a route from a shared place fits clear of the directions panel", async ({
  page,
  context,
  devBuild,
}) => {
  await context.setGeolocation({ longitude: 9.402225, latitude: 48.234986 });
  await page.goto("/?place=9.211414,48.491951&name=Reutlingen");
  await expect(page.locator(".marker.pin")).toBeInViewport();
  await page.getByRole("button", { name: "Directions", exact: true }).first().click();
  const pending = await chooseStart(page);
  await pending.evaluate(({ release }) => release());
  if (devBuild) await mapIdle(page);
  // A marker can be inside the viewport but underneath the directions sheet.
  for (const selector of [".marker.start", ".marker.end"]) {
    const marker = page.locator(selector);
    await expect(marker).toBeInViewport({ ratio: 1 });
    await marker.click({ trial: true, timeout: 10_000 });
  }
});

test("a stop halfway along a route leaves the travel time visible", async ({ page, devBuild }) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  // The stop is at the midpoint of the recorded route, where its time normally goes.
  await page.route("**/api/route/route", (route) =>
    route.fulfill({ json: { trip: recorded.trip } }),
  );
  await page.goto(
    "/?dir=9.402225,48.234986;9.320477,48.370344;9.211414,48.491951&names=Geisingen|Stop|Reutlingen&mode=auto",
  );
  await expect(page.locator(".route-summary")).toBeVisible();
  const stop = page.locator(".marker.via");
  await expect(stop).toBeInViewport({ ratio: 1 });
  await mapIdle(page);
  const times = await stop.evaluate((el) => {
    const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
    const { left, top, right, bottom } = el.getBoundingClientRect();
    const layers = ["owm-route-time"];
    return {
      visible: map.queryRenderedFeatures({ layers }).some((f) => f.properties.selected),
      underStop: map.queryRenderedFeatures(
        [
          [left, top],
          [right, bottom],
        ],
        { layers },
      ).length,
    };
  });
  expect(times).toEqual({ visible: true, underStop: 0 });
});

test("narrowing a desktop route keeps the start marker clear of the attribution", async ({
  page,
  isMobile,
  devBuild,
}) => {
  test.skip(isMobile, "starts on desktop");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln%20Hbf|Düsseldorf%20Hbf&mode=auto",
  );
  await expect(page.locator(".route-summary")).toBeVisible();
  const credits = page.getByRole("link", { name: "Protomaps" });
  await expect(credits).toBeVisible();

  await page.setViewportSize({ width: 320, height: 480 });
  if (devBuild) await mapIdle(page);
  await page.locator(".marker.start").click({ trial: true, timeout: 10_000 });
  await page.locator(".maplibregl-ctrl-attrib summary").press("Enter");
  await expect(credits).toBeVisible();
});

async function routeToPin(page: Page) {
  await page.goto("/?dir=9.402225,48.234986;&names=Geisingen|&mode=auto#map=12/48.49/9.21");
  const pending = await recordRoutes(page);
  return { pending, release: await pickDestination(page) };
}

async function pickDestination(page: Page) {
  await expect(page.locator(".marker.start")).toBeAttached();
  let release!: () => void;
  const address = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/search/reverse?*", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const coordinates = [Number(params.get("lon")), Number(params.get("lat"))];
    await address;
    await route.fulfill({
      json: {
        features: [
          { properties: { name: "Named stop" }, geometry: { type: "Point", coordinates } },
        ],
      },
    });
  });
  await page.getByRole("button", { name: "Click on the map to choose" }).last().click();
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await page.mouse.click(width * 0.7, height * 0.28);
  await expect(page.locator(".route-summary")).toBeVisible();
  return release;
}

test("a dropped pin routes before its address arrives and keeps a new edit", async ({ page }) => {
  const { pending, release } = await routeToPin(page);
  const marker = await page.locator(".marker.end").elementHandle();
  const input = page.getByRole("combobox", { name: "Destination" });
  await input.fill("Another");
  release();
  await pending.evaluate(({ release }) => release());
  await expect(page).toHaveURL(/Named(?:\+|%20)stop/);
  await expect(input).toHaveValue("Another");
  expect(await marker?.evaluate((m) => m.isConnected)).toBe(true);
  await input.blur();
  await expect(input).toHaveValue("Named stop");
  expect(
    await pending.evaluate(({ requests }) => requests.filter((r) => r === "main")),
  ).toHaveLength(1);
});

test("a late pin name does not count as another GPS fix toward a reroute", {
  tag: "@desktop",
}, async ({ page }) => {
  const { pending, release } = await routeToPin(page);
  // Start off the planned route. A different speed lets us see each position arrive.
  const gps = await page.evaluateHandle(() => {
    let send: (speed: number, onRoute?: boolean) => void;
    navigator.geolocation.watchPosition = (fix) => {
      send = (speed, onRoute) =>
        fix({
          timestamp: Date.now(),
          coords: {
            latitude: onRoute ? 48.23447 : 48.2,
            longitude: onRoute ? 9.402801 : 9.33 + speed / 100000,
            speed,
            accuracy: 2,
          },
        } as GeolocationPosition);
      send(10);
      return 1;
    };
    return (speed: number, onRoute?: boolean) => send(speed, onRoute);
  });
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const speed = page.locator(".speedometer");
  await expect(speed).toContainText("36");
  await expect(page.locator(".speed-sign")).toHaveCount(0);
  release();
  await expect(page).toHaveURL(/Named(?:\+|%20)stop/);
  await gps.evaluate((send) => send(20));
  await expect(speed).toContainText("72");
  await gps.evaluate((send) => send(30));
  // The new route starts from the third fix, never the second one.
  await expect.poll(() => pending.evaluate(({ starts }) => starts[1])).toBeCloseTo(9.3303, 5);
  // Back on the original road while the reroute is pending, its limit applies again.
  await gps.evaluate((send) => send(5, true));
  await expect(page.locator(".nav-status")).toBeVisible();
  await expect(page.locator(".speed-sign")).toHaveText("75");
  await pending.evaluate(({ finishReroute }) => finishReroute());
  await expect(page.locator(".speed-sign")).toHaveText("30");
  // The old route's lanes finally arrive, completing its details (75 km/h).
  await pending.evaluate(({ release }) => release());
  await gps.evaluate((send) => send(10, true));
  await expect(speed).toContainText("36");
  await expect(page.locator(".speed-sign")).toHaveText("30");
  await expect(page.locator(".nav-lanes")).toHaveCount(0);
});

test("the selected route starts first and late labels don't repeat its map matching", {
  tag: "@desktop",
}, async ({ page, context, devBuild }) => {
  await page.goto("/?dir=;9.211414,48.491951&names=|Reutlingen&mode=auto");
  if (devBuild) {
    await mapIdle(page);
    expect(
      await page.evaluate(() => {
        const map = (window as unknown as { __owmMap: import("maplibre-gl").Map }).__owmMap;
        return ["owm-routes", "owm-transit"].filter((id) => map.getSource(id));
      }),
    ).toEqual([]);
  }

  // Chromium keeps the timestamp from setGeolocation. Give each GPS lookup a fresh
  // fix so a slow run doesn't cross routePosition's ten-second age limit.
  const start = { longitude: 9.402225, latitude: 48.234986 };
  await context.setGeolocation(start);
  const pending = await chooseStart(page);
  await expect(page.locator(".breakdowns")).toBeVisible();
  await expect(page.locator('[data-mode="bicycle"] .mode-time')).toHaveText("10 min");
  const before = await pending.evaluate(({ requests }) => requests);
  expect(before[0]).toBe("main");
  expect(before).toEqual(expect.arrayContaining(["reports", "traffic", "breakdown", "transit"]));

  await pending.evaluate(({ release }) => release());
  await expect(page.locator(".route-summary-via")).toContainText("B777");
  await expect(page.locator('[data-mode="pedestrian"] .mode-time')).toHaveText("10 min");
  expect(await pending.evaluate(({ requests }) => requests)).toEqual(before);

  // Only trips using the changed option should be looked up again. A new driving
  // range changes charging suggestions only. Tolls and ferries affect different tabs.
  const count = (kind: string) =>
    pending.evaluate(({ requests }, k) => requests.filter((r) => r === k).length, kind);
  await page.locator(".options-toggle").click();
  await page.getByLabel("Engine").selectOption("electric");
  await page.getByLabel("Electric car: range (km)").fill("300");
  await expect(page).toHaveURL(/[?&]ev=300\b/);
  expect(await pending.evaluate(({ requests }) => requests)).toEqual(before);
  await page.getByLabel("Avoid tolls").check();
  await expect.poll(() => count("main")).toBe(2);
  for (const tab of ["bicycle", "pedestrian"]) expect(await count(tab)).toBe(1);
  await pending.evaluate(({ setOffline }) => setOffline(true));
  await page.getByLabel("Avoid ferries").check();
  for (const tab of ["bicycle", "pedestrian"]) await expect.poll(() => count(tab)).toBe(2);
  // With no train within a short walk, the original preview also tries a longer walk.
  expect(await count("transit")).toBe(before.filter((r) => r === "transit").length);

  // A transient failure must be recoverable without changing a route option.
  const bike = page.locator('[data-mode="bicycle"] .mode-time');
  await expect(bike).toHaveText("–");
  await pending.evaluate(({ setOffline }) => setOffline(false));
  await context.setGeolocation(start);
  await page.locator(".refresh-route").click();
  await expect(bike).toHaveText("10 min");
  expect(await count("bicycle")).toBe(3);
  expect(await count("pedestrian")).toBe(2);
});

test("returning to Bike or Walk keeps complete directions but checks live reports again", {
  tag: "@desktop",
}, async ({ page }) => {
  const now = Date.now();
  await page.clock.setFixedTime(new Date(now));
  const [trip, alternative] = [recorded.trip, recorded.trochtelfingen.trip].map((t) => ({
    ...t,
    legs: t.legs.map((leg) => ({ ...leg, elevation: [42, 48, 45] })),
  }));
  const full: string[] = [];
  const traces: string[] = [];
  let reports = 0;
  let offline = false;
  await page.route("**/api/traffic/v1/events/along?*", (route) => {
    reports++;
    return route.fulfill({ json: { type: "FeatureCollection", features: [] } });
  });
  await page.route("**/api/route/route", (route) => {
    const body = route.request().postDataJSON();
    if (body.alternates) {
      full.push(body.costing);
      if (offline) return route.fulfill({ status: 503 });
    }
    return route.fulfill({ json: { trip, alternates: [{ trip: alternative }] } });
  });
  await page.route("**/api/route/trace_attributes", (route) => {
    const body = route.request().postDataJSON();
    traces.push(body.costing);
    const first = body.encoded_polyline === trip?.legs[0]?.shape;
    const path = first ? trip : alternative;
    const names = [first ? body.costing : "Park"];
    return route.fulfill({
      json: { edges: [{ names, surface: "paved", length: path?.summary.length }] },
    });
  });
  const ready = async (mode: string) => {
    await expect(page.locator(".route-via")).toHaveText([new RegExp(mode), /Park/]);
    await expect(page.locator(".breakdowns")).toContainText("Paved");
    await expect(page.locator(".start-button")).toBeEnabled();
  };
  await page.goto("/?dir=9.402225,48.234986;&names=Geisingen|&mode=bicycle#map=12/48.49/9.21");
  const nameStop = await pickDestination(page);
  await ready("bicycle");
  // The geocoder's answer changes the name, never the trip.
  nameStop();
  await expect(page).toHaveURL(/Named(?:\+|%20)stop/);
  const steps = await page.locator(".maneuvers").textContent();
  await page.locator(".route-option").last().click();
  await expect(page.locator(".route-option.selected")).toContainText("Park");
  const walk = page.locator("[data-mode=pedestrian]");
  const bike = page.locator("[data-mode=bicycle]");
  await walk.click();
  await ready("pedestrian");
  const before = { full: full.length, traces: traces.length, reports };

  await page.clock.setFixedTime(new Date(now + 40_000));
  await walk.press("ArrowLeft");
  await expect(bike).toBeFocused();
  await ready("bicycle");
  await expect(page.locator(".route-option.selected")).toContainText("bicycle");
  expect(await page.locator(".maneuvers").textContent()).toBe(steps);
  await walk.click();
  await ready("pedestrian");
  await expect.poll(() => reports).toBe(before.reports + 2);
  expect(full).toHaveLength(before.full);
  expect(traces).toHaveLength(before.traces);

  // Hits don't extend the lifetime and a failed refresh can't fall back to the old route.
  await page.clock.setFixedTime(new Date(now + 61_000));
  await bike.click();
  await ready("bicycle");
  expect(full.slice(before.full)).toEqual(["bicycle"]);
  offline = true;
  await page.locator(".refresh-route").click();
  await expect(page.locator(".maneuvers")).toHaveCount(0);
  offline = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await ready("bicycle");
  expect(full.slice(before.full)).toEqual(["bicycle", "bicycle", "bicycle"]);
});

/** A trip with the car route open. Counts what the Bike tab asks the router. */
async function openBikeTrip(page: Page, held = false) {
  await page.route("**/api/transit/**", (route) =>
    route.fulfill({ json: { itineraries: [], direct: [] } }),
  );
  const trip = {
    ...recorded.trip,
    legs: recorded.trip.legs.map((leg) => ({ ...leg, elevation: [42, 48, 45] })),
  };
  let release = () => {};
  const wait = held
    ? new Promise<void>((done) => {
        release = done;
      })
    : undefined;
  const asked = { rides: [] as unknown[], drives: 0, reports: 0 };
  await page.route("**/api/traffic/v1/events/along?*", (route) => {
    asked.reports++;
    return route.fulfill({ json: { type: "FeatureCollection", features: [] } });
  });
  await page.route("**/api/route/route", async (route) => {
    const body = route.request().postDataJSON();
    if (body.costing === "bicycle") {
      asked.rides.push(body);
      await wait;
    } else if (body.costing === "auto" && body.alternates) asked.drives++;
    // a request cancelled while it was held back can't be answered any more
    await route.fulfill({ json: { trip, alternates: [{ trip }] } }).catch(() => {});
  });
  const tab = (mode: string) => page.locator(`[data-mode=${mode}]`);
  const opened = async (mode: string) => {
    await expect(tab(mode)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".maneuvers")).toBeVisible();
    await expect(page.locator(".start-button")).toBeEnabled();
  };
  /** The car route is open, and the Bike tab has asked for its ride (the nth). */
  const compared = async (nth: number) => {
    await opened("auto");
    await expect.poll(() => asked.rides.length).toBe(nth);
    if (!held) await expect(tab("bicycle").locator(".mode-time")).toHaveText(/\d/);
  };
  await page.goto("/?dir=9.402225,48.234986;9.211414,48.491951&names=Geisingen|Reutlingen");
  await compared(1);
  return { asked, tab, opened, compared, release };
}

test("opening Bike joins the search for its time, also after a look at Walk", {
  tag: "@desktop",
}, async ({ page }) => {
  const { asked, tab, opened, release } = await openBikeTrip(page, true);
  await tab("pedestrian").click();
  await opened("pedestrian");
  await tab("bicycle").click();
  await expect(page.locator(".maneuvers")).toHaveCount(0);
  release();
  await opened("bicycle");
  expect(asked.rides).toHaveLength(1);
});

test("opening Bike shows the ride its time came from, also after a change for the car", {
  tag: "@desktop",
}, async ({ page }) => {
  const { asked, tab, opened, compared } = await openBikeTrip(page);
  // a changed trip asks for its own ride
  await page.getByRole("button", { name: "Swap start and destination" }).click();
  await compared(2);
  const { drives, reports } = asked;
  await page.locator(".options-toggle").click();
  await page.getByLabel("Avoid tolls").check();
  await page.locator(".options-toggle").click();
  await expect.poll(() => asked.drives).toBe(drives + 1);
  await opened("auto");
  // the new drive's own look-up first, so the one below is the ride's
  await expect.poll(() => asked.reports).toBeGreaterThan(reports);
  const before = asked.reports;
  await tab("bicycle").click();
  await opened("bicycle");
  expect(asked.rides).toHaveLength(2);
  expect(asked.rides[1]).not.toEqual(asked.rides[0]);
  // what is live is looked up as for any route that opens
  await expect.poll(() => asked.reports).toBeGreaterThan(before);
});

test("opening Bike asks for a new ride after a refresh and for an Outing", {
  tag: "@desktop",
}, async ({ page }) => {
  const { asked, tab, opened, compared } = await openBikeTrip(page);
  // the tab still has its time, but its ride is asked for again
  const { drives } = asked;
  await page.locator(".refresh-route").click();
  await expect.poll(() => asked.drives).toBe(drives + 1);
  await opened("auto");
  expect(asked.rides).toHaveLength(1);
  await tab("bicycle").click();
  await opened("bicycle");
  expect(asked.rides).toHaveLength(2);
  // the tab's question was the same as the opened route's
  expect(asked.rides[1]).toEqual(asked.rides[0]);

  // An Outing started on foot stays when its Tour becomes a ride, and gets one of its own.
  await tab("auto").click();
  await page.getByRole("button", { name: "Swap start and destination" }).click();
  await compared(3);
  await tab("pedestrian").click();
  await opened("pedestrian");
  await page.locator(".tools-toggle").click();
  await page.getByRole("button", { name: "By public transport" }).click();
  await tab("bicycle").click();
  await expect.poll(() => asked.rides.length).toBe(4);
});

// A different comparison route should trigger a check for avoided closures.
const baseline = encodePolyline(
  [
    [9.402225, 48.234986],
    [9.26, 48.31],
    [9.211414, 48.491951],
  ],
  6,
);

test("the Start bar explains a closure only once lifting it changes the live route", async ({
  page,
}) => {
  const straight = encodePolyline(
    [
      [7, 51],
      [7.02, 51],
    ],
    6,
  );
  const detour = encodePolyline(
    [
      [7, 51],
      [7.002, 51.0002],
      [7.01, 51.01],
      [7.02, 51],
    ],
    6,
  );
  const trip = (shape: string) => ({
    trip: { summary: { length: 2, time: 180 }, legs: [{ shape, maneuvers: [] }] },
  });
  const probes: Route[] = [];
  await page.route("**/api/route/route", (route) => {
    const body = route.request().postDataJSON();
    if (body.exclude_locations) return route.fulfill({ status: 400, json: { error_code: 442 } });
    const auto = body.costing_options?.auto;
    if (auto?.ignore_closures) {
      probes.push(route);
      return;
    }
    return route.fulfill({ json: trip(auto?.speed_types.includes("current") ? detour : straight) });
  });
  await page.route("**/api/route/trace_attributes", (route) =>
    route.fulfill({ json: { edges: [] } }),
  );
  await page.route("**/api/traffic/v1/sources", (route) =>
    route.fulfill({
      json: { sources: [{ country: "DE", lastSuccessAt: new Date().toISOString() }] },
    }),
  );
  await page.route("**/api/traffic/v1/events/along?*", (route) =>
    route.fulfill({
      json: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "LineString",
              coordinates: [
                [7, 51],
                [7.001, 51],
                [7.02, 51],
              ],
            },
            properties: {
              id: "block",
              active: true,
              blocking: true,
              kind: "closure",
              road: "K1",
              cause: "constructionWork",
              title: "K1",
              description: [],
            },
          },
        ],
      },
    }),
  );
  await page.goto("/?dir=7,51;7.02,51&names=Origin|Destination&mode=auto&simulate=1");
  await expect.poll(() => probes.length).toBe(1);
  const [probe] = probes;
  if (!probe) throw new Error("Missing live comparison");
  expect(probe.request().postDataJSON().costing_options.auto.speed_types).toContain("current");
  const summary = page.locator(".route-summary");
  await expect(summary).not.toContainText("Avoids");
  await expect(page.locator(".traffic-summary")).toContainText("No delays known");
  await probe.fulfill({ json: trip(straight) });
  await expect(summary.getByText("Avoids closure on K1 · Construction work")).toBeInViewport();
  await expect(page.getByText("No delays known")).toHaveCount(0);
  await expect(page.locator(".route-incidents")).toHaveCount(0);
  await summary.locator(".start-button").click({ trial: true });
});

test("active reports arrive independently of a slow or failed comparison", {
  tag: "@desktop",
}, async ({ page, context }) => {
  await context.setGeolocation({ longitude: 9.402225, latitude: 48.234986 });
  await page.goto("/?dir=;9.211414,48.491951&names=|Reutlingen&mode=auto");
  const reports: Route[] = [];
  await page.route("**/api/traffic/v1/events/along?*", (route) => {
    reports.push(route);
  });
  const pending = await chooseStart(page, baseline, true);
  await expect.poll(() => reports.length).toBe(1);
  const [active] = reports;
  if (!active) throw new Error("Missing report request");
  await active.fulfill({
    json: {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          id: "jam",
          geometry: { type: "Point", coordinates: [9.402801, 48.23447] },
          properties: {
            id: "jam",
            kind: "jam",
            active: true,
            title: "A slowdown",
            description: [],
          },
        },
      ],
    },
  });
  const warnings = page.locator(".route-incidents");
  await warnings.locator("summary").click();
  await expect(warnings.getByText("A slowdown")).toBeVisible();
  // The late "via" label brings in the comparison. Keep the report open.
  await pending.evaluate(({ release }) => release());
  await expect.poll(() => reports.length).toBe(2);
  const comparison = reports[1];
  if (!comparison) throw new Error("Missing comparison request");
  expect(active.request().url()).not.toBe(comparison.request().url());
  await comparison.fulfill({ status: 503 });
  await expect(warnings.getByText("A slowdown")).toBeVisible();
  expect(
    await pending.evaluate(({ requests }) => requests.filter((r) => r === "reports")),
  ).toHaveLength(2);
});

test("alerts only speaks traffic near a turn and keeps directions on screen", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("radio", { name: "Muted", exact: true }).check();
  await context.setGeolocation({ longitude: 9.402225, latitude: 48.234986 });
  await page.goto("/?dir=;9.211414,48.491951&names=|Reutlingen&mode=auto");
  await page.route("**/api/traffic/v1/events/along?*", (route) =>
    route.fulfill({
      json: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [9.404526, 48.23364] },
            properties: {
              id: "jam",
              active: true,
              kind: "jam",
              title: "Slow traffic",
              description: [],
            },
          },
        ],
      },
    }),
  );
  const pending = await chooseStart(page, undefined, true);
  await pending.evaluate(({ release }) => release());
  const speech = await page.evaluateHandle(() => {
    const calls = { said: [] as string[], cancelled: 0 };
    speechSynthesis.getVoices = () => [];
    speechSynthesis.speak = (utterance) => calls.said.push(utterance.text);
    speechSynthesis.cancel = () => calls.cancelled++;
    return calls;
  });
  await context.setGeolocation({ longitude: 9.402801, latitude: 48.23447, accuracy: 3 });
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const picker = page.getByRole("combobox", { name: "Voice guidance" });
  await expect(picker).toHaveValue("muted");
  await expect(page.locator(".nav-traffic-title")).toHaveText("Slow traffic");
  await expect(page.locator(".nav-main")).toContainText("Im Brünnle");
  expect((await speech.jsonValue()).said).toEqual([]);

  await picker.click({ trial: true });
  await picker.selectOption({ label: "Alerts only" });
  const report = expect.stringMatching(/^Traffic report ahead .*Slow traffic\.$/);
  await expect.poll(async () => (await speech.jsonValue()).said).toEqual([report]);
  // Pass the first turn and approach the next. The report isn't repeated.
  await context.setGeolocation({ longitude: 9.40328, latitude: 48.234245, accuracy: 3 });
  await expect(page.locator(".nav-main")).toContainText("Maueräcker");
  await picker.selectOption({ label: "Directions and alerts" });
  await context.setGeolocation({ longitude: 9.404047, latitude: 48.234181, accuracy: 3 });
  await expect
    .poll(async () => (await speech.jsonValue()).said)
    .toEqual([report, expect.stringContaining("Kettenacker")]);
  const before = (await speech.jsonValue()).cancelled;
  await picker.selectOption({ label: "Muted" });
  await expect.poll(async () => (await speech.jsonValue()).cancelled).toBeGreaterThan(before);
});

test("the selected route starts navigation without repeating lookups or a spoken turn when the comparison arrives", {
  tag: "@desktop",
}, async ({ page, context }) => {
  await context.setGeolocation({ longitude: 9.402225, latitude: 48.234986 });
  await page.goto("/?dir=;9.211414,48.491951&names=|Reutlingen&mode=auto");
  const pending = await chooseStart(page, baseline);
  // One GPS fix, 25 m before the first turn in the recorded trip.
  await context.setGeolocation({ longitude: 9.402801, latitude: 48.23447, accuracy: 3 });
  const spoken = await page.evaluateHandle(() => {
    const said: string[] = [];
    speechSynthesis.getVoices = () => [];
    speechSynthesis.speak = (utterance) => {
      said.push(utterance.text);
    };
    return said;
  });
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.locator(".speed-sign")).toHaveText("75");
  // The sign is already there with one fix, even while the lane lookup is pending.
  await expect(page.locator(".nav-lanes")).toHaveCount(0);
  await expect.poll(() => spoken.jsonValue()).toEqual([expect.stringContaining("Im Brünnle")]);
  const calls = () =>
    pending.evaluate(({ requests }) => ({
      limits: requests.filter((r) => r === "limits").length,
      lanes: requests.filter((r) => r === "lanes").length,
      reports: requests.filter((r) => r === "reports").length,
    }));
  const before = await calls();
  expect(before.lanes).toBeGreaterThan(0);
  expect(before.limits).toBeGreaterThan(0);
  await pending.evaluate(({ release }) => release());
  // One extra query checks the comparison line. The selected route is still current.
  await expect.poll(async () => (await calls()).reports).toBe(before.reports + 1);
  expect(await calls()).toMatchObject({ limits: before.limits, lanes: before.lanes });
  await expect(page.locator(".speed-sign")).toHaveText("75");
  await expect(page.locator(".nav-lanes .lane")).toHaveCount(2);
  await expect(page.locator(".nav-lanes .lane").last()).toHaveClass(/valid/);
  expect(await spoken.jsonValue()).toHaveLength(1);

  await context.setGeolocation({ longitude: 9.402801, latitude: 48.23447, accuracy: 3_000 });
  await expect(page.locator(".nav-gps")).toBeVisible();
  await expect(page.locator(".speed-sign")).toHaveCount(0);
});
