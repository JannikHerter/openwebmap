// @vitest-environment page
import type { ForecastResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { click, openApp, waitFor } from "../test/app.tsx";
import { straightRoutes } from "../test/router.ts";

// How the browser lays these out right-to-left is checked in e2e/features.e2e.ts.
const stored = { language: "ar" };

test("Arabic: Latin names, numbers and coordinates keep their own direction", async () => {
  // a stop given as a coordinate: "52.50000, 13.10000", not "13.10000 ,52.50000"
  const directions = await openApp(
    "/?dir=13.369545,52.525083;13.1,52.5;13.066642,52.391670&names=Berlin%20Hbf||Potsdam%20Hbf&mode=auto",
    { stored, routes: straightRoutes() },
  );
  const stop = directions.$$(".waypoint input")[1] as HTMLInputElement;
  expect(stop.value).toBe("52.50000, 13.10000");
  expect(stop.getAttribute("dir")).toBe("auto");
  // a dropped pin's coordinate likewise
  const { $ } = await openApp("/?place=13.1,52.5", { stored });
  await waitFor(() => expect($(".place-header bdi")?.textContent).toBe("52.50000, 13.10000"));
  expect($(".place-header bdi")?.getAttribute("dir")).toBe("ltr");
});

test("Arabic: the forecast's rain is in the language's unit", async () => {
  const { $ } = await openApp("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom", {
    now: "2026-06-10T09:30:00Z",
    stored,
    routes: {
      "/api/places/v1/forecast": {
        station: { name: "TEST", distanceKm: 5 },
        issued: "2026-06-10T09:00:00Z",
        hours: [{ time: "2026-06-10T10:00:00Z", tempC: 7, sky: "rain" }],
        days: [{ date: "2026-06-10", sky: "rain", maxC: 8, minC: 2, precipMm: 3.2 }],
      } as ForecastResponse,
    },
  });
  await waitFor(() => expect($(".place-card .forecast")).not.toBeNull());
  await click($(".forecast summary"));
  // "3 مم", not "mm 3"
  expect($(".forecast-days")?.textContent).toContain("3 مم");
});
