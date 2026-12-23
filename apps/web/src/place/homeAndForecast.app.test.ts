// @vitest-environment page
import type { ForecastResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { act, box, button, click, fill, openApp, screen, waitFor } from "../test/app.tsx";
import { bodyOf, driveRoutes, START } from "../test/drive.ts";

const CATHEDRAL = "/?place=6.958,50.941&name=K%C3%B6lner%20Dom&osm=w4532022";

test("home with a note: one tap from the home screen to directions", async () => {
  await openApp(CATHEDRAL);
  const note = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" });
  await click(button("Home"));
  await fill(note(), "Meet at the south tower");
  await fill(box("List"), "Weekend");
  await act(async () => box("List").blur());
  await openApp(CATHEDRAL, { keepStorage: true });
  expect(note().value).toBe("Meet at the south tower");
  expect(box("List").value).toBe("Weekend");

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
    routes: {
      "/api/places/v1/forecast": {
        source: "dwd",
        station: { name: "KOELN/BONN", distanceKm: 12 },
        issued: "2026-03-10T09:00:00Z",
        hours: Array.from({ length: 24 }, (_, i) => ({
          time: new Date(Date.UTC(2026, 2, 10, 12 + i)).toISOString(),
          tempC: 8 + i,
          sky: "rain" as const,
        })),
        days: [
          { date: "2026-03-10", minC: 3, maxC: 11, precipMm: 4.2, sky: "rain" },
          { date: "2026-03-11", minC: 2, maxC: 14, precipMm: 0, sky: "clear" },
        ],
      } satisfies ForecastResponse,
    },
  });
  await waitFor(() => expect($(".forecast summary")?.textContent).toContain("Weather"));
  expect(asked("/api/places/v1/forecast")[0]?.search).toBe(
    "?lat=50.9410&lon=6.9580&sources=dwd,metno",
  );
  expect($(".forecast summary")?.textContent).toMatch(/8°.*rain/);
  // every third hour of the next day
  expect($$(".forecast-hours li")).toHaveLength(8);
  expect($$(".forecast-days li").map((li) => li.textContent)).toEqual([
    "Tuerain11° 3°4 mm",
    "Wedclear14° 2°",
  ]);
  expect($(".forecast")?.textContent).toMatch(/Deutscher Wetterdienst/);
});

test("far from every DWD station the forecast is credited to MET Norway", async () => {
  const { $ } = await openApp(CATHEDRAL, {
    routes: {
      "/api/places/v1/forecast": {
        source: "metno",
        issued: "2026-12-23T11:19:01Z",
        hours: [{ time: "2026-12-23T13:00:00Z", tempC: 6.8, sky: "cloudy" }],
        days: [],
      } satisfies ForecastResponse,
    },
  });
  await waitFor(() => expect($(".forecast summary")?.textContent).toContain("7°"));
  expect($(".forecast > p")?.textContent).toMatch(/MET Norway \(CC BY 4\.0\)/);
  expect($(".forecast")?.textContent).not.toMatch(/Wetterdienst/);
  expect($(".forecast > p a")?.getAttribute("href")).toMatch(/licenses\/by\/4\.0/);
});
