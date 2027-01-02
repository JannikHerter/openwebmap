// @vitest-environment page
import type { ChargeLocation, ChargingResponse } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { expect, test, vi } from "vitest";
import { densify, type LngLat } from "../lib/geo.ts";
import {
  type App,
  act,
  change,
  click,
  fill,
  focused,
  openApp,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import { breakRules } from "../test/drive.ts";
import { askedRouter, stopsOf, straightRoutes, straightTrip } from "../test/router.ts";

const ALONG = "/api/places/v1/charging/along";
const COLOGNE_BERLIN = "/?dir=6.9603,50.9375;13.3777,52.5163&names=Köln|Berlin&mode=auto";
const planned = ({ $ }: App) => waitFor(() => expect($(".route-summary")).not.toBeNull());

/** A charger in the middle of the stretch asked about. */
function chargerOn(url: URL): ChargingResponse {
  const line = decodePolyline(url.searchParams.get("line") ?? "", 5) as LngLat[];
  const lngLat = line[Math.floor(line.length / 2)] as LngLat;
  const charger: ChargeLocation = {
    id: `bnetza:${lngLat[0]}`,
    name: `Charger ${lngLat[0].toFixed(1)}`,
    lngLat,
    connectors: [{ plug: "ccs", powerKw: 150, dc: true, total: 4 }],
    source: "bnetza",
  };
  return { locations: [charger], fetched: { bnetza: "2026-12-01T00:00:00Z" } };
}

test("an electric car gets charging stops on a long drive, and can add them", async () => {
  const options = {
    position: [6.9603, 50.9375] as LngLat,
    routes: {
      ...straightRoutes((body) => {
        const stops = stopsOf(body);
        // a point every few km, as a real road has
        const lines = stops.slice(1).map((to, i) => densify([stops[i] as LngLat, to], 3000));
        return { trip: straightTrip(stops, { lines, speed: 100 }) };
      }),
      [ALONG]: (_: Request, url: URL) => chargerOn(url),
    },
  };
  // 480 km at 100 km/h and 10 degrees, with four fifths of the 450 on paper: two stops
  let app = await openApp(`${COLOGNE_BERLIN}&ev=450`, options);
  const stops = () => screen.findByRole("region", { name: "Charging stops" });
  const estimates = async () =>
    within(await stops())
      .getAllByRole("listitem")
      .map((li) => li.textContent);
  expect((await stops()).textContent).toContain("Charging stops: 2");
  // one lookup along each stretch of the route, not a box every few km
  // (React's StrictMode plans twice)
  const lookups = app.asked("/api/places/v1/charging*").map((url) => url.pathname + url.search);
  expect(new Set(lookups).size).toBe(2);
  for (const lookup of lookups) expect(lookup).toContain(ALONG);
  expect(app.asked(ALONG)[0]?.searchParams.get("minKw")).toBe("50");
  expect(app.map.data("owm-ev-stops").map((f) => f.properties.n)).toEqual(["1", "2"]);

  await click(within(await stops()).getByRole("button", { name: "Add them to the route" }));
  await waitFor(async () =>
    expect((await askedRouter(app)).some((body) => body.locations.length === 4)).toBe(true),
  );
  await waitFor(async () => expect((await stops()).textContent).toContain("cover the trip"));
  expect(within(await stops()).queryByRole("button")).toBeNull();
  expect(app.$(".route-summary")?.textContent).toContain("Driving only");
  const total = /driving .* charging\. Total with stops/;
  expect((await stops()).querySelector(".ev-total")?.textContent).toMatch(total);
  const added = await estimates();
  expect(added).toEqual([
    expect.stringMatching(/^Charger .*150 kW.*≈ 5–10 min charging/),
    expect.stringMatching(/^Charger .*150 kW.*≈ 5–10 min charging/),
  ]);

  const link = location.pathname + location.search;
  await click(screen.getByRole("button", { name: "Start" }));
  // 4 h 45 min driving plus 7 min per charge, the middle of each range in whole minutes.
  await waitFor(() => expect(app.$(".nav-eta")?.textContent).toContain("4 h 59 min"));

  // the link keeps the stops, what they charge with and so their times
  app = await openApp(link, { ...options, keepStorage: true });
  await waitFor(async () => expect(await estimates()).toEqual(added));
  expect((await stops()).querySelector(".ev-total")?.textContent).toMatch(total);
});

test("the reserve is a target when the first charger is reached below it", async () => {
  const trip = "/?dir=7,51;7.1,51;8,51&names=A|Charger|B&mode=auto&ev=180&evs=10";
  await openApp(`${trip}&chg=1&chgKw=bnetza:150`, { routes: straightRoutes({ speed: 90 }) });
  const plan = await screen.findByRole("region", { name: "Charging stops" });
  expect(within(plan).getByRole("listitem").textContent).toContain("5% →");
  expect(plan.textContent).toContain("The charge may drop below what you want to keep.");
  expect(plan.textContent).toContain("10% at departure");
  expect(plan.textContent).toContain("Your reserve target is 20%");
  expect(plan.textContent).toContain("Check charger availability before you go.");
});

test("charging must fit the stay and counts only once in the trip total", async () => {
  const drive = async (stay: number | undefined, power = "bnetza:50") => {
    const url = "/?dir=7,51;9,51;10,51;11,51&names=A|Charger|Lunch|B&mode=auto&ev=250";
    const visits = stay ? `1-${stay},2-15` : "2-15";
    await openApp(`${url}&chg=1&chgKw=${power}&stay=${visits}`, {
      routes: straightRoutes({ speed: 90 }),
    });
    return (await screen.findByRole("region", { name: "Charging stops" })).textContent;
  };
  const short = await drive(5);
  expect(short).toMatch(/30–45% → 40–55% charge/);
  expect(short).toMatch(/Stay too short.*\d+ more min/);
  expect(short).not.toMatch(/cover the trip|Arrive with|reserve target/);
  const enough = await drive(45);
  expect(enough).toContain("cover the trip");
  // 280 km at 90 km/h plus 45 min charging stop and 15 min lunch.
  expect(enough).toContain("3 h 7 min driving + 1 h at stops. Total ≈ 4 h 7 min.");
  const unknown = await drive(45, "");
  expect(unknown).toContain("Check whether your stay is long enough");
  expect(unknown).not.toMatch(/cover the trip|Arrive with|reserve target|Total ≈/);
  const untimed = await drive(undefined, "");
  expect(untimed).toContain("Charger power is missing. Arrive with");
  expect(screen.getByText(/Driving only/)).toBeTruthy();
});

test("the time without traffic arriving late doesn't plan the stops again", async () => {
  let answerUsual = () => {};
  const usual = new Promise<void>((resolve) => {
    answerUsual = resolve;
  });
  const app = await openApp(`${COLOGNE_BERLIN}&ev=450`, {
    routes: {
      ...straightRoutes(async (body) => {
        const stops = stopsOf(body) as [LngLat, LngLat];
        const live = body.costing_options?.auto?.speed_types?.includes("current");
        if (!live) await usual;
        const lines = [densify(stops, 3000)];
        return { trip: straightTrip(stops, { lines, speed: live ? 100 : 130 }) };
      }),
      [ALONG]: (_: Request, url: URL) => chargerOn(url),
    },
  });
  await screen.findByText(/Charging stops: 2/);
  const asked = app.asked(ALONG).length;
  expect(screen.queryByText(/slower due to traffic/)).toBeNull();
  await act(async () => answerUsual());
  await screen.findByText(/slower due to traffic/);
  expect(screen.queryByText(/Charging stops: 2/)).not.toBeNull();
  expect(app.asked(ALONG)).toHaveLength(asked);
});

test.each([
  // 1.7 km in about seven minutes, then just 300 m.
  { lat: 52.3626, speed: 15, language: "en", expected: "≈ 0.2 l petrol · 0.4 kg CO₂" },
  { lat: 52.3752, speed: 30, language: "de", expected: "≈ 0,02 l Benzin · 0,05 kg CO₂" },
])("a short drive shows $expected", async ({ lat, speed, language, expected }) => {
  const app = await openApp(`/?dir=9.7414,52.3779;9.7414,${lat}&mode=auto`, {
    stored: { language },
    routes: straightRoutes({ speed }),
  });
  await planned(app);
  expect(app.$(".route-facts")?.textContent).toContain(expected);
});

test("changing the engine or typing an electric car's range keeps the route", async () => {
  const trip = "/?dir=6.9603,50.9375;7.0982,50.7374&names=Cologne|Bonn&mode=auto";
  const routes = straightRoutes();
  const app = await openApp(trip, { routes });
  const { $, $$ } = app;
  const drives = async () =>
    (await askedRouter(app)).filter((b) => b.costing === "auto" && b.alternates).length;
  const energy = () =>
    $$(".route-facts .fact").find((fact) => fact.textContent?.includes("≈"))?.textContent;
  const engine = () => screen.getByLabelText<HTMLSelectElement>("Engine");
  const range = () => screen.getByLabelText<HTMLInputElement>("Electric car: range (km)");
  await planned(app);
  const original = await drives();
  expect(original).toBeGreaterThan(0);
  await click($(".options-toggle"));
  expect(energy()).toContain("l petrol ·");
  await change(engine(), "Diesel");
  expect(energy()).toMatch(/l diesel · \d+ kg CO₂/);
  await change(engine(), "Petrol hybrid");
  expect(energy()).toMatch(/l petrol \(hybrid\) · \d+ kg CO₂/);
  expect(location.search).not.toMatch(/diesel|hybrid/);
  await change(engine(), "Electric");
  // leaving without a range goes back to the fuel in effect
  await focused(range);
  await act(async () => range().blur());
  expect(engine().value).toBe("hybrid");
  await change(engine(), "Electric");
  // "3" and "30" are no range yet: the field keeps them, and the route stays
  for (const typed of ["3", "30"]) {
    await fill(range(), typed);
    expect(range().value).toBe(typed);
    expect(location.search).not.toContain("ev=");
    expect(energy()).toContain("petrol (hybrid)");
  }
  await fill(range(), "300");
  await waitFor(() => expect(location.search).toMatch(/[?&]ev=300\b/));
  expect(energy()).toContain("kWh");
  // today's charge is in the link and gone tomorrow, the reserve stays on the device
  await change(screen.getByLabelText<HTMLSelectElement>("Charge at departure"), "45%");
  await change(screen.getByLabelText<HTMLSelectElement>("Keep at least"), "10%");
  await waitFor(() => expect(location.search).toContain("ev=300&evs=45&evr=10"));
  await waitFor(() =>
    expect($(".ev-note")?.textContent).toMatch(/without charging\. Arrive with ≈ 35–40% charge\./),
  );
  expect(localStorage.getItem("owm:route-options")).toContain('"evReservePct":10');
  expect(localStorage.getItem("owm:route-options")).not.toContain("evStartPct");
  await fill(range(), "");
  await waitFor(() => expect(location.search).not.toContain("ev="));
  expect(energy()).toContain("petrol (hybrid)");
  expect($(".route-summary")).not.toBeNull();
  expect(await drives()).toBe(original);

  const again = await openApp(trip, { routes, keepStorage: true });
  await planned(again);
  expect(
    again.$$(".route-facts .fact").some((f) => f.textContent?.includes("petrol (hybrid)")),
  ).toBe(true);
});

test("an electric car's use counts the hills and the cold on the way", async () => {
  const trip = "/?dir=6.9603,50.9375;9.5,51.3&names=Köln|Kassel&mode=auto&ev=500";
  /** The road climbs by `rise` metres every 5 km. */
  const drive = async (rise: number, tempC: number) => {
    const app = await openApp(trip, {
      routes: {
        ...straightRoutes((body) => {
          const stops = stopsOf(body) as [LngLat, LngLat];
          return { trip: straightTrip(stops, { lines: [densify(stops, 3000)], speed: 100 }) };
        }),
        "/api/route/trace_attributes": {
          edges: Array.from({ length: 50 }, (_, i) => ({
            length: 5,
            mean_elevation: 200 + i * rise,
          })),
        },
        "/api/places/v1/forecast": {
          source: "dwd",
          station: { name: "KASSEL", distanceKm: 3 },
          days: [],
          hours: Array.from({ length: 24 }, (_, i) => ({
            time: new Date(Date.now() + i * 3_600_000).toISOString(),
            tempC,
          })),
        },
      },
    });
    await screen.findByText(/Forecast: Deutscher Wetterdienst/);
    const facts = app.$(".route-facts")?.textContent ?? "";
    const [low, high] = (facts.match(/≈ (\d+)–(\d+) kWh/) ?? []).slice(1).map(Number);
    return { app, facts, low: low as number, high: high as number };
  };
  const mild = await drive(0, 20);
  expect(mild.facts).toContain("0 m uphill and 20° on the way");
  const winter = await drive(10, -5);
  expect(winter.facts).toContain("m uphill and -5° on the way");
  expect(winter.low).toBeGreaterThan(mild.low + 5);
  // how a car heats makes a difference
  expect(winter.high - winter.low).toBeGreaterThan(mild.high - mild.low);
  // the heights come with the road types: no request of their own
  const asked = (await askedRouter(winter.app, "trace_attributes")).map(
    (b): string[] => b.filters.attributes,
  );
  const heights = asked.filter((attributes) => attributes.includes("edge.mean_elevation"));
  expect(heights.length).toBeGreaterThan(0);
  for (const attributes of heights) expect(attributes).toContain("edge.surface");
});

test("a city route counts the traffic lights on the way", async () => {
  const app = await openApp(
    "/?dir=6.9475,50.9361;6.9150,50.9500&names=Neumarkt|Ehrenfeld&mode=auto",
    {
      routes: {
        ...straightRoutes(),
        "/api/route/trace_attributes": {
          edges: [
            { length: 1, road_class: "secondary", traffic_signal: true },
            { length: 1, road_class: "secondary" },
            { length: 0.5, road_class: "secondary", end_node: { traffic_signal: true } },
          ],
        },
      },
    },
  );
  await waitFor(() =>
    expect(app.$(".route-signals")?.textContent).toBe("2 traffic lights on the way"),
  );
  await waitFor(() => expect(app.map.data("owm-route-signals")).toHaveLength(2));
});

test("charging can overlap a scheduled wait at either end of the estimate", async () => {
  const app = await openApp(
    "/?dir=10,50;10.84,50;11.68,50;12.52,50&names=Home|First|Second|End&mode=auto&ev=110" +
      "&chg=1,2&chgKw=bnetza:40,bnetza:50&at=2026-12-28T07:00Z" +
      "&stay=1-30&after=1-2026-12-28T09:00Z,2-2026-12-28T10:12Z",
    { now: "2026-12-27T12:00Z", routes: straightRoutes() },
  );
  await screen.findByText(/Charging stops: 2/);
  // An hour to each stop. The first wait lasts an hour despite the 30-minute stay.
  // At the second, 12 minutes cover the shorter charge and part of the longer one.
  expect(app.$(".route-summary-text")?.textContent).toContain("incl. 1 h 12 min at stops");
  expect(app.$(".ev-stops li:last-child")?.textContent).toContain("10–15 min charging");
  expect(app.$(".ev-total")?.textContent).toContain(
    "3 h driving + 1 h 12 min – 1 h 15 min at stops. Total ≈ 4 h 12 min – 4 h 15 min.",
  );
});

test.each(["old", "shared"])(
  "guidance counts down a charging break only once with the %s rules",
  async (rules) => {
    // A shared plan with three one-hour legs. The first charge fits in a 45-minute visit.
    const app = await openApp(
      "/?dir=10,50;10.84,50;11.68,50;12.52,50&names=Home|First|Second|End&mode=auto&ev=110&chg=1,2&chgKw=bnetza:40,bnetza:50&stay=1-45",
      {
        stored: { sharedNavigationRules: rules === "shared" },
        now: "2026-12-28T07:00:00Z",
        timeZone: "Europe/Berlin",
        position: [10, 50],
        routes: straightRoutes((body) => {
          const points = stopsOf(body);
          // After the first reroute the road ends 67 m from the second charger.
          if (points.length === 3) points[1] = [11.68, 50.0006];
          return { trip: straightTrip(points) };
        }),
      },
    );
    await screen.findByText(/Charging stops: 2/);
    expect(app.$(".ev-stops li:last-child")?.textContent).toContain("10–15 min charging");
    await click(screen.getByRole("button", { name: "Start" }));
    const eta = () => app.$(".nav-eta")?.textContent;
    // As on Android, the clock uses the middle of the range (12 min).
    await waitFor(() => expect(eta()).toMatch(/^11:57 AM3 h 12 min/));
    await app.device.move([10.84, 50]);
    await waitFor(() => expect(eta()).toMatch(/^10:12 AM2 h 12 min/));
    // A reroute from beside the first charger must carry only the second one's wait.
    for (let i = 0; i < 3; i++) await app.device.move([10.84, 50.002 + i * 0.00001]);
    await waitFor(async () => {
      const drive = (await askedRouter(app)).findLast((b) => b.costing === "auto");
      expect(drive.locations.map((l: { waiting?: number }) => l.waiting ?? 0)).toEqual([0, 720, 0]);
    });
    await waitFor(() => expect(app.$(".nav-status")).toBeNull());
    expect(eta()).toMatch(/^10:12 AM2 h 12 min/);
    // Within reach for rerouting, still driving the last 29 m to the charger.
    await app.device.move([11.6796, 50.0006], { speed: 5 });
    expect(eta()).toMatch(/^9:12 AM1 h 12 min/);
    await app.device.move([11.68, 50], { speed: 0 });
    expect(eta()).toMatch(/^9:12 AM1 h 12 min/);
    // The browser may report no new positions while parked.
    await tick(60_000);
    expect(eta()).toMatch(/^9:12 AM1 h 11 min/);
    vi.setSystemTime(Date.now() + 4 * 60_000);
    // Three fixes off the road reroute from the car park, without the charger.
    for (let i = 0; i < 2; i++) await app.device.move([11.68, 50], { speed: 0 });
    await waitFor(async () => expect((await askedRouter(app)).at(-1).locations).toHaveLength(2));
    await waitFor(() => expect(app.$(".nav-status")).toBeNull());
    expect(eta()).toMatch(/^9:12 AM1 h 7 min/);
    // Switching back to the old rules while parked keeps the same break.
    if (rules === "shared") {
      const failed = await breakRules();
      await app.device.move([11.68, 50], { speed: 0 });
      await waitFor(() => expect(failed).toHaveBeenCalledOnce());
      await app.device.move([11.68, 50], { speed: 0 });
      await waitFor(() => expect(eta()).toMatch(/^9:12 AM1 h 7 min/));
    }
    // Leaving early drops the unspent minutes. Driving back past it doesn't start it again.
    vi.setSystemTime(Date.now() + 10_000);
    await app.device.move([11.681, 50], { speed: 8 });
    expect(eta()).toMatch(/^9:05 AM1 h ·/);
    await app.device.move([11.68, 50]);
    expect(eta()).toMatch(/^9:05 AM1 h ·/);
    expect(new URL(location.href).searchParams.get("stay")).toBe("1-45");
  },
);
