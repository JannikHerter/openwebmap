// @vitest-environment page
import type { ForecastResponse } from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import {
  act,
  box,
  button,
  click,
  fill,
  later,
  openApp,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { bodyOf, driveRoutes, START } from "../test/drive.ts";

const CATHEDRAL = "/?place=6.958,50.941&name=K%C3%B6lner%20Dom&osm=w4532022";
const FORECAST = "/api/places/v1/forecast";

test("home with a note: one tap from the home screen to directions", async () => {
  await openApp(CATHEDRAL);
  const note = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" });
  await click(button("Home"));
  await fill(note(), "Meet at the south tower");
  await act(async () => note().blur());
  await openApp(CATHEDRAL, { keepStorage: true });
  expect(note().value).toBe("Meet at the south tower");

  const { $, requests } = await openApp("/", {
    keepStorage: true,
    position: START,
    routes: driveRoutes,
  });
  const home = $(".shortcuts .list-item");
  expect(home?.textContent).toContain("Home");
  await click(home);
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  expect(box("Start").value).toBe("Your location");
  expect(box("Destination").value).toBe("Kölner Dom");
  const [trip] = requests.filter((r) => r.url.endsWith("/api/route/route"));
  expect((await bodyOf(trip as Request)).locations).toMatchObject([
    { lon: START[0], lat: START[1] },
    { lon: 6.958, lat: 50.941 },
  ]);
});

test("a place card shows the weather forecast of the station near it", async () => {
  const { $, $$, asked } = await openApp(CATHEDRAL, {
    now: "2026-03-10T11:30:00Z",
    routes: {
      [FORECAST]: {
        source: "dwd",
        station: { name: "KOELN/BONN", distanceKm: 12 },
        issued: "2026-03-10T09:00:00Z",
        hours: Array.from({ length: 24 }, (_, i) => ({
          time: new Date(Date.UTC(2026, 2, 10, 12 + i)).toISOString(),
          tempC: 8 + i,
          // one wet hour, from 15:00 to 16:00 in Cologne
          sky: i === 3 ? ("rain" as const) : ("cloudy" as const),
          precipMm: i === 3 ? 0.4 : 0,
          windKph: 10 + i,
        })),
        days: [
          { date: "2026-03-10", minC: 3, maxC: 11, precipMm: 4.2, sky: "rain" },
          { date: "2026-03-11", minC: 2, maxC: 14, precipMm: 0, sky: "clear" },
        ],
      } satisfies ForecastResponse,
    },
  });
  await waitFor(() => expect($(".forecast summary")?.textContent).toContain("Weather"));
  expect(asked(FORECAST)[0]?.search).toBe("?lat=50.9410&lon=6.9580&sources=dwd,metno");
  expect($(".forecast summary")?.textContent).toMatch(/8°.*overcast/);
  // every hour, by when it begins: the rain of 15 to 16 h stands at three, for screen readers in words
  const hours = $$(".forecast-hours li").map((li) => li.textContent?.replace(/\s/g, " "));
  expect(hours).toHaveLength(24);
  expect(hours.slice(0, 5)).toEqual([
    "12:00 PMovercast8°Wind 10 km/h",
    "1:00 PMovercast8°Wind 10 km/h",
    "2:00 PMovercast9°Wind 11 km/h",
    "3:00 PMrain10°Precipitation 0.4 mmWind 12 km/h",
    "4:00 PMovercast11°Wind 13 km/h",
  ]);
  expect($$(".forecast-days li").map((li) => li.textContent)).toEqual([
    "Tuerain11° 3°4 mm",
    "Wedclear14° 2°",
  ]);
  expect($(".forecast")?.textContent).toMatch(/Deutscher Wetterdienst/);
});

test("the hours are on the clock of the place, and say so; the wind follows the distance unit", async () => {
  vi.stubEnv("TZ", "Europe/Berlin");
  const { $, $$ } = await openApp("/?place=-9.139,38.722&name=Lisbon", {
    now: "2026-03-10T12:30:00Z",
    stored: { distanceUnits: "miles" },
    routes: {
      [FORECAST]: {
        source: "metno",
        issued: "2026-03-10T09:00:00Z",
        hours: [
          { time: "2026-03-10T13:00:00Z", tempC: 15, sky: "clear", precipMm: 0, windKph: 16 },
          { time: "2026-03-10T14:00:00Z", tempC: 16, sky: "clear", precipMm: 0.04, windKph: 16 },
        ],
        days: [],
      } satisfies ForecastResponse,
    },
  });
  // the borders of the time zones may load first
  await waitFor(() => expect($(".forecast-hours li")?.textContent).toContain("12:00"));
  expect($(".forecast")?.textContent).toContain("Next hours · local time");
  expect($(".forecast-hours li")?.textContent).toMatch(/10 mph$/);
  // a dry day has no line for the rain
  expect($$(".forecast-hours")[0]?.textContent).not.toMatch(/mm|Precipitation/);
});

test("far from every DWD station the forecast is credited to MET Norway", async () => {
  const { $ } = await openApp(CATHEDRAL, {
    now: "2026-12-23T12:30:00Z",
    routes: {
      [FORECAST]: {
        source: "metno",
        issued: "2026-12-23T11:19:01Z",
        hours: [{ time: "2026-12-23T13:00:00Z", tempC: 6.8, sky: "cloudy" }],
        days: [],
      } satisfies ForecastResponse,
    },
  });
  await waitFor(() => expect($(".forecast summary")?.textContent).toContain("7°"));
  expect($(".forecast > p:last-child")?.textContent).toMatch(/MET Norway \(CC BY 4\.0\)/);
  expect($(".forecast")?.textContent).not.toMatch(/Wetterdienst/);
  expect($(".forecast > p:last-child a")?.getAttribute("href")).toMatch(/licenses\/by\/4\.0/);
});

// The server timestamps the end of each hour. The first ends at midnight in Cologne.
const evening: ForecastResponse = {
  source: "metno",
  issued: "2026-03-10T22:00:00Z",
  hours: Array.from({ length: 24 }, (_, i) => ({
    time: new Date(Date.UTC(2026, 2, 10, 23 + i)).toISOString(),
    tempC: Math.max(4, 8 - i),
    sky: i === 1 ? "rain" : "clear",
    windKph: 10 + i,
  })),
  days: [
    { date: "2026-03-10", minC: 8, maxC: 8, precipMm: 0, sky: "clear" },
    { date: "2026-03-11", minC: 4, maxC: 7, precipMm: 2, sky: "rain" },
  ],
};

test("the open forecast rolls over at the place's midnight while the reply is still cached", async () => {
  const { $, $$, asked } = await openApp(CATHEDRAL, {
    now: "2026-03-10T22:55:00Z",
    timeZone: "UTC",
    routes: { [FORECAST]: evening },
  });
  await waitFor(() => expect($(".forecast summary")?.textContent).toContain("8°"));
  await click($(".forecast summary"));
  const initial = asked(FORECAST).length;
  expect($(".forecast-hours li")?.textContent).toMatch(/^11:00 PMclear8°/);
  expect($(".forecast-day")?.textContent).toBe("Tue");
  await tick(5 * 60_000);
  expect($(".forecast summary")?.textContent).toMatch(/7°.*rain/);
  expect($(".forecast-hours li")?.textContent).toMatch(/^12:00 AMrain7°Wind 11/);
  expect($$(".forecast-hours li")).toHaveLength(23);
  expect($$(".forecast-day").map((d) => d.textContent)).toEqual(["Wed"]);
  expect(asked(FORECAST)).toHaveLength(initial);
  // Even the next reply can start with an elapsed slot.
  await tick(10 * 60_000);
  expect(asked(FORECAST)).toHaveLength(initial + 1);
  expect($(".forecast summary")?.textContent).toMatch(/7°.*rain/);
});

test("a hidden place asks again on return and drops elapsed hours even when the update fails", async () => {
  const update = later();
  let answer: object = evening;
  const { $, $$, asked } = await openApp(CATHEDRAL, {
    now: "2026-03-10T22:50:00Z",
    routes: { [FORECAST]: () => answer },
  });
  await waitFor(() => expect($(".forecast summary")?.textContent).toContain("8°"));
  const initial = asked(FORECAST).length;
  const visible = (show: boolean) =>
    act(async () => {
      Object.defineProperty(document, "hidden", { configurable: true, value: !show });
      document.dispatchEvent(new Event("visibilitychange"));
    });
  try {
    await visible(false);
    await tick(16 * 60_000);
    vi.setSystemTime(new Date("2026-03-11T01:15:00Z"));
    expect(asked(FORECAST)).toHaveLength(initial);
    answer = update.promise;
    await visible(true);
    expect($(".forecast summary")?.textContent).toContain("5°");
    expect($$(".forecast-hours li")).toHaveLength(21);
    await visible(false);
    await visible(true);
    expect(asked(FORECAST)).toHaveLength(initial + 1);
    await update.resolve(new Response("", { status: 503 }));
    expect($(".forecast summary")?.textContent).toContain("5°");
    answer = { ...evening, hours: [{ time: "2026-03-11T02:00:00Z", tempC: 3, sky: "snow" }] };
    await tick(15 * 60_000);
    expect($(".forecast summary")?.textContent).toMatch(/3°.*snow/);
    await visible(false);
    answer = new Response("", { status: 503 });
    vi.setSystemTime(new Date("2026-03-12T01:15:00Z"));
    await visible(true);
    expect($(".forecast")).toBeNull();
  } finally {
    Reflect.deleteProperty(document, "hidden");
  }
});

test("a gap leaves the next hours available without calling a later temperature current", async () => {
  const { $ } = await openApp(CATHEDRAL, {
    now: "2026-03-10T23:15:00Z",
    routes: { [FORECAST]: { ...evening, hours: evening.hours.slice(2) } },
  });
  await waitFor(() => expect($(".forecast summary")?.textContent).toBe("Weather"));
  expect($(".forecast-hours li")?.textContent).toMatch(/^1:00 AMclear6°/);
});
