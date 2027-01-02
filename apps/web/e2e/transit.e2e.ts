import intercity from "../src/transit/fixtures/plan-amsterdam-utrecht.json" with { type: "json" };
import connections from "../src/transit/fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import { expect, type Locator, test } from "./fixtures.ts";

/**
 * Public transport against the real timetables (needs the `motis` service with imported
 * timetables, see docs/data-sources/transit.md), and how its long texts fit. What the app asks
 * for and makes of a plan: src/transit/*.app.test.ts. Coordinates are the station buildings.
 */
const LIVE = { timeout: 30_000 };

test("Berlin Hbf → Potsdam Hbf lists connections, with the Berlin ABC single ticket", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.goto(
    "/?dir=13.3694,52.5251;13.0669,52.3921&names=Berlin Hbf|Potsdam Hbf&mode=transit",
  );
  const connections = page.locator(".itinerary-option");
  // (at some times one card: departures from the same stops are grouped)
  await expect(connections.first()).toBeVisible(LIVE);
  // S7 and RE1 stop only in Berlin and Potsdam (fares.rs, DE_SINGLES). From 2028 this fails
  // until next year's prices are added: the yearly upkeep (docs/data-sources/transit.md)
  const priced = connections.filter({ hasText: "(Berlin ABC)" }).first();
  await expect(priced).toContainText("€");
  await priced.click();
  await expect(page.locator(".fare-note")).toContainText("Single ticket Berlin ABC");
  const rides = page.locator(".legs .transit-leg");
  await expect(rides.first()).toContainText("Berlin");
  await expect(rides.first().locator(".line-chip")).toHaveText(/\S/);
  await expect(rides.last()).toContainText("Potsdam");
});

test("Amsterdam Centraal → Utrecht Centraal: an estimated fare", { tag: "@desktop" }, async ({
  page,
}) => {
  await page.goto(
    "/?dir=4.9003,52.3791;5.1101,52.0894&names=Amsterdam Centraal|Utrecht Centraal&mode=transit",
  );
  // NS trains: an estimated fare, explained with the selected connection. From 2027-06-01 this
  // fails until NS' next table is added: the yearly upkeep (docs/data-sources/transit.md)
  const priced = page.locator(".itinerary-option", { hasText: "≈ €" }).first();
  await expect(priced).toBeVisible(LIVE);
  await priced.click();
  await expect(page.locator(".fare-note")).toContainText("Estimated full fare");
});

test("a station's place card shows the next departures and a service's stops", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/?place=6.958300,50.943000&name=Köln Hbf&cat=railway=station");
  const rows = page.locator(".departures .departure-list li");
  await expect(rows.first()).toBeVisible(LIVE);
  expect(await rows.count()).toBeGreaterThan(3);
  await expect(rows.first().locator(".line-chip")).toHaveText(/\S/);
  await expect(rows.first().locator(".departure-headsign")).toHaveText(/\S/);

  await rows.first().getByRole("button").click();
  const stops = page.locator(".trip-stops");
  await expect(stops.locator(".boarding")).toContainText(/Scheduled · .*\d:\d\d/, LIVE);
  expect(await stops.locator("li").count()).toBeGreaterThan(1);
  const body = page.locator(".trip-stops-body");
  expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("long notes on a connection and its departures fit a narrow phone", {
  tag: "@desktop",
}, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const plan = structuredClone(connections);
  const [first, second] = plan.itineraries;
  const train = first?.legs.find((leg) => leg.mode === "REGIONAL_RAIL");
  const lastWalk = first?.legs.at(-1);
  const firstWalk = second?.legs[0];
  if (!train || !lastWalk || !firstWalk) throw new Error("Missing legs in the Köln fixture");
  Object.assign(train, { secondClassDepartureForecast: "standingRoomOnly" });
  const nearbyExit = "Konrad-Adenauer-Platz, Treppe zur Straßenbahnhaltestelle";
  Object.assign(lastWalk, { nearbyExit, steps: true });
  Object.assign(firstWalk, { stepsUnchecked: true });
  // and three direct trains, which share one row and a dialog
  const itineraries = [...plan.itineraries, ...intercity.itineraries];
  await page.route("**/api/transit/v6/plan?*", (route) =>
    route.fulfill({ json: { ...plan, itineraries } }),
  );
  await page.goto(
    "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit&wc=1",
  );
  const fits = (rows: Locator) =>
    rows.evaluateAll((els) => els.map((el) => el.scrollWidth <= el.clientWidth));

  const choices = page.locator(".itinerary-option");
  await expect(choices).toHaveCount(4);
  await expect(choices.getByText("Steps or escalator from the last stop")).toBeVisible();
  await expect(choices.getByText("Couldn’t check for steps to the first stop")).toBeVisible();
  expect(await fits(choices)).toEqual([true, true, true, true]);

  await choices.filter({ hasText: "RB 48" }).click();
  const rides = page.locator(".legs .transit-leg");
  await expect(rides.first()).toContainText("Expect standing room only at departure");
  expect(await fits(rides)).toEqual([true, true]);
  const lastLeg = page.locator(".legs .walk-leg").last();
  await expect(lastLeg).toContainText(nearbyExit);
  expect(await fits(lastLeg)).toEqual([true]);

  await page.locator(".route-list .journey-departures").click();
  const picker = page.getByRole("dialog", { name: "Departures" });
  await expect(picker.locator(".scheduled")).toBeVisible();
  expect(await fits(picker)).toEqual([true]);
});

// Only a browser scrolls: the rest of the two lists is in src/transit/sharedBikes.app.test.ts
test("the trips with shared bikes move nothing, and the line leads to them and back", {
  tag: "@phone",
}, async ({ page }) => {
  // (so narrow that the line's result takes two lines)
  await page.setViewportSize({ width: 360, height: 640 });
  const shared = structuredClone(connections);
  // (the first trips take an hour, a shorter text than the minutes of the shared ones)
  const alone = structuredClone(connections);
  for (const it of alone.itineraries) it.duration = 3600;
  for (const it of shared.itineraries) {
    it.duration = 3300;
    it.endTime = new Date(Date.parse(it.endTime) - 12 * 60_000).toISOString();
    Object.assign(it.legs.at(-1) ?? {}, {
      mode: "RENTAL",
      rental: { systemName: "nextbike", formFactor: "BICYCLE" },
    });
  }
  let answer = () => {};
  const asked = new Promise<void>((done) => {
    answer = done;
  });
  await page.route("**/api/transit/v6/plan?*", async (route) => {
    const sharing = new URL(route.request().url()).searchParams
      .get("directModes")
      ?.includes("RENTAL");
    if (sharing) await asked;
    await route.fulfill({ json: sharing ? shared : alone });
  });
  await page.goto(
    "/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln Hbf|Düsseldorf Hbf&mode=transit&rent=1&at=2026-11-20T17:45:00Z",
  );
  const line = page.locator(".sharing-line");
  await expect(line).toContainText("Looking for trips…");
  // to the line, in the sheet (scrollIntoView would move the page too)
  await page.locator(".panel-body").evaluate((body) => {
    const line = body.querySelector(".sharing-line") as Element;
    body.scrollTop = line.getBoundingClientRect().top - body.getBoundingClientRect().top;
  });
  const top = (el: Element) => Math.round(el.getBoundingClientRect().top);
  const places = async () => [
    await page.locator(".panel").evaluate(top),
    await line.evaluate(top),
    await page.locator(".itinerary-option").first().evaluate(top),
  ];
  // after scrolling: the browser rounds how far to its own pixels
  const near = (now: number[], then: number[]) =>
    now.every((y, i) => Math.abs(y - (then[i] ?? 0)) <= 1);
  const details = page.locator(".route-details");
  const before = await places();
  const read = await details.evaluate(top);

  answer();
  await expect(line.getByRole("button")).toContainText("sooner");
  expect(await places()).toEqual(before);
  expect(await details.evaluate(top)).toBe(read);

  await line.getByRole("button").click();
  const title = page.locator(".sharing-title");
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport();
  // the sheet's content scrolled, not the page with the sheet
  expect(await page.locator(".panel").evaluate(top)).toBe(before[0]);

  // a trip chosen there stays under the finger, though the details above its list go below it
  const ride = page.locator(".route-list").last().locator(".itinerary-option").first();
  const tapped = await ride.evaluate(top);
  await ride.click();
  await expect(ride).toHaveAttribute("aria-pressed", "true");
  expect(await details.evaluate(top)).toBeGreaterThan(tapped);
  expect(near([await ride.evaluate(top)], [tapped])).toBe(true);

  // back also from a folded sheet, where nothing scrolls
  await page.locator(".sheet-toggle").click();
  await expect(page.locator(".panel-body")).toBeHidden();
  await page.goBack();
  await expect(line.getByRole("button")).toBeFocused();
  await expect.poll(async () => near(await places(), before)).toBe(true);
});
