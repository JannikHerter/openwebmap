// @vitest-environment page
import type {
  ForecastResponse,
  TrafficSummaryResponse,
  WarningsResponse,
} from "@openwebmap/shared";
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  type App,
  act,
  click,
  focused,
  later,
  openApp,
  press,
  type Routes,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";

/** The start screen's area card: the name, weather, warnings and traffic of the view. */

const NOW = Date.parse("2026-12-20T09:20:00Z");
const inHours = (h: number) => new Date(NOW + h * 3600_000).toISOString();

const SUMMARY = "/api/traffic/v1/summary";
const FORECAST = "/api/places/v1/forecast";
const WARNINGS = "/api/places/v1/warnings";
const REVERSE = "/api/search/reverse";

const RIEDLINGEN: LngLat = [9.4737, 48.1547];
const EHINGEN: LngLat = [9.7255, 48.2836];
const HAMBURG: LngLat = [9.9937, 53.5503];
const SCHWERIN: LngLat = [11.4012, 53.6355];
const at = ([lon, lat]: LngLat, zoom = 12) => `/#map=${zoom}/${lat}/${lon}`;

const summary = (over: Partial<TrafficSummaryResponse> = {}): TrafficSummaryResponse => ({
  flow: { segments: 0, moderate: 0, slow: 0, jam: 0, closed: 0 },
  flowAtCenter: {},
  jams: 1,
  accidents: 0,
  closures: 2,
  roadworks: 4,
  top: [
    {
      id: "autobahn:j1",
      source: "autobahn",
      kind: "jam",
      title: "B 311 Riedlingen – Ehingen",
      road: "B 311",
      direction: "Ehingen",
      blocking: false,
      delayMinutes: 12,
      description: [],
      point: [9.49, 48.16],
    },
    {
      id: "bw-roadworks:c1",
      source: "bw-roadworks",
      kind: "roadworks",
      title: "L 277 closed",
      blocking: true,
      description: [],
      point: [9.45, 48.14],
    },
  ],
  ...over,
});

const forecast = (tempC: number): ForecastResponse => ({
  source: "dwd",
  station: { name: "TEST", distanceKm: 5 },
  issued: inHours(0),
  hours: [{ time: inHours(1), tempC, sky: "partly" }],
  days: [],
});

const warnings: WarningsResponse = {
  warnings: [
    {
      id: "w1",
      source: "dwd",
      severity: "severe",
      group: "SLIPPERINESS",
      headline: "Amtliche Unwetterwarnung vor Glätte",
      lang: "de",
      onset: inHours(3),
      expires: inHours(9),
    },
  ],
};

const address = (properties: object) => ({ type: "FeatureCollection", features: [{ properties }] });
const lon = (url: URL) => Number(url.searchParams.get("lon"));

/** Every question of the card, answered for the towns above. */
const routes: Routes = {
  [SUMMARY]: summary(),
  [FORECAST]: (_, url) => forecast(lon(url) > 10.7 ? 7 : -3.2),
  [WARNINGS]: warnings,
  [REVERSE]: (_, url) =>
    address(
      lon(url) > 10.7
        ? { city: "Schwerin", countrycode: "DE" }
        : Number(url.searchParams.get("lat")) > 50
          ? { city: "Hamburg", countrycode: "DE" }
          : {
              city: lon(url) > 9.6 ? "Ehingen (Donau)" : "Riedlingen",
              state: "Baden-Württemberg",
              countrycode: "DE",
            },
    ),
};

const open = (url: string, over: Routes = {}) =>
  openApp(url, { now: NOW, routes: { ...routes, ...over } });
const text = ({ $ }: App, selector: string) => $(selector)?.textContent;
const shows = (app: App, selector: string, what: string | RegExp) =>
  waitFor(() => expect(text(app, selector)).toMatch(what));

/** Moves the map and lets it settle: past the card's delay. */
async function moveTo(app: App, center: LngLat, zoom = 12) {
  await act(async () => void app.map.jumpTo({ center, zoom }));
  await tick(800);
}

/** Waits until the app has asked a path that often. */
const askedTimes = (app: App, path: string, times: number) =>
  waitFor(() => expect(app.asked(path)).toHaveLength(times));

/** Answers to a path that wait from `hold()` until `release()`. */
function slowly(answer: (url: URL) => object) {
  let held: ReturnType<typeof later<void>> | undefined;
  return {
    answer: async (_: Request, url: URL) => {
      await held?.promise;
      return answer(url);
    },
    hold: () => {
      held = later<void>();
    },
    release: () => held?.resolve(),
  };
}

test("warns about incomplete coverage at the centre, but makes no claim for a whole state", async () => {
  const app = await open(at(RIEDLINGEN, 13), { [WARNINGS]: { warnings: [], coverage: ["areas"] } });
  await shows(app, ".area-weather", "Some weather warnings may be missing.");
  expect(app.$(".area-credit")).toBeNull();
  const weather = screen.getByRole("button", { name: /-3°.*Some weather warnings may be missing/ });
  expect(weather.querySelectorAll("svg")).toHaveLength(2); // sky and coverage info
  await click(weather);
  await shows(app, ".area-card .area-credit:last-of-type", "Some weather warnings may be missing.");
  await moveTo(app, RIEDLINGEN, 9);
  await shows(app, ".area-name", "Baden-Württemberg");
  expect(text(app, ".area-card")).not.toContain("weather warnings");
});

test("warning coverage can still be opened without a forecast", async () => {
  const app = await open(at(RIEDLINGEN), {
    [FORECAST]: () => new Response("", { status: 503 }),
    [WARNINGS]: () => new Response("", { status: 503 }),
  });
  await shows(app, ".area-weather", "Weather warning data unavailable.");
  await click(screen.getByRole("button", { name: "Weather warning data unavailable." }));
  await shows(app, ".area-credit", "Weather warning data unavailable.");
});

test("names the town in view with its weather, warnings and traffic", async () => {
  const app = await open(at(RIEDLINGEN, 13));
  await shows(app, ".area-name", /^Riedlingen$/);
  await shows(app, ".area-weather", "-3°");
  await shows(app, ".area-warning summary", "Severe weather warning: icy roads");
  // one that starts later says so, and until when
  expect(text(app, ".area-warning summary")).toContain("from ");
  expect(text(app, ".area-warning > p")).toContain("until ");
  await shows(app, ".area-traffic", /1 jam · 2 closures/);
  // honest about Germany: reports only, no measured speeds
  expect(text(app, ".area-traffic")).toContain("No live speeds");

  // the row opens the traffic view with the reports; from the keyboard, focus continues there
  app.$(".area-traffic")?.focus();
  await press("Enter");
  await focused(() => screen.getByRole("heading", { name: "Traffic" }));
  const reports = () => app.$(".area-reports") as HTMLElement;
  await waitFor(() => expect(within(reports()).getAllByRole("button")).toHaveLength(2));
  expect(reports().textContent).toContain("Delay 12 min");
  expect(reports().textContent).toContain("4 roadworks");
  // 3 counted, 2 listed: the list says it is cut
  expect(reports().textContent).toContain("Showing 2 of 3 reports");
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Show live traffic" }).checked,
  ).toBe(true);
  await click(within(reports()).getAllByRole("button")[0]);
  expect(app.map.moves.at(-1)).toMatchObject({
    kind: "flyTo",
    options: { center: [9.49, 48.16], zoom: 14 },
  });
  // the others stay a tap away
  await tick(800);
  expect(within(reports()).getAllByRole("button")).toHaveLength(2);
});

test("tapping overlapping traffic icons opens the report picked from the list", async () => {
  const top: TrafficSummaryResponse["top"] = [79, 83].map((number, i) => ({
    id: `gipod:${number}`,
    source: "gipod",
    kind: "closure",
    title: `Essex Scottishlaan ${number}`,
    blocking: true,
    description: [],
    point: [2.76465 + i * 0.00032, 51.161],
  }));
  const features = top.map(({ point, ...report }) => ({
    layer: { id: "owm-events-icon" },
    geometry: { type: "Point", coordinates: point },
    properties: { ...report, active: true, updatedAt: inHours(0) },
  }));
  const app = await open(at([2.124, 50.9146], 9), {
    [SUMMARY]: summary({ jams: 0, top }),
    ...Object.fromEntries(
      features.map((f) => [`/api/traffic/v1/events/${encodeURIComponent(f.properties.id)}`, f]),
    ),
  });
  await shows(app, ".area-traffic", "2 closures");
  await click(app.$(".area-traffic"));
  await shows(app, ".area-reports", "Essex Scottishlaan 79");
  const row = screen.getByRole("button", { name: "Essex Scottishlaan 79" });
  await click(row);
  await tick(800);
  await focused(() => row);
  // Both icons are under the pointer, with number 83 on top.
  app.map.features = features.toReversed();
  // A numbered shortcut explicitly chooses the announced report, even after a list pick.
  const canvas = app.map.getCanvas();
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, app.map.width, app.map.height);
  await act(async () => canvas.focus());
  await tick(400);
  expect(screen.getByTestId("map-announcement").textContent).toContain("1: Essex Scottishlaan 83");
  await press("1");
  await shows(app, ".traffic-popup strong", "Essex Scottishlaan 83");
  await press("Escape");

  // Closing the list to see more of the map still leaves the marker selected.
  await click(row);
  await click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(app.$(".area-reports")).toBeNull());
  const tap = () => act(async () => app.map.pointer("click", [2.76465, 51.161]));
  await tap();
  await shows(app, ".traffic-popup strong", "Essex Scottishlaan 79");
  // Once the user pans, the usual topmost icon wins again.
  await moveTo(app, [2.765, 51.161], 14);
  await tap();
  await shows(app, ".traffic-popup strong", "Essex Scottishlaan 83");
});

test("says how busy it is only from the speeds of the place's own country", async () => {
  const measured = { segments: 900, moderate: 40, slow: 10, jam: 2, closed: 0 };
  const quiet = { jams: 0, closures: 0, top: [], flow: measured };
  for (const [flowAtCenter, headline, detail] of [
    // Hamburg's own feed measures its roads
    [{ de: measured }, "Traffic flowing", "live speed measurements"],
    // Dutch roads in view, some of them right at the centre: not Aachen's
    [{ nl: measured }, "No jams, accidents or closures", "No live speeds"],
  ] as const) {
    const app = await open(at(HAMBURG), { [SUMMARY]: summary({ ...quiet, flowAtCenter }) });
    await shows(app, ".area-traffic", headline);
    expect(text(app, ".area-traffic")).toContain(detail);
  }
});

test("the area card and report list distinguish unavailable reports from a quiet view", async () => {
  const quiet = summary({ jams: 0, closures: 0, roadworks: 0, top: [] });
  let available = false;
  const app = await open(at([-21.94, 64.14]), {
    [REVERSE]: address({ city: "Reykjavík", countrycode: "IS" }),
    [SUMMARY]: () => (available ? quiet : { ...quiet, reportsUnavailableFor: "is" }),
  });
  await shows(app, ".area-traffic .result-name", "Traffic reports unavailable");
  await click(app.$(".area-traffic"));
  await shows(app, ".area-reports", "Traffic reports unavailable for Iceland.");
  available = true;
  await tick(120_000);
  await shows(app, ".area-reports", "No jams, accidents or closures reported in view.");
});

test("asks once per area: panning within a town reuses the name", async () => {
  const slow = slowly(() => warnings);
  const app = await open(at(RIEDLINGEN), { [WARNINGS]: slow.answer });
  await shows(app, ".area-name", "Riedlingen");
  await shows(app, ".area-warning", "icy roads");
  // (React's StrictMode mounts twice: the first request is given up)
  const first = app.asked(REVERSE).length;
  const counted = app.asked(WARNINGS).length;
  slow.hold();
  await moveTo(app, [9.476, 48.155]);
  await askedTimes(app, WARNINGS, counted + 1);
  expect(text(app, ".area-warning")).toContain("icy roads");
  await slow.release();
  await moveTo(app, [9.471, 48.152]);
  // both views settled: warnings are asked for each
  await askedTimes(app, WARNINGS, counted + 2);
  expect(app.asked(REVERSE)).toHaveLength(first);
  // the next town is a new cell: one more question, and the card follows
  await moveTo(app, EHINGEN);
  await shows(app, ".area-name", "Ehingen (Donau)");
  await askedTimes(app, REVERSE, first + 1);
});

test("a failed name lookup hides the card instead of showing the last town", async () => {
  let down = false;
  const app = await open(at(RIEDLINGEN), {
    [REVERSE]: () => (down ? new Response("", { status: 503 }) : address({ city: "Riedlingen" })),
  });
  await shows(app, ".area-name", "Riedlingen");
  down = true;
  // close by, where the last name stands in until the lookup has failed
  await moveTo(app, [9.55, 48.2]);
  await waitFor(() => expect(app.$(".area-card")).toBeNull());
});

test("while a new place's weather loads, the last place's is not shown under its name", async () => {
  const slow = slowly((url) => forecast(lon(url) > 10.7 ? 7 : -3.2));
  const app = await open(at(HAMBURG), { [FORECAST]: slow.answer });
  await shows(app, ".area-weather", "-3°");
  await moveTo(app, SCHWERIN);
  await shows(app, ".area-weather", "7°");
  await moveTo(app, HAMBURG);
  await shows(app, ".area-weather", "-3°");

  // a pan within the town keeps its weather while the next forecast loads: no gap in the card
  slow.hold();
  let asked = app.asked(FORECAST).length;
  await moveTo(app, [HAMBURG[0] + 0.015, HAMBURG[1]]);
  await askedTimes(app, FORECAST, ++asked);
  expect(text(app, ".area-weather")).toContain("-3°");

  // another town: its name at once (known), but not Hamburg's weather under it
  await moveTo(app, SCHWERIN);
  await askedTimes(app, FORECAST, ++asked);
  expect(text(app, ".area-name")).toBe("Schwerin");
  expect(app.$(".area-weather")).toBeNull();
  await slow.release();
  await shows(app, ".area-weather", "7°");
});

test("while a far place's name loads, the last place's doesn't stand over its weather", async () => {
  const slow = slowly((url) => address({ city: lon(url) > 10.7 ? "Schwerin" : "Hamburg" }));
  const app = await open(at(HAMBURG), { [REVERSE]: slow.answer });
  await shows(app, ".area-name", "Hamburg");
  await shows(app, ".area-weather", "-3°");

  // a pan within the town, to a part not named yet: the card stays while that name loads
  slow.hold();
  const asked = app.asked(REVERSE).length;
  await moveTo(app, [HAMBURG[0] + 0.02, HAMBURG[1]]);
  await askedTimes(app, REVERSE, asked + 1);
  expect(text(app, ".area-name")).toBe("Hamburg");
  await shows(app, ".area-weather", "-3°");
  await slow.release();

  // a town not named yet: its weather answers first, and doesn't stand under "Hamburg"
  slow.hold();
  const weather = app.asked(FORECAST).length;
  await moveTo(app, SCHWERIN);
  await askedTimes(app, REVERSE, asked + 2);
  await askedTimes(app, FORECAST, weather + 1);
  expect(app.$(".area-card")).toBeNull();
  await slow.release();
  await shows(app, ".area-name", "Schwerin");
  expect(text(app, ".area-weather")).toContain("7°");
});

test("credits every MeteoAlarm warning with its service and time of issue", async () => {
  const swiss = (id: string, headline: string) => ({
    id,
    source: "meteoalarm" as const,
    severity: "moderate" as const,
    group: "AVALANCHE",
    headline,
    lang: "en",
    issuer: "MeteoSwiss",
    issued: inHours(-1),
    expires: inHours(9),
  });
  const app = await open(at(RIEDLINGEN, 13), {
    [WARNINGS]: { warnings: [swiss("a", "First"), swiss("b", "Second")] },
  });
  await shows(app, ".area-warning summary", /avalanches · MeteoSwiss, issued /);
  // the original texts of both, the source and disclaimer once
  expect(text(app, ".area-warning")).toMatch(/First.*avalanches.*MeteoSwiss, issued .*Second/);
  expect(text(app, ".area-warning")?.match(/Time delays between/g)).toHaveLength(1);
});

test("says under each warning where its outline is from and that areas are missing", async () => {
  const polish = (id: string, headline: string) => ({
    ...{ id, headline, source: "meteoalarm" as const, severity: "moderate" as const, group: "FOG" },
    ...{ lang: "en", issuer: "IMGW-PIB", issued: inHours(-1), expires: inHours(9) },
  });
  const app = await open(at(RIEDLINGEN, 13), {
    [WARNINGS]: {
      warnings: [
        { ...polish("a", "First"), osmArea: "powiat <b>poznański</b>" },
        { ...polish("b", "Second"), osmArea: "", areasMissing: true },
        polish("c", "Third"),
      ],
    },
  });
  await shows(app, ".area-warning summary", /fog/);
  const outline = "Outline from OpenStreetMap.";
  const [first, second, third] = (text(app, ".area-warning") ?? "").split(/Second|Third/);
  expect(first).toContain(`FirstArea in the warning: powiat <b>poznański</b>. ${outline}`);
  expect(first).not.toContain("also holds");
  expect(second).toContain(`${outline} The warning also holds for areas that are not on the map.`);
  expect(second).not.toContain("Area in the warning");
  expect(third).not.toMatch(/OpenStreetMap|also holds/);
});

test("a state's name without a district's warning, no card for a whole country", async () => {
  const app = await open(at(RIEDLINGEN, 13));
  await waitFor(() => expect(app.$(".area-warning")).not.toBeNull());
  // zoom 9 names the state: the warning at the centre is for a district, not for all of it
  await moveTo(app, RIEDLINGEN, 9);
  await shows(app, ".area-name", "Baden-Württemberg");
  expect(app.$(".area-warning")).toBeNull();
  await moveTo(app, [8.6, 51.3], 6);
  await waitFor(() => expect(app.$(".area-card")).toBeNull());
});

test("while a new place's traffic loads, the last place's is not shown under its name", async () => {
  // Hamburg: 1 jam, 2 closures, two reports listed; Schwerin: 1 accident, one report
  const schwerin = summary({ jams: 0, accidents: 1, closures: 0, top: summary().top.slice(0, 1) });
  const slow = slowly((url) =>
    Number(url.searchParams.get("center")?.split(",")[0]) > 10.7 ? schwerin : summary(),
  );
  const app = await open(at(HAMBURG), { [SUMMARY]: slow.answer });
  await shows(app, ".area-traffic", "1 jam · 2 closures");
  await moveTo(app, SCHWERIN);
  await shows(app, ".area-traffic", "1 accident");
  await moveTo(app, HAMBURG);
  await shows(app, ".area-traffic", "1 jam · 2 closures");

  // a pan within the town keeps its row while the new counts load: the card doesn't jump
  slow.hold();
  let asked = app.asked(SUMMARY).length;
  await moveTo(app, [HAMBURG[0] + 0.03, HAMBURG[1]]);
  await askedTimes(app, SUMMARY, ++asked);
  expect(text(app, ".area-traffic")).toContain("1 jam · 2 closures");

  // another town: its name at once (known), but not Hamburg's traffic under it
  await moveTo(app, SCHWERIN);
  await askedTimes(app, SUMMARY, ++asked);
  expect(text(app, ".area-name")).toBe("Schwerin");
  expect(app.$(".area-traffic")).toBeNull();
  await slow.release();
  await shows(app, ".area-traffic", "1 accident");

  // the traffic view's list likewise: not Schwerin's report over Hamburg
  await click(app.$(".area-traffic"));
  const reports = () => app.$$(".area-reports button").length;
  await waitFor(() => expect(reports()).toBe(1));
  slow.hold();
  asked = app.asked(SUMMARY).length;
  await moveTo(app, HAMBURG);
  await askedTimes(app, SUMMARY, asked + 1);
  expect(reports()).toBe(0);
  await slow.release();
  await waitFor(() => expect(reports()).toBe(2));
});
