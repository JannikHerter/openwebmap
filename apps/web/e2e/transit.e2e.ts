import intercity from "../src/transit/fixtures/plan-amsterdam-utrecht.json" with { type: "json" };
import connections from "../src/transit/fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import { expect, mapIdle, type Page, test } from "./fixtures.ts";

/**
 * Public transport (needs the `motis` service with imported timetables, see
 * docs/data-sources/transit.md). Coordinates are the station buildings.
 */
const KOELN_DUESSELDORF =
  "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit";
const BERLIN_POTSDAM =
  "/?dir=13.3694,52.5251;13.0669,52.3921&names=Berlin Hbf|Potsdam Hbf&mode=transit";
const AMSTERDAM_UTRECHT =
  "/?dir=4.9003,52.3791;5.1101,52.0894&names=Amsterdam Centraal|Utrecht Centraal&mode=transit";

/** URLs of the transit plan requests the app sends from now on. */
function planRequests(page: Page): URL[] {
  const urls: URL[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/transit/v6/plan")) urls.push(new URL(r.url()));
  });
  return urls;
}

test("Köln Hbf → Düsseldorf Hbf by public transport lists itineraries with lines", async ({
  page,
  devBuild,
}) => {
  test.skip(!devBuild, "needs window.__owmMap of the dev build");
  await page.goto(KOELN_DUESSELDORF);
  await expect(page.getByRole("tab", { name: /Transit/ })).toHaveAttribute("aria-selected", "true");
  const first = page.locator(".itinerary-option").first();
  await expect(first).toBeVisible({ timeout: 30_000 });
  // a train line (RE/RB/S/ICE/IC …) with a label
  await expect(first.locator(".line-chip").first()).toHaveText(/\S/);
  await expect(page.locator(".itinerary-option")).not.toHaveCount(1);
  // details of the selected itinerary: departure stop + line + arrival stop
  await expect(page.locator(".legs .transit-leg").first()).toContainText("Köln");
  await expect(page.locator(".legs .transit-leg").last()).toContainText("Düsseldorf");
  await expect(page.locator(".transit-attribution")).toContainText("DELFI");
  // the selected itinerary is drawn on the map (data of the transit line source)
  const drawn = () =>
    page.evaluate(() => {
      const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
      return ["owm-transit", "owm-transit-stops"].map((id) => {
        const source = map?.getSource(id) as
          | { serialize(): { data?: { features?: unknown[] } } }
          | undefined;
        return !!source?.serialize().data?.features?.length;
      });
    });
  await expect.poll(drawn).toEqual([true, true]);
  // The trip and its stop labels disappear together when switching modes.
  await page.locator('[role="tab"][data-mode="auto"]').click();
  await expect.poll(drawn).toEqual([false, false]);
});

test("fewer transfers puts direct trains first without losing the earlier arrival", async ({
  page,
}) => {
  const plans = planRequests(page);
  await page.route("**/api/transit/v6/plan?*", (route) => route.fulfill({ json: connections }));
  await page.goto(`${KOELN_DUESSELDORF}&at=2026-11-20T17:45:00Z`);
  const rows = page.locator(".itinerary-option");
  await expect(rows.first()).toContainText("RB 48");
  const asked = plans.length;
  await page.locator(".options-toggle").click();
  const preference = page.getByLabel("Fewer transfers");
  await preference.check();
  await expect(page.locator(".options-toggle .chip-value")).toHaveText("1");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText("direct");
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".legs .transit-leg")).toHaveCount(1);
  await expect(rows.last()).toContainText("RB 48");
  await rows.last().click();
  await expect(page.locator(".legs .transit-leg")).toHaveCount(2);
  await preference.uncheck();
  await expect(rows.first()).toContainText("RB 48");
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
  expect(plans).toHaveLength(asked);
});

test("a seat forecast stays with its departure when switching connections", async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  // As in the Android UI test, give just the first ride a synthetic forecast.
  const plan = structuredClone(connections);
  const train = plan.itineraries[0]?.legs.find((leg) => leg.mode === "REGIONAL_RAIL");
  if (!train) throw new Error("Missing regional train in the Köln fixture");
  Object.assign(train, { secondClassDepartureForecast: "standingRoomOnly" });
  await page.route("**/api/transit/v6/plan?*", (route) => route.fulfill({ json: plan }));
  await page.goto(KOELN_DUESSELDORF);
  const rides = page.locator(".legs .transit-leg");
  const forecast = "2nd class · Expect standing room only at departure";
  await expect(rides.first().getByText(forecast)).toBeVisible();
  await expect(rides.nth(1)).not.toContainText("2nd class");
  expect(await rides.first().evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await page.locator(".itinerary-option").nth(1).click();
  await expect(rides).toHaveCount(1);
  await expect(rides.first()).not.toContainText("2nd class");
});

test("direct rentals from Transit and Bike keep the walks, provider and original trip", async ({
  page,
  devBuild,
}) => {
  const plans = planRequests(page);
  const start = { name: "START", lat: 52.5251, lon: 13.3694 };
  const pickup = { name: "Europaplatz", lat: 52.526, lon: 13.369 };
  const drop = { name: "Grunerstraße", lat: 52.52, lon: 13.414 };
  const end = { name: "END", lat: 52.5219, lon: 13.4132 };
  const time = (min: number) => new Date(Date.UTC(2026, 11, 20, 9, min)).toISOString();
  const offer = (systemName: string, formFactor: string, minutes: number) => ({
    startTime: time(0),
    endTime: time(minutes),
    duration: minutes * 60,
    transfers: 0,
    legs: [
      { mode: "WALK", from: start, to: pickup, duration: 60, startTime: time(0) },
      {
        mode: "RENTAL",
        from: pickup,
        to: drop,
        duration: (minutes - 4) * 60,
        startTime: time(1),
        rental: {
          providerId: systemName,
          systemName,
          formFactor,
          propulsionType: "ELECTRIC_ASSIST",
          fromStationName: pickup.name,
          toStationName: drop.name,
          url: "https://example.org/",
        },
      },
      { mode: "WALK", from: drop, to: end, duration: 180, startTime: time(minutes - 3) },
    ].map((leg) => ({ ...leg, legGeometry: { points: "" } })),
  });
  const direct = [offer("Demo", "BICYCLE", 21), offer("City", "SCOOTER_STANDING", 25)];
  await page.route("**/api/transit/v6/plan?*", (route) => {
    const rental = new URL(route.request().url()).searchParams.get("directModes") === "RENTAL";
    return route.fulfill({ json: rental ? { direct, itineraries: [] } : connections });
  });
  await page.goto("/?dir=13.3694,52.5251;13.4132,52.5219&mode=transit");
  const choices = page.locator(".itinerary-option");
  await choices.nth(1).click();
  const requests = () => plans.filter((url) => url.searchParams.get("directModes") === "RENTAL");
  expect(requests()).toHaveLength(0);
  const rent = page.getByRole("button", { name: "Rent a bike or scooter" });
  await rent.click();
  await expect(choices).toHaveCount(2);
  await expect(choices.first()).toContainText("Demo e-bike");
  await expect(choices.first().locator(".walk-chip")).toHaveCount(3);
  expect(Object.fromEntries(requests()[0]?.searchParams ?? [])).toMatchObject({
    fromPlace: "52.525100,13.369400",
    toPlace: "52.521900,13.413200",
    preTransitModes: "",
    postTransitModes: "",
    maxDirectTime: "3600",
  });
  await choices.nth(1).click();
  await expect(page.locator(".rental-leg")).toContainText("City scooter");
  await expect(page.locator(".rental-leg")).toContainText("Return at Grunerstraße");
  await expect(page.locator(".rental-leg a")).toHaveAttribute("href", "https://example.org/");
  await expect(page.locator(".transit-attribution")).toContainText("nextbike");
  await expect(page.locator(".fare-note")).toHaveCount(0);
  const back = page.getByRole("button", { name: "Back", exact: true });
  await back.click();
  await expect(choices.nth(1)).toHaveAttribute("aria-pressed", "true");
  await page.locator('[role="tab"][data-mode="bicycle"]').click();
  await expect(page.locator(".start-button")).toBeVisible({ timeout: 30_000 });
  await rent.click();
  await expect(choices).toHaveCount(2);
  await expect(page.locator(".start-button")).toHaveCount(0);
  if (devBuild) {
    await expect
      .poll(() =>
        page.evaluate(() => {
          const map = (window as unknown as { __owmMap?: import("maplibre-gl").Map }).__owmMap;
          return ["owm-routes", "owm-transit", "owm-transit-stops"].map((id) => {
            const source = map?.getSource(id) as
              | { serialize(): { data?: { features?: unknown[] } } }
              | undefined;
            return source?.serialize().data?.features?.length ?? 0;
          });
        }),
      )
      .toEqual([0, 3, 2]);
  }
  // a phone's back gesture does the same as the arrow
  await page.goBack();
  await expect(page.locator(".start-button")).toBeVisible();
});

test("only the regional connection shows the Deutschlandticket", async ({ page }) => {
  // Live results can all include an ICE. Keep the RB + ICE and direct ICE, and make
  // the fixture's third connection a regional train.
  const plan = structuredClone(connections);
  const train = plan.itineraries[2]?.legs.find((leg) => leg.mode === "HIGHSPEED_RAIL");
  if (!train) throw new Error("Missing direct train in the Köln fixture");
  Object.assign(train, { mode: "REGIONAL_RAIL", displayName: "RE1", routeShortName: "RE1" });
  await page.route("**/api/transit/v6/plan?*", (route) => route.fulfill({ json: plan }));
  await page.goto(KOELN_DUESSELDORF);

  const choices = page.locator(".itinerary-option");
  await expect(choices).toHaveCount(3);
  const covered = choices.filter({ hasText: "Deutschlandticket" });
  await expect(covered).toHaveCount(1);
  await expect(covered.locator(".line-chip")).toHaveText("RE 1");
  await expect(covered.getByText("Deutschlandticket")).toBeVisible();
});

test("the nearby station exit belongs to the selected connection’s last walk", async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  const plan = structuredClone(connections);
  const walk = plan.itineraries[0]?.legs.at(-1);
  if (!walk) throw new Error("Missing final walk in the Köln fixture");
  const nearbyExit = "Konrad-Adenauer-Platz, Treppe zur Straßenbahnhaltestelle";
  Object.assign(walk, { nearbyExit });
  await page.route("**/api/transit/v6/plan?*", (route) => route.fulfill({ json: plan }));
  await page.goto(KOELN_DUESSELDORF);

  const last = page.locator(".legs .walk-leg").last();
  await expect(last).toContainText(`Nearby station exit · ${nearbyExit}`);
  expect(await last.evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true);
  await page.locator(".itinerary-option").nth(1).click();
  await expect(page.getByText(nearbyExit)).toHaveCount(0);
});

test("wheelchair walks warn on each connection before selection, even for short walks", async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  const plan = structuredClone(connections);
  const lastWalk = plan.itineraries[0]?.legs.at(-1);
  const firstWalk = plan.itineraries[1]?.legs[0];
  if (!lastWalk || !firstWalk) throw new Error("Missing walks in the Köln fixture");
  Object.assign(lastWalk, { steps: true, duration: 45, distance: 50 });
  Object.assign(firstWalk, { stepsUnchecked: true });
  await page.route("**/api/transit/v6/plan?*", (route) => route.fulfill({ json: plan }));
  await page.goto(`${KOELN_DUESSELDORF}&wc=1`);

  const choices = page.locator(".itinerary-option");
  await expect(choices).toHaveCount(3);
  const steps = "Steps or escalator from the last stop";
  const unchecked = "Couldn’t check for steps to the first stop";
  await expect(choices.nth(0)).toHaveAccessibleName(
    /line RB 48.*Steps or escalator from the last stop/,
  );
  await expect(choices.nth(0).getByText(steps)).toBeVisible();
  await expect(choices.nth(1)).toHaveAccessibleName(new RegExp(unchecked));
  await expect(choices.nth(1).getByText(unchecked)).toBeVisible();
  await expect(choices.nth(2).locator(".leg-alert")).toHaveCount(0);
  expect(
    await choices.evaluateAll((rows) => rows.every((r) => r.scrollWidth <= r.clientWidth)),
  ).toBe(true);

  await choices.nth(0).click();
  const summary = page.locator(".transit-results .route-summary");
  await expect(summary).toContainText(steps);
  await expect(page.locator(".legs .walk-leg").last()).toHaveText(/50 m\nThis walk has steps/, {
    useInnerText: true,
  });
  await choices.nth(1).click();
  await expect(summary).toContainText(unchecked);
  await expect(summary).not.toContainText(steps);
});

test("switch direct departures from the results and the journey details", async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await page.route("**/api/transit/v6/plan?*", (route) => route.fulfill({ json: intercity }));
  await page.goto(AMSTERDAM_UTRECHT);
  const card = page.locator(".itinerary-option");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("Pl. 5");
  const picker = page.getByRole("dialog", { name: "Departures" });
  const results = page.locator(".route-list .journey-departures");
  await expect(results).toContainText("Departures (3)");
  await results.click();
  await expect(picker.locator(".scheduled")).toBeVisible();
  expect(await picker.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await picker.getByRole("button", { name: /Maastricht/ }).click();
  await expect(card).toContainText("Pl. 4");
  await expect(page.locator(".legs .headsign")).toHaveText("Maastricht");
  await page.locator(".route-details .journey-departures").click();
  await expect(picker.getByRole("button", { pressed: true })).toContainText("Maastricht");
  await picker.getByRole("button", { name: /Pl\. 5/ }).click();
  await expect(page.locator(".legs .headsign")).toHaveText("Nijmegen");
  await expect(card).toContainText("Pl. 5");
});

test("Amsterdam Centraal → Utrecht Centraal by public transport", async ({ page }) => {
  await page.goto(AMSTERDAM_UTRECHT);
  const first = page.locator(".itinerary-option").first();
  await expect(first).toBeVisible({ timeout: 30_000 });
  await expect(first.locator(".line-chip").first()).toBeVisible();
  await expect(page.locator(".legs .transit-leg").first()).toContainText("Amsterdam");
  await expect(page.locator(".legs .transit-leg").last()).toContainText("Utrecht");
  // NS trains: an estimated fare, explained with the selected connection. From 2027-06-01 this
  // fails until NS' next table is added: the yearly upkeep (docs/data-sources/transit.md)
  const priced = page.locator(".itinerary-option", { hasText: "≈ €" }).first();
  await expect(priced).toBeVisible();
  await priced.click();
  await expect(page.locator(".fare-note")).toContainText("Estimated full fare");
});

test("Berlin Hbf → Potsdam Hbf: the Berlin ABC single ticket", async ({ page }) => {
  await page.goto(BERLIN_POTSDAM);
  await expect(page.locator(".itinerary-option").first()).toBeVisible({ timeout: 30_000 });
  // S7 and RE1 stop only in Berlin and Potsdam (fares.ts, DE_SINGLES). From 2028 this fails
  // until next year's prices are added: the yearly upkeep (docs/data-sources/transit.md)
  const priced = page.locator(".itinerary-option", { hasText: "(Berlin ABC)" }).first();
  await expect(priced).toContainText("€");
  await priced.click();
  await expect(page.locator(".fare-note")).toContainText("Single ticket Berlin ABC");
});

test("removing a skipped stop keeps the chosen transit connection", async ({ page }) => {
  const plans = planRequests(page);
  await page.route("**/api/transit/v6/plan?**", (route) => route.fulfill({ json: connections }));
  await page.goto(
    "/?dir=6.9583,50.9430;6.99,51;6.7942,51.2199&names=Köln|Via|Düsseldorf&mode=transit",
  );
  const second = page.locator(".itinerary-option").nth(1);
  await second.click();
  await expect(second).toHaveAttribute("aria-pressed", "true");
  const before = plans.length;
  await page.locator(".waypoint.skipped").getByRole("button", { name: "Remove stop" }).click();
  await expect(page.locator(".waypoint")).toHaveCount(2);
  await expect(second).toHaveAttribute("aria-pressed", "true");
  expect(plans).toHaveLength(before);
});

test("a shared transit link restores mode and 'arrive by' time", async ({ page }) => {
  const plans = planRequests(page);
  // next Monday 08:30 local time — inside the imported timetable window
  const at = new Date();
  at.setDate(at.getDate() + ((8 - at.getDay()) % 7 || 7));
  at.setHours(8, 30, 0, 0);
  await page.goto(`${KOELN_DUESSELDORF}&at=${encodeURIComponent(at.toISOString())}&arrive=1`);
  await expect(page.getByLabel("When")).toHaveValue("arrive");
  await expect(page.getByLabel("Date and time")).toHaveValue(/T08:30$/);
  await expect(page.locator(".itinerary-option").first()).toBeVisible({ timeout: 30_000 });
  const plan = plans.find((u) => u.searchParams.get("arriveBy") === "true");
  expect(plan?.searchParams.get("time")).toBe(at.toISOString());

  // switching to "leave now" drops the time from the URL
  await page.getByLabel("When").selectOption("now");
  await expect.poll(() => new URL(page.url()).searchParams.get("at")).toBeNull();
  await expect(page.locator(".itinerary-option").first()).toBeVisible({ timeout: 30_000 });
});

test("a station's place card shows the next departures", async ({ page }) => {
  await page.goto("/?place=6.958300,50.943000&name=Köln Hbf&cat=railway=station");
  const departures = page.locator(".departures");
  await expect(departures.getByRole("heading", { name: "Departures" })).toBeVisible();
  const rows = departures.locator(".departure-list li");
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  expect(await rows.count()).toBeGreaterThan(3);
  await expect(rows.first().locator(".line-chip")).toHaveText(/\S/);
  await expect(rows.first().locator(".departure-headsign")).toHaveText(/\S/);
});

test("other place cards don't ask for departures", { tag: "@desktop" }, async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/transit/")) requests.push(r.url());
  });
  await page.goto("/?place=6.957800,50.940500&name=Brauhaus Früh&cat=amenity=restaurant");
  await expect(page.locator(".place-card h2")).toHaveText("Brauhaus Früh");
  await expect(page.locator(".departures")).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("a bike along asks only for trips that carry bikes and says how that is known", {
  tag: "@desktop",
}, async ({ page }) => {
  const plans = planRequests(page);
  await page.goto(KOELN_DUESSELDORF);
  await expect(page.locator(".itinerary-option, .route-error, .status").first()).toBeVisible({
    timeout: 30_000,
  });
  const asked = plans.length;
  await page.locator(".options-toggle").click();
  await page.getByLabel("Take my bike along").check();
  await expect(page.getByText("Where the operator says nothing")).toBeVisible();
  await expect(page).toHaveURL(/bikes=1/);
  const bike = (u: URL) => u.searchParams.get("requireBikeTransport") === "true";
  await expect.poll(() => plans.slice(asked).filter(bike).length).toBeGreaterThan(0);
  expect(plans.slice(asked).filter((u) => !bike(u))).toEqual([]);
});

test("park and ride asks for a drive at the start only, not in a wheelchair", {
  tag: "@desktop",
}, async ({ page }) => {
  const plans = planRequests(page);
  await page.goto(KOELN_DUESSELDORF);
  await expect(page.locator(".itinerary-option, .route-error, .status").first()).toBeVisible({
    timeout: 30_000,
  });
  const asked = plans.length;
  await page.locator(".options-toggle").click();
  await page.getByLabel("Drive to a P+R car park").check();
  await expect(page.getByText("The car stays there")).toBeVisible();
  await expect(page).toHaveURL(/pr=1/);
  const drives = (u: URL) => u.searchParams.get("preTransitModes")?.split(",").includes("CAR");
  await expect.poll(() => plans.slice(asked).filter(drives).length).toBeGreaterThan(0);
  expect(
    plans.slice(asked).some((u) => u.searchParams.get("postTransitModes")?.includes("CAR")),
  ).toBe(false);
  // in a wheelchair the option goes away and the plans don't drive
  const wc = plans.length;
  await page.getByLabel("Wheelchair – prefer step-free walks").check();
  await expect(page.getByLabel("Drive to a P+R car park")).toHaveCount(0);
  await expect.poll(() => plans.length).toBeGreaterThan(wc);
  expect(plans.slice(wc).filter(drives)).toEqual([]);
});

test("local and regional transport only leaves out ICE, IC and Flix", { tag: "@desktop" }, async ({
  page,
  browser,
}) => {
  const plans = planRequests(page);
  await page.goto(KOELN_DUESSELDORF);
  await expect(page.locator(".itinerary-option").first()).toBeVisible({ timeout: 30_000 });
  const asked = plans.length;
  await page.locator(".options-toggle").click();
  await page.getByLabel("Local and regional transport only").check();
  await expect(page.getByText("e.g. for the Deutschlandticket")).toBeVisible();
  await expect(page).toHaveURL(/reg=1/);
  const regional = (u: URL) => {
    const modes = u.searchParams.get("transitModes")?.split(",") ?? [];
    return modes.includes("REGIONAL_RAIL") && !modes.includes("HIGHSPEED_RAIL");
  };
  // the plan asked again, with the allow-list
  await expect.poll(() => plans.slice(asked).filter(regional).length).toBeGreaterThan(0);
  await expect(page.locator(".itinerary-option").first()).toBeVisible({ timeout: 30_000 });
  const chips = await page.locator(".itinerary-option .line-chip").allTextContents();
  expect(chips.length).toBeGreaterThan(0);
  for (const chip of chips) expect(chip.trim()).not.toMatch(/^(ICE|IC|EC|FLX|NJ)\b/);
  // no plan request since the box was checked went without it
  expect(plans.slice(asked).filter((u) => !regional(u))).toEqual([]);
  const shared = page.url();
  // reopened on the Car tab, the Transit tab's duration (a quick plan) is asked for with it
  await page.locator('[role="tab"][data-mode="auto"]').click();
  await expect(page).toHaveURL(/mode=auto/);
  const reloaded = plans.length;
  await page.reload();
  const quick = () =>
    plans.slice(reloaded).filter((u) => u.searchParams.get("numItineraries") === "1");
  await expect.poll(() => quick().length).toBeGreaterThan(0);
  expect(quick().filter((u) => !regional(u))).toEqual([]);
  // a shared link turns it on for someone else (a new context: no saved settings)
  // (the project's device: newContext() doesn't take it on by itself)
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = test.info().project.use;
  const other = await browser.newContext({
    viewport,
    userAgent,
    deviceScaleFactor,
    isMobile,
    hasTouch,
  });
  try {
    const recipient = await other.newPage();
    const theirs = planRequests(recipient);
    await recipient.goto(shared);
    await recipient.locator(".options-toggle").click();
    await expect(recipient.getByLabel("Local and regional transport only")).toBeChecked();
    await expect.poll(() => theirs.filter(regional).length).toBeGreaterThan(0);
    expect(theirs.filter((u) => !regional(u))).toEqual([]);
  } finally {
    await other.close();
  }
});

test("a transit trip from a place along a drive fits above the directions sheet", async ({
  page,
  context,
  devBuild,
}) => {
  await page.route("**/api/transit/v6/plan?**", (route) => route.fulfill({ json: connections }));
  // A café by the destination of the recorded Köln → Düsseldorf connection.
  const cafe = {
    type: "Feature",
    geometry: { type: "Point", coordinates: [6.7942, 51.2199] },
    properties: {
      name: "Station café",
      osm_type: "N",
      osm_id: 32,
      osm_key: "amenity",
      osm_value: "cafe",
    },
  };
  await page.route("**/api/search/reverse?**", (route) =>
    route.fulfill({ json: { features: [cafe] } }),
  );
  await page.goto(KOELN_DUESSELDORF.replace("mode=transit", "mode=auto"));
  const along = page.getByRole("region", { name: "Along the route" });
  await along.getByRole("button", { name: "Cafés" }).click({ timeout: 20_000 });
  await along.locator(".list-item").first().click();
  await expect(page.locator(".marker.pin")).toBeInViewport();
  if (devBuild) await mapIdle(page);
  await page.getByRole("button", { name: "Directions", exact: true }).first().click();
  await page.getByRole("tab", { name: /Transit/ }).click();
  await page.getByRole("combobox", { name: "Start", exact: true }).click();
  // Chromium timestamps the fix when set. Opening the café can take longer than 10 seconds.
  await context.setGeolocation({ longitude: 6.9583, latitude: 50.943 });
  await page.getByRole("option", { name: "Your location" }).click();
  await expect(page.locator(".itinerary-option").first()).toBeVisible();
  if (devBuild) await mapIdle(page);
  // A marker can be inside the viewport but underneath the directions sheet.
  for (const selector of [".marker.start", ".marker.end"]) {
    const marker = page.locator(selector);
    await expect(marker).toBeInViewport({ ratio: 1 });
    await marker.click({ trial: true, timeout: 10_000 });
  }
});
