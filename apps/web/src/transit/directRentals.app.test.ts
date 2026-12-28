// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { act, button, click, goBack, openApp, waitFor } from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import connections from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };

const PLAN = "/api/transit/v6/plan";
const start = { name: "START", lat: 52.5251, lon: 13.3694 };
const pickup = { name: "Europaplatz", lat: 52.526, lon: 13.369 };
const drop = { name: "Grunerstraße", lat: 52.52, lon: 13.414 };
const end = { name: "END", lat: 52.5219, lon: 13.4132 };
const time = (min: number) => new Date(Date.UTC(2026, 11, 20, 9, min)).toISOString();

/** Walk, ride and walk, as the transit service answers a direct rental. */
const offer = (systemName: string, formFactor: string, minutes: number, credit?: object) => ({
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
      distance: 1500,
      rental: {
        providerId: systemName,
        systemName,
        formFactor,
        propulsionType: "ELECTRIC_ASSIST",
        fromStationName: pickup.name,
        toStationName: drop.name,
        url: "https://example.org/",
        credit,
      },
    },
    { mode: "WALK", from: drop, to: end, duration: 180, startTime: time(minutes - 3) },
  ].map((leg) => ({
    ...leg,
    legGeometry: {
      points: encodePolyline(
        [
          [leg.from.lon, leg.from.lat],
          [leg.to.lon, leg.to.lat],
        ],
        6,
      ),
      precision: 6,
    },
  })),
});

test("direct rentals from Transit and Bike keep the walks, provider and original trip", async () => {
  const direct = [offer("Demo", "BICYCLE", 21), offer("City", "SCOOTER_STANDING", 25)];
  const app = await openApp("/?dir=13.3694,52.5251;13.4132,52.5219&mode=transit", {
    stored: { distanceUnits: "miles" },
    routes: {
      ...driveRoutes,
      [PLAN]: (_request, url) =>
        url.searchParams.get("directModes") === "RENTAL"
          ? { direct, itineraries: [] }
          : connections,
    },
  });
  const { $, $$, map } = app;
  const choices = () => $$(".itinerary-option");
  const asked = () => app.asked(PLAN).filter((u) => u.searchParams.get("directModes") === "RENTAL");
  const rent = async () => {
    await click(button("Rent a bike or scooter"));
    await waitFor(() => expect(choices()).toHaveLength(2));
  };
  await waitFor(() => expect(choices()).toHaveLength(3));
  await click(choices()[1]);
  expect(asked()).toHaveLength(0);

  await rent();
  // only the rentals, not the connections underneath
  expect(choices()[0]?.textContent).toContain("Demo e-bike · 0.9 mi");
  expect(choices()[0]?.querySelectorAll(".walk-chip")).toHaveLength(3);
  expect(Object.fromEntries(asked()[0]?.searchParams ?? [])).toMatchObject({
    fromPlace: "52.525100,13.369400",
    toPlace: "52.521900,13.413200",
    preTransitModes: "",
    postTransitModes: "",
    maxDirectTime: "3600",
    credits: "1",
  });
  await click(choices()[1]);
  expect($(".rental-leg")?.textContent).toContain("City scooter");
  expect($(".rental-leg")?.textContent).toContain("Return at Grunerstraße");
  expect($(".rental-leg a")?.getAttribute("href")).toBe("https://example.org/");
  expect($(".transit-attribution")?.textContent).toContain("nextbike");
  expect($(".fare-note")).toBeNull();
  await click(button("Back"));
  await waitFor(() => expect(choices()).toHaveLength(3));
  expect(choices()[1]?.getAttribute("aria-pressed")).toBe("true");

  await click($('[data-mode="bicycle"]'));
  await waitFor(() => expect($(".start-button")).not.toBeNull());
  await rent();
  expect($(".start-button")).toBeNull();
  // the ride with its two ends instead of the own bike's route
  const drawn = () =>
    ["owm-routes", "owm-transit", "owm-transit-stops"].map((id) => map.data(id).length);
  await waitFor(() => expect(drawn()).toEqual([0, 3, 2]));
  // a phone's back gesture does the same as the arrow
  await goBack();
  await waitFor(() => expect($(".start-button")).not.toBeNull());
  await waitFor(() => expect(drawn()).toEqual([1, 0, 0]));

  // opened beside a small card: back to the trip and that card
  await act(async () => {
    map.jumpTo({ center: [13.39, 52.525], zoom: 14 });
    map.pointer("click", [13.39, 52.525]);
  });
  expect($(".trip-card")).not.toBeNull();
  await rent();
  expect($(".trip-card")).toBeNull();
  await click(button("Back"));
  await waitFor(() => expect($(".start-button")).not.toBeNull());
  expect($(".trip-card")).not.toBeNull();
});

test("shared vehicles are credited to the publishers of those shown", async () => {
  const nextbike = { name: "nextbike", licence: "CC0", url: "https://www.nextbike.de" };
  const paris = { name: "Ville de Paris", licence: "ODbL 1.0", url: "javascript:alert(1)" };
  let direct = [
    offer("A", "BICYCLE", 21, nextbike),
    offer("B", "BICYCLE", 22, paris),
    offer("C", "BICYCLE", 23, nextbike),
  ];
  const { $, $$ } = await openApp("/?dir=13.3694,52.5251;13.4132,52.5219&mode=transit", {
    routes: {
      ...driveRoutes,
      [PLAN]: (_request, url) =>
        url.searchParams.get("directModes") === "RENTAL"
          ? { direct, itineraries: [] }
          : connections,
    },
  });
  const rent = async (n: number) => {
    await waitFor(() => button("Rent a bike or scooter"));
    await click(button("Rent a bike or scooter"));
    await waitFor(() => expect($(".transit-attribution")?.textContent).toContain("nextbike"));
    await waitFor(() => expect($$(".itinerary-option")).toHaveLength(n));
  };
  await rent(3);
  const line = $(".transit-attribution");
  expect(line?.textContent).toBe("Shared vehicles: nextbike (CC0) · Ville de Paris (ODbL 1.0)");
  expect([...(line?.querySelectorAll("a") ?? [])].map((a) => a.href)).toEqual([
    "https://www.nextbike.de/",
    "https://creativecommons.org/publicdomain/zero/1.0/",
    "https://opendatacommons.org/licenses/odbl/1-0/",
  ]);
  // a server that doesn't say it on every leg: all it knows
  await goBack();
  direct = [offer("A", "BICYCLE", 21, nextbike), offer("B", "BICYCLE", 22)];
  await rent(2);
  expect($(".transit-attribution")?.textContent).toContain("MobiData BW");
});
