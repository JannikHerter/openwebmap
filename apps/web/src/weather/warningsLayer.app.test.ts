// @vitest-environment page
import type { WarningAreasResponse, WarningsMapResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import fixture from "../../../../packages/shared/src/fixtures/warnings-map.json" with {
  type: "json",
};
import { act, button, click, goBack, openApp, screen, tick, waitFor } from "../test/app.tsx";
import { straightRoutes } from "../test/router.ts";

const MAP = "/api/places/v1/warnings/map";
const AREAS = "/api/places/v1/warnings/areas";
const answer = fixture.answer as WarningsMapResponse;
const exact: [number, number][] = [
  [11.0001, 50],
  [13, 50],
  [13, 51],
  [11.0001, 50],
];
const texts = {
  warnings: [
    {
      id: "tomorrow",
      group: "SNOWFALL",
      severity: "extreme",
      headline: "Starker Schneefall",
      lang: "de",
      source: "meteoalarm",
      issuer: "MeteoSwiss",
      issued: "2026-12-25T09:00:00Z",
      translations: { en: { headline: "Heavy snowfall" } },
    },
  ],
  areas: [[[exact]]],
} satisfies WarningAreasResponse;

const open = (url: string, routes = {}) =>
  openApp(url, {
    now: fixture.now,
    stored: { "map-layers": { warnings: true } },
    routes: { [MAP]: answer, [AREAS]: texts, ...routes },
  });
const legend = () => screen.getByRole("region", { name: "Weather warnings" });
const tap = (map: Awaited<ReturnType<typeof openApp>>["map"], at: [number, number]) =>
  act(async () => map.pointer("click", at));

test("draws the warnings of the chosen time, and a tap shows their texts and exact area", async () => {
  const { map, asked, $ } = await open("/#map=6/50.5/11.5");
  await waitFor(() => expect(map.data("owm-warnings")).toHaveLength(3));
  expect(asked(MAP).at(-1)?.searchParams.get("sources")).toBe(
    "dwd,knmi,geosphere,meteolux,meteoalarm,dhmz,aemet,fmi,anm",
  );
  const filter = () => JSON.stringify(map.getLayer("owm-warnings-areas").filter);
  const midnight = String(new Date(2026, 11, 26).getTime());
  expect(filter()).not.toContain(midnight);
  expect(map.getSource("owm-warnings").attribution).toContain('href="https://meteoalarm.org');
  expect(legend().textContent).not.toContain("Nothing in this part");

  await click(button("Tomorrow"));
  expect(button("Tomorrow").getAttribute("aria-pressed")).toBe("true");
  expect(filter()).toContain(midnight);

  await tap(map, [11.5, 50.5]);
  await waitFor(() => expect($(".warnings-popup")?.textContent).toContain("Heavy snowfall"));
  const popup = $(".warnings-popup")?.textContent;
  expect(popup).toContain("Extreme weather warning: snow");
  // MeteoAlarm's terms: its service, the time of issue, the original text comes with it
  expect(popup).toContain("MeteoSwiss");
  expect(popup).toContain("EUMETNET – MeteoAlarm");
  expect(asked(AREAS).at(-1)?.searchParams.getAll("id")).toEqual(["tomorrow", "always"]);
  expect(map.data("owm-warnings-exact")[0].geometry.coordinates).toEqual([[exact]]);
  // no pin so far out
  expect($(".place-card")).toBeNull();

  // closer in the tap opens the place there, with the exact area around it
  await act(async () => map.jumpTo({ center: [11.5, 50.5], zoom: 10 }));
  await tap(map, [11.6, 50.5]);
  await waitFor(() => expect($(".place-card")).toBeTruthy());
  expect($(".warnings-popup")).toBeNull();
  await waitFor(() => expect(map.data("owm-warnings-exact")).toHaveLength(1));
  await act(async () => map.jumpTo({ center: [11.5, 50.5], zoom: 6 }));

  // another tap replaces it, one beside everything closes it
  await tap(map, [5, 50]);
  expect($(".warnings-popup")?.textContent).toContain("Belgium: there are warnings we can't show");
  expect($(".warnings-popup")?.textContent).toContain("doesn't mean that there is no warning");
  expect(map.data("owm-warnings-exact")).toEqual([]);
});

test("a pin's exact warning area leaves with the selected day or the card", async () => {
  const { map, $ } = await open("/#map=11/50.2/11.5", {
    [MAP]: { ...answer, warnings: answer.warnings.filter((w) => w.id === "tomorrow") },
  });
  await waitFor(() => expect(map.data("owm-warnings")).toHaveLength(1));
  await click(button("Tomorrow"));
  await tap(map, [11.5, 50.2]);
  await waitFor(() => expect(map.data("owm-warnings-exact")).toHaveLength(1));
  await click(button("Tomorrow"));
  expect(map.data("owm-warnings-exact")).toHaveLength(1);
  await click(button("Now"));
  expect($(".place-card")).toBeTruthy();
  expect($(".warnings-legend")?.textContent).toContain("Nothing in this part of the map.");
  expect(map.data("owm-warnings-exact")).toEqual([]);

  await click(button("Tomorrow"));
  await tap(map, [11.6, 50.2]);
  await waitFor(() => expect(map.data("owm-warnings-exact")).toHaveLength(1));
  await click(button("Back"));
  expect($(".place-card")).toBeNull();
  expect(map.data("owm-warnings-exact")).toEqual([]);
});

test("the outline stays when a pin becomes a house, but leaves on Back to another place", async () => {
  const house = {
    geometry: { coordinates: [11.5, 50.2] },
    properties: {
      ...{ osm_type: "W", osm_id: 7, osm_key: "building", osm_value: "house" },
      ...{ type: "house", street: "Parkstraße", housenumber: "34", countrycode: "DE" },
    },
  };
  const { map, $ } = await open("/?place=11.501,50.201&name=Park#map=18/50.2/11.5", {
    "/api/search/reverse": { features: [house] },
  });
  const title = () => $(".place-card h2")?.textContent;
  await waitFor(() => expect(map.data("owm-warnings")).toHaveLength(3));
  expect(title()).toBe("Park");
  await click(button("Tomorrow"));
  const [w, s, e, n] = [11.4999, 50.1999, 11.5001, 50.2001];
  map.features = [
    {
      layer: { id: "buildings" },
      // biome-ignore format: a ring
      geometry: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
      properties: { kind: "building" },
    },
  ];
  await tap(map, [11.5, 50.2]);
  await waitFor(() => expect(title()).toBe("Parkstraße 34"));
  await waitFor(() => expect(map.data("owm-warnings-exact")).toHaveLength(1));
  await goBack();
  expect(title()).toBe("Park");
  expect(map.data("owm-warnings-exact")).toEqual([]);
});

test("a tap shows them while a trip is planned too, which stays as it is", async () => {
  const trip = "/?dir=11.2,50.2;12.8,50.8&names=Origin|Destination&mode=auto";
  const { map, $ } = await open(`${trip}#map=6/50.5/11.5`, straightRoutes());
  await waitFor(() => expect($(".route-summary")).toBeTruthy());
  await waitFor(() => expect(map.data("owm-warnings")).toHaveLength(3));
  await act(async () => map.jumpTo({ center: [11.5, 50.5], zoom: 6 }));
  await tap(map, [12.5, 50.2]);
  await waitFor(() => expect($(".warnings-popup")).toBeTruthy());
  expect($(".place-card")).toBeNull();

  // closer in: the small card, whose details have the warnings, and the exact area
  await act(async () => map.jumpTo({ center: [12.5, 50.2], zoom: 10 }));
  await tap(map, [12.5, 50.2]);
  await waitFor(() => expect($(".trip-card")).toBeTruthy());
  expect($(".warnings-popup")).toBeNull();
  await waitFor(() => expect(map.data("owm-warnings-exact")).toHaveLength(1));
  expect($(".route-summary")).toBeTruthy();
});

test("a country without areas is hatched and named, and never looks like no warning", async () => {
  const { map } = await open("/#map=8/50/5");
  await waitFor(() => expect(map.data("owm-warnings-gaps")).toHaveLength(1));
  expect(map.getLayer("owm-warnings-gaps").paint["fill-pattern"]).toBe("owm-warnings-gaps");
  expect(map.hasImage("owm-warnings-gaps")).toBe(true);
  await waitFor(() => expect(legend().textContent).toContain("No data for this area yet."));
  expect(legend().textContent).toContain("Belgium");
  expect(legend().textContent).not.toContain("Nothing in this part");
  // the times stay: tomorrow may have some
  expect(button("Tomorrow")).toBeTruthy();
});

test("where only warnings for the coast are missing it says so, and doesn't hatch the country", async () => {
  const { map, asked, $ } = await open("/#map=8/54/16");
  await waitFor(() => expect(map.data("owm-warnings-gaps")).toHaveLength(1));
  expect(asked(MAP).at(-1)?.searchParams.get("coast")).toBe("1");
  await waitFor(() =>
    expect(legend().textContent).toContain("for the coast or the sea that are not on the map: Pol"),
  );
  for (const wrong of ["No data for this area", "Nothing in this part", "No warnings available"])
    expect(legend().textContent).not.toContain(wrong);
  await tap(map, [16, 54]);
  expect($(".warnings-popup")?.textContent).toContain(
    "Poland: there are warnings for the coast or the sea, which the map doesn't show.",
  );
  expect($(".warnings-popup")?.textContent).not.toContain("An empty map here");
});

test("says how old the warnings are, and when they can't be loaded", async () => {
  let up = true;
  const stale = {
    ...answer,
    warnings: answer.warnings.map((w) => ({ ...w, source: "anm" as const })),
  };
  const { asked } = await open("/#map=8/40/20", {
    [MAP]: () => (up ? stale : new Response("", { status: 502 })),
  });
  await waitFor(() => expect(legend().textContent).toContain("Nothing in this part of the map."));
  expect(legend().textContent).toContain("Deutscher Wetterdienst (CC BY 4.0) · checked 3 min ago");
  expect(legend().textContent).toContain("Time delays between this website and the");
  expect(legend().textContent).toContain("Meteo Romania Open Data Portal");
  // asked again every four minutes; what it had is out of date after ten
  const before = asked(MAP).length;
  up = false;
  await tick(5 * 60_000);
  expect(asked(MAP).length).toBe(before + 1);
  expect(legend().textContent).not.toContain("out of date");
  await tick(6 * 60_000);
  expect(legend().textContent).toContain("May be out of date");
});

test("a first answer that fails says so and can be asked for again", async () => {
  let up = false;
  const { map } = await open("/#map=6/50/11", {
    [MAP]: () => (up ? answer : new Response("", { status: 503 })),
  });
  await waitFor(() => expect(legend().textContent).toContain("Can't be loaded right now."));
  up = true;
  await click(button("Try again"));
  await waitFor(() => expect(map.data("owm-warnings")).toHaveLength(3));
  await click(button("Map layers"));
  await click(button("Weather warnings"));
  await waitFor(() => expect(map.getSource("owm-warnings")).toBeUndefined());
  expect(map.getLayer("owm-warnings-gaps")).toBeUndefined();
});
