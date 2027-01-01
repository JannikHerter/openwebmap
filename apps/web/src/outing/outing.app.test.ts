// @vitest-environment page
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  type App,
  button,
  change,
  click,
  fill,
  openApp,
  type Routes,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { catchDownloads } from "../test/downloads.ts";
import { askedRouter, followTrace, stopsOf, straightRoutes, straightTrip } from "../test/router.ts";
import type { MotisItinerary, MotisLeg, MotisPlanResponse } from "../transit/motis.ts";
import type { Stage } from "./hikes.ts";

const PLAN = "/api/transit/v6/plan";
const HANNOVER: LngLat = [9.7409, 52.3766];
const SCHIERKE: LngLat = [10.663, 51.7656];
const BROCKEN: LngLat = [10.6157, 51.7991];
// Schierke → Brocken on foot, as an Outing from Hannover on a Saturday morning
const OUTING =
  `/?dir=${SCHIERKE};${BROCKEN}&names=Schierke|Brocken&mode=pedestrian` +
  `&ofrom=${HANNOVER}&oname=Hannover&at=2026-06-13T08:00:00`;

const MINUTE = 60_000;
const leg = (mode: MotisLeg["mode"], start: number, minutes: number, to = "Stop"): MotisLeg => {
  const [startTime, endTime] = [start, start + minutes * MINUTE].map((ms) =>
    new Date(ms).toISOString(),
  ) as [string, string];
  return {
    ...{ mode, duration: minutes * 60, realTime: false, startTime, endTime },
    ...{ scheduledStartTime: startTime, scheduledEndTime: endTime },
    from: { name: "Stop", lat: 52, lon: 10, departure: startTime },
    to: { name: to, lat: 52.1, lon: 10.1, arrival: endTime },
    legGeometry: { points: "", precision: 6, length: 0 },
    ...(mode === "REGIONAL_RAIL" && { routeShortName: "RE 1", tripId: "re1", headsign: to }),
  };
};
/** A train an hour long, ten minutes after (or before) any time; with a drive to it if asked. */
function timetable(_: Request, { searchParams: q }: URL): MotisPlanResponse {
  const at = Date.parse(q.get("time") ?? "");
  const legs = drives(q)
    ? [leg("CAR", at, 20, "P+R Goslar"), leg("REGIONAL_RAIL", at + 30 * MINUTE, 60)]
    : [leg("REGIONAL_RAIL", at + (q.get("arriveBy") === "true" ? -70 : 10) * MINUTE, 60)];
  const [first, last] = [legs[0] as MotisLeg, legs.at(-1) as MotisLeg];
  const itinerary: MotisItinerary = {
    ...{ startTime: first.startTime, endTime: last.endTime, transfers: 0, legs },
    duration: (Date.parse(last.endTime) - Date.parse(first.startTime)) / 1000,
  };
  return { itineraries: [itinerary], direct: [] };
}
const drives = (q: URLSearchParams) => q.get("preTransitModes")?.includes("CAR") ?? false;

/** Walks climb 600 m at 4 km/h, drives take 100 km/h. */
const routes: Routes = {
  ...straightRoutes((body) =>
    body.exclude_locations
      ? Response.json({ error_code: 442 }, { status: 400 })
      : {
          trip: straightTrip(stopsOf(body), {
            speed: body.costing === "auto" ? 100 : 4,
            ...(body.elevation_interval && { heights: (i) => 500 + Math.min(600, i * 5) }),
          }),
        },
  ),
  [PLAN]: timetable,
};

const param = (name: string) => new URLSearchParams(location.search).get(name);
const total = ({ $ }: App) => $(".outing-card .outing-total")?.textContent;
const card = ({ $ }: App) => $(".outing-card")?.textContent;

test("an outing by public transport plans the way there and back", async () => {
  const app = await openApp(`${OUTING}&outing=transit`, { routes });
  // 8:10 the train there, 9:10 the hike, back ten minutes after it, an hour's ride
  await waitFor(() => expect(total(app)).toBe("4 h 46 min door to door"));
  expect(card(app)).toContain("from Hannover");
  expect(card(app)).toContain("Hiking time · 2 h 36 min");
  expect(card(app)).toContain("4 km/h on level ground");
  const navigation = app.$(".route-summary-main strong")?.textContent;
  expect(navigation).toBe("1 h 14 min");
  expect(card(app)).toContain(`Navigation estimates ${navigation} for the same route`);
  expect(app.$$(".outing-card .leg-chips")).toHaveLength(2);
  expect(card(app)).toMatch(/Last connection home leaves at (22:49|10:49.PM)/);
  // the walk starts when the Approach arrives on Saturday: no "arrive" counted from now
  expect(app.$(".route-summary")?.textContent).not.toContain("arrive");
  expect(param("outing")).toBe("transit");
});

test("an outing starts from the trip tools and goes by car", async () => {
  const app = await openApp(OUTING, { routes });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  // a walk has no clock
  expect(app.$(".route-toolbar select")).toBeNull();
  await click(button("Trip tools"));
  await click(button("By car"));
  await waitFor(() => expect(total(app)).toMatch(/door to door/));
  expect(app.$$(".outing-card .outing-part").length).toBeGreaterThan(1);
  expect(param("outing")).toBe("car");
  // the time of an Outing is its Approach's: the clock appears for a walk
  expect(app.$<HTMLSelectElement>(".route-toolbar select")?.value).toBe("depart");
  await click(button("End the outing"));
  expect(app.$(".outing-card")).toBeNull();
  expect(param("outing")).toBeNull();
});

// From Porto to a walk across the border from Tui (Spain) to Valença (Portugal).
const PORTO: LngLat = [-8.611, 41.149];
const BORDER = "/?dir=-8.6445,42.0477;-8.6438,42.0279&names=Tui|Valença&mode=pedestrian";

test("an outing leaves on the clock at home and arrives on the clock at the walk’s start", async () => {
  const app = await openApp(BORDER, { routes, position: null, timeZone: "Europe/Berlin" });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  const watches = app.device.watching();
  await click(button("Trip tools"));
  await click(button("By car"));
  expect(app.device.watching()).toBe(watches + 1);
  await app.device.move(PORTO);
  await waitFor(() => expect(total(app)).toBeDefined());
  const when = screen.getByLabelText("When");
  await change(when, "Depart at");
  const field = screen.getByLabelText("Date and time");
  await fill(field, "2026-12-31T08:15");
  const depart = param("at");
  await change(when, "Arrive by");
  await fill(field, "2026-12-31T10:45");
  expect([depart, param("at")]).toEqual(["2026-12-31T08:15:00.000Z", "2026-12-31T09:45:00.000Z"]);
});

test("the departure field shows a shared time at saved Home", async () => {
  const app = await openApp(`${BORDER}&outing=car&at=2026-12-31T08:15:00Z`, {
    routes,
    stored: { saved: [{ id: "home", name: "Porto", lngLat: PORTO, label: "home" }] },
    timeZone: "Europe/Berlin",
  });
  await waitFor(() => expect(card(app)).toContain("from Porto"));
  expect(screen.getByLabelText<HTMLInputElement>("Date and time").value).toBe("2026-12-31T08:15");
});

test("an outing by park and ride asks for a drive on the way there only", async () => {
  const app = await openApp(`${OUTING}&outing=transit`, { routes });
  await waitFor(() => expect(total(app)).toBeDefined());
  const before = app.asked(PLAN).length;
  await click(button("Park and ride"));
  expect(param("outing")).toBe("parkride");
  await waitFor(() => expect(card(app)).toContain("Park at P+R Goslar"));
  expect(total(app)).toMatch(/door to door/);
  // the way there asks for a drive, the way back (and the last connection) doesn't
  const asked = app.asked(PLAN).slice(before);
  expect(asked.map((u) => drives(u.searchParams))).toEqual([true, false, false]);
});

test("a summit's card designs a Tour to it and makes it a hike with an Outing", async () => {
  const app = await openApp(
    `/?place=${BROCKEN}&name=Brocken&osm=n26862634&cat=natural=peak&at=2026-06-13T08:00:00`,
    {
      position: HANNOVER,
      now: "2026-06-13T06:00:00Z",
      routes: {
        ...routes,
        "/api/transit/v1/tour-starts": {
          stops: [
            { id: "s", name: "Schierke", lat: 51.7656, lon: 10.663, timeS: 7200 },
            { id: "t", name: "Torfhaus", lat: 51.804, lon: 10.5385, timeS: 9000 },
          ],
          carParks: [],
        },
      },
    },
  );
  await click(await screen.findByRole("button", { name: "Hike up here" }));
  await screen.findByRole("button", { name: /^From Schierke and back.*door to door/ });
  const across = screen.getByRole("button", { name: /^From Schierke, down to Torfhaus/ });
  await click(across);
  expect([param("outing"), param("mode"), param("walk")]).toEqual([
    "transit",
    "pedestrian",
    "hike",
  ]);
  // start → summit → end
  expect(param("names")).toBe("Schierke|Brocken|Torfhaus");
  await waitFor(() => expect(total(app)).toMatch(/door to door/));
});

const stage: Stage = {
  route: { id: "r1", name: "Rheinsteig Etappe 01", ref: "R", network: "rwn" },
  from: { stopId: "a", name: "Bonn Hbf", lat: 50.732, lon: 7.0971, travelS: 46 },
  to: { stopId: "b", name: "Königswinter", lat: 50.7008, lon: 7.1839, travelS: 2467 },
  ...{ lengthM: 11886, ascentM: 261, descentM: 194, hikeS: 12962 },
  // The line reaches the far end of the Stage. A long jump to the last stop would split it.
  shape: "mgttHoajj@|F}MXcHmB{GHaHeM`D{BlAm@`Cpc@ypAr{@{zA~z@{_Bvt@_cBjRk}A",
};
const openHikes = async (stages: Stage[]) => {
  const app = await openApp("/", {
    position: HANNOVER,
    routes: {
      ...routes,
      "/api/transit/v1/hikes": { stages },
      "/api/route/trace_route": followTrace({ speed: 4, heights: () => 100 }),
    },
  });
  await click(button("Hikes"));
  const panel = screen.getByRole("region", { name: "Hikes by train and bus" });
  await waitFor(() => expect(panel.querySelector(".design-tour-option")).not.toBeNull());
  return { ...app, panel, options: [...panel.querySelectorAll(".design-tour-option")] };
};

test("a Stage of a waymarked route becomes a hike with an Outing", async () => {
  const app = await openHikes([stage]);
  const { panel, options, asked } = app;
  expect(options[0]?.textContent).toContain("Bonn Hbf → Königswinter");
  expect(panel.textContent).toContain("exclude the walks to and from the stops");
  // the trip there of 1–2 h by default, a Stage of 3–6 h
  const query = () => {
    const q = asked("/api/transit/v1/hikes").at(-1)?.searchParams;
    return ["mintravel", "travel", "min", "max"].map((key) => q?.get(key));
  };
  expect(query()).toEqual(["3600", "7200", "10800", "21600"]);
  await click(within(panel).getByRole("button", { name: "up to 1 h" }));
  expect(query()).toEqual([null, "3600", "10800", "21600"]);
  await click(await within(panel).findByRole("button", { name: /Bonn Hbf/ }));
  expect([param("outing"), param("mode"), param("walk")]).toEqual([
    "transit",
    "pedestrian",
    "hike",
  ]);
  expect(param("names")).toBe("Bonn Hbf|Königswinter");
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  // along the route (the Stage's line as a track), with heights for its DIN time
  const [traced] = await askedRouter(app, "trace_route");
  expect(traced.shape[0]).toEqual({ lon: 7.0971, lat: 50.732 });
  expect(traced.shape.length).toBeGreaterThan(5);
  expect(traced.elevation_interval).toBeGreaterThan(0);
  screen.getByText(stage.route.name);
  screen.getByText(/may differ from the marked trail/);
  await click(button("Trip tools"));
  await click(button("Stop"));
  expect(screen.queryByText(stage.route.name)).toBeNull();
});

test("sharing a hike explains how the GPX file keeps the path between the stops", async () => {
  const { panel } = await openHikes([stage]);
  await click(within(panel).getByRole("button", { name: /Bonn Hbf/ }));
  await screen.findByRole("button", { name: "Share" });
  const hint = /link and QR code.*recalculated.*GPX file/i;
  for (const name of ["Share", "Send to phone"])
    screen.getByRole("button", { name, description: hint });
  expect(button("Embed").hasAttribute("aria-describedby")).toBe(false);
  const files = catchDownloads();
  await click(button("GPX file"));
  const gpx = await files[0]?.blob.text();
  expect(gpx?.match(/<trkpt /g)?.length).toBeGreaterThan(2);
  await click(button("Share"));
  const link = await navigator.clipboard.readText();
  await click(button("Send to phone"));
  const dialog = screen.getByRole("dialog", { name: "Send to phone" });
  await within(dialog).findByRole("img", { name: "QR code with the link" });
  expect(dialog.dataset.url).toBe(link);
  expect(dialog.textContent).toMatch(hint);

  // On another device there is no track in session storage.
  const recipient = await openApp(link, { routes });
  await waitFor(() => expect(recipient.$(".route-summary")).not.toBeNull());
  expect(recipient.asked("/api/route/trace_route")).toEqual([]);
  const walk = (await askedRouter(recipient)).find((r) => r.costing === "pedestrian");
  expect(stopsOf(walk)).toEqual([
    [7.0971, 50.732],
    [7.1839, 50.7008],
  ]);
  expect(button("Share").hasAttribute("aria-describedby")).toBe(false);
});

test("a Stage without heights shows no climb, not 0 m", async () => {
  // the transit service had no heights for the second one (no elevation data there): no
  // ascentM/descentM, its time the one on the flat
  const { ascentM: _up, descentM: _down, ...flat } = stage;
  const { options } = await openHikes([
    stage,
    { ...flat, route: { id: "r2", name: "Rheinhöhenweg" }, hikeS: 10697 },
  ]);
  expect(options[0]?.textContent).toContain("↑ 261 m ↓ 194 m");
  expect(options[1]?.textContent).toContain("At least 2 h 58 min · 12 km · climb unknown");
  expect(options[1]?.textContent).not.toContain("↑");
});
