// @vitest-environment page

import { act, fireEvent } from "@testing-library/react";
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { type App, box, click, fill, openApp, screen, waitFor, within } from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";
import { askedRouter, noPath, stopsOf, straightRoutes, straightTrip } from "../test/router.ts";

const START: LngLat = [13.413636, 52.521981];
const END: LngLat = [13.369661, 52.524945];
/** On the straight line between the two. */
const HALFWAY: LngLat = [(START[0] + END[0]) / 2, (START[1] + END[1]) / 2];
const TRIP = `/?dir=${START};${END}&names=Alexanderplatz|Berlin+Hauptbahnhof`;

const place = (id: number, name: string, tag: string, at: LngLat) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: at },
  properties: {
    ...{ osm_type: "N", osm_id: id, osm_key: tag.split(":")[0], osm_value: tag.split(":")[1] },
    name,
  },
});
/** Both on the way, and one 5 km off it. */
const found = (tag: string) => [
  place(1, "Near the end", tag, END),
  place(2, "Halfway", tag, HALFWAY),
  place(3, "Far off", tag, [HALFWAY[0], HALFWAY[1] + 0.05]),
];
const places = (tag: string) => ({
  "/api/search/along": (_: Request, { searchParams }: URL) => {
    const features = searchParams.getAll("osm_tag").includes(tag) ? found(tag) : [];
    return { type: "FeatureCollection", features, total: features.length, complete: true };
  },
});

const along = () => screen.findByRole("region", { name: "Along the route" });
const names = ({ $$ }: App) => $$(".along-list .result-name").map((row) => row.textContent);

test("places along the route come in its order, and one can be added as a stop", async () => {
  const app = await openApp(`${TRIP}&mode=auto`, {
    routes: { ...straightRoutes(), ...places("amenity:fuel") },
  });
  await click(within(await along()).getByRole("button", { name: "Gas stations" }));
  await waitFor(() => expect(names(app)).toEqual(["Halfway", "Near the end"]));
  await click(within(await along()).getByRole("button", { name: "Add as stop: Halfway" }));
  // the station becomes the stop between start and destination
  const { searchParams } = new URL(location.href);
  expect(searchParams.get("names")).toBe("Alexanderplatz|Halfway|Berlin Hauptbahnhof");
  await waitFor(async () =>
    expect(stopsOf((await askedRouter(app)).at(-1))).toEqual([START, HALFWAY, END]),
  );
});

test("Toilets on a walk keeps mapped sites and adds nearby register entries with their conditions", async () => {
  const wc = {
    id: "facility:city:1",
    kind: "toilets",
    location: "Station WC",
    access: "07:00–22:00 · €0.50",
    credit: "City (CC BY 4.0)",
    lngLat: END,
  };
  const app = await openApp(`${TRIP}&mode=pedestrian`, {
    routes: {
      ...straightRoutes(),
      "/api/search/along": {
        features: [place(1, "Station", "amenity:toilets", END)],
        total: 1,
        complete: true,
      },
      "/api/places/v1/facilities": [
        wc,
        { ...wc, id: "park", location: "Park WC", lngLat: HALFWAY },
        { ...wc, id: "tap", kind: "drinking_water", lngLat: START },
        // In the search circle but more than 1.5 km from the walk.
        { ...wc, id: "far", lngLat: [HALFWAY[0], HALFWAY[1] + 0.02] },
      ],
    },
  });
  const panel = within(await along());
  await click(panel.getByRole("button", { name: "Toilets" }));
  await waitFor(() => expect(names(app)).toEqual(["Park WC", "Station"]));
  expect(app.asked("/api/places/v1/facilities")).toHaveLength(1);
  expect(app.$(".along-list")?.textContent).toContain("Station WC · 07:00–22:00 · €0.50");
  expect(app.$$(".along-route a[rel~=license]")).toHaveLength(1);
  await click(panel.getByRole("button", { name: "Add as stop: Park WC" }));
  await waitFor(async () =>
    expect(stopsOf((await askedRouter(app)).at(-1))).toEqual([START, HALFWAY, END]),
  );
});

const details = ({ $$ }: App) => $$(".along-list .result-address").map((row) => row.textContent);

test("a stop's row says how many minutes it costs, if the router knows", async () => {
  const app = await openApp(`${TRIP}&mode=auto`, {
    routes: {
      ...straightRoutes((asked) => {
        const stops = stopsOf(asked);
        return stops.length > 2 ? noPath() : { trip: straightTrip(stops) };
      }),
      ...places("amenity:toilets"),
      "/api/places/v1/facilities": () => new Response("", { status: 503 }),
      // from the start and both places, to both places and the end: no way to the second
      "/api/route/sources_to_targets": {
        sources_to_targets: [
          [{ time: 200 }, { time: null }, { time: 300 }],
          [{ time: 0 }, { time: null }, { time: 520 }],
          [{ time: null }, { time: 0 }, { time: null }],
        ],
      },
    },
  });
  await click(within(await along()).getByRole("button", { name: "Toilets" }));
  await waitFor(() => expect(details(app)[0]).toMatch(/^after 1\.\d km · \+7 min$/));
  expect(details(app)[1]).toBe("after 3 km");
  const [asked] = await askedRouter(app, "sources_to_targets");
  expect(asked.sources).toHaveLength(3);
  expect(asked.costing_options.auto.speed_types).toContain("current");
  // the next route comes first when there were many requests
  const request = app.requests.find((r) => r.url.endsWith("/sources_to_targets"));
  expect(request?.headers.get("x-owm-lane")).toBe("background");
});

test("a chain typed is searched by name, a kind of place by its tags", async () => {
  const asked: string[] = [];
  const app = await openApp(`${TRIP}&mode=auto`, {
    routes: {
      ...straightRoutes(),
      "/api/search/along": (_, { searchParams }) => {
        asked.push(`${searchParams.get("q")} ${searchParams.getAll("osm_tag")}`);
        return { features: found("shop:supermarket").slice(1, 2), total: 90, complete: true };
      },
    },
  });
  const typed = within(await along()).getByRole("searchbox") as HTMLInputElement;
  for (const text of ["Spielplatz", "Lidl", "Zoo Berlin", "Spielplatz in Köln", "Tankstelle"]) {
    fireEvent.change(typed, { target: { value: text } });
    expect(names(app)).toEqual([]);
    await act(async () => void fireEvent.submit(typed));
    await waitFor(() => expect(names(app)).toEqual(["Halfway"]));
  }
  expect(asked).toEqual([
    "null leisure:playground,leisure:indoor_play",
    "Lidl ",
    "Zoo Berlin ",
    "Spielplatz in Köln ",
    "null amenity:fuel",
  ]);
  screen.getByText("1 of 90, spread over the whole route.");
  // a kind chosen replaces what was typed
  await click(within(await along()).getByRole("button", { name: "Cafés" }));
  expect(typed.value).toBe("");
  await waitFor(() => expect(asked.at(-1)).toMatch(/^null .*amenity:cafe/));
});

test("an incomplete search with no places can be retried without typing the name again", async () => {
  const asked: (string | null)[] = [];
  const app = await openApp(`${TRIP}&mode=auto`, {
    routes: {
      ...straightRoutes(),
      "/api/search/along": (_, { searchParams }) => {
        const name = searchParams.get("q");
        asked.push(name);
        if (asked.length === 1) return { features: [], total: 0, complete: false };
        const features = name ? [place(1, name, "shop:supermarket", HALFWAY)] : [];
        return { features, total: features.length, complete: true };
      },
    },
  });
  const section = within(await along());
  await fill(section.getByRole("searchbox"), "Lidl");
  await click(section.getByRole("button", { name: "Search along route" }));
  await section.findByText("Not all of the route could be searched.");
  expect(section.queryByText("Nothing found close to this route.")).toBeNull();
  expect(asked).toEqual(["Lidl"]);
  await click(section.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(names(app)).toEqual(["Lidl"]));
  expect(asked).toEqual(["Lidl", "Lidl"]);
  expect(section.queryByText("Not all of the route could be searched.")).toBeNull();

  // A complete search with no places really is empty.
  await click(section.getByRole("button", { name: "Cafés" }));
  await section.findByText("Nothing found close to this route.");
  expect(section.queryByText("Not all of the route could be searched.")).toBeNull();
  expect(section.queryByRole("button", { name: "Try again" })).toBeNull();
});

/** A search server without `/along`. */
const old = {
  "/api/search/along": () => new Response("", { status: 404 }),
  "/api/search/reverse": { type: "FeatureCollection", features: found("amenity:fuel") },
};

test("an older search server is asked around points of the route", async () => {
  const app = await openApp(`${TRIP}&mode=auto`, { routes: { ...straightRoutes(), ...old } });
  await click(within(await along()).getByRole("button", { name: "Gas stations" }));
  await waitFor(() => expect(names(app)).toEqual(["Halfway", "Near the end"]));
  expect(screen.queryByText("Not all of the route could be searched.")).toBeNull();
});

test("points too far apart for the whole route: the list says that parts are missing", async () => {
  // 480 km: 14 circles of 12 km don't cover them
  const app = await openApp("/?dir=13.4,52.5;6.4,52.5&names=A|B&mode=auto", {
    routes: { ...straightRoutes(), ...old },
  });
  await click(within(await along()).getByRole("button", { name: "Gas stations" }));
  await screen.findByText("Not all of the route could be searched.");
  expect(app.asked("/api/search/reverse")).toHaveLength(14);
});

test("says when there were too many requests, instead of no places", async () => {
  await openApp(`${TRIP}&mode=auto`, {
    routes: { ...straightRoutes(), "/api/search/along": () => new Response("", { status: 429 }) },
  });
  await click(within(await along()).getByRole("button", { name: "Gas stations" }));
  await within(await along()).findByText(/too many requests from your connection/);
});

test.each([
  ["on a phone", true],
  ["on a big screen", false],
])("closing a place along the route returns to the chosen walk, %s", async (_, mobile) => {
  const app = await openApp(`${TRIP}&mode=pedestrian`, {
    mobile,
    routes: {
      ...straightRoutes(),
      ...places("amenity:cafe"),
      // the straight way, and one round the north
      "/api/route/route": async (request) => {
        const body = await bodyOf(request);
        const north: LngLat = [HALFWAY[0], HALFWAY[1] + 0.005];
        return {
          trip: straightTrip(stopsOf(body)),
          ...(body.alternates && {
            alternates: [{ trip: straightTrip(stopsOf(body), { lines: [[START, north, END]] }) }],
          }),
        };
      },
    },
  });
  const chosen = () =>
    app.$$(".route-option").map((option) => option.getAttribute("aria-pressed") === "true");
  await waitFor(() => expect(chosen()).toEqual([true, false]));
  await click(app.$$(".route-option")[1]);
  await click(within(await along()).getByRole("button", { name: "Cafés" }));
  await waitFor(() => expect(names(app)).not.toEqual([]));
  const searches = async () => (await askedRouter(app)).filter((b) => b.alternates).length;
  const before = await searches();
  await click(screen.getByText("Halfway"));
  await waitFor(() => expect(app.$(".place-card h2")?.textContent).toBe("Halfway"));
  // a phone's card covers the directions, a big screen's is beside them
  expect(app.$$(".route-option")).toHaveLength(mobile ? 0 : 2);
  await click(app.$(mobile ? ".search-bar button[aria-label=Back]" : ".trip-card .icon-button"));
  await waitFor(() => expect(app.$(".place-card")).toBeNull());
  await waitFor(() => expect(box("Start").value).toBe("Alexanderplatz"));
  expect(box("Destination").value).toBe("Berlin Hauptbahnhof");
  screen.getByRole("tab", { name: /Walk/, selected: true });
  // the same routes, not asked for again (the first one would be chosen then)
  expect(chosen()).toEqual([false, true]);
  expect(await searches()).toBe(before);
  // the trip is back in view, after the card moved the map to the café
  expect(app.map.getBounds().contains(START) && app.map.getBounds().contains(END)).toBe(true);
  expect(app.$$(".marker.start, .marker.end")).toHaveLength(2);
});

const CHARGING = "/api/places/v1/charging/along";
const CHARGER = "amenity:charging_station";
const empty = { features: [], total: 0, complete: true };

test("the Charging chip and typed kind find missing stations, with their credits and stop order", async () => {
  const early: LngLat = [(START[0] + HALFWAY[0]) / 2, (START[1] + HALFWAY[1]) / 2];
  const app = await openApp(`/?dir=${START};${HALFWAY};${END}&names=A|B|C&mode=auto&stay=1-15`, {
    routes: {
      ...straightRoutes(),
      "/api/search/along": empty,
      [CHARGING]: {
        locations: [
          { id: "last", name: "Last stop", lngLat: END, source: "bnetza", connectors: [] },
          {
            id: "first",
            operator: "Early",
            lngLat: early,
            source: "ocpdb",
            publisher: "Provider (CC BY 4.0)",
            connectors: [],
          },
          {
            id: "far",
            name: "Far",
            lngLat: [early[0], early[1] + 0.02],
            source: "bfe",
            connectors: [],
          },
        ],
        fetched: {},
      },
    },
  });
  const panel = within(await along());
  await click(panel.getByRole("button", { name: "Charging" }));
  await waitFor(() => expect(names(app)).toEqual(["Early", "Last stop"]));
  const typed = panel.getByRole("searchbox");
  fireEvent.change(typed, { target: { value: "charging station" } });
  await act(async () => void fireEvent.submit(typed));
  await waitFor(() => expect(names(app)).toEqual(["Early", "Last stop"]));
  expect(app.asked(CHARGING)).toHaveLength(2);
  expect(app.asked("/api/search/along")).toHaveLength(2);
  for (const [i, url] of app.asked(CHARGING).entries()) {
    const index = app.asked("/api/search/along")[i]?.searchParams;
    expect(index?.get("osm_tag")).toBe(CHARGER);
    expect(url.searchParams.get("line")).toBe(index?.get("line"));
    expect(url.searchParams.get("within")).toBe("1550");
    expect(url.searchParams.has("minKw")).toBe(false);
    expect(url.searchParams.get("sources")?.split(",")).toContain("bnetza");
  }
  const credit = app.$(".along-route .charging-source");
  expect(credit?.textContent).toContain("Bundesnetzagentur");
  expect(credit?.textContent).toContain("Provider (CC BY 4.0)");
  expect(credit?.textContent).not.toContain("BFE");
  expect(credit?.querySelector("a")?.href).toBe("https://creativecommons.org/licenses/by/4.0/");
  await click(panel.getByRole("button", { name: "Add as stop: Early" }));
  await waitFor(async () =>
    expect(stopsOf((await askedRouter(app)).at(-1))).toEqual([START, early, HALFWAY, END]),
  );
  expect(new URL(location.href).searchParams.get("stay")).toBe("2-15");
});

test("mapped chargers win duplicate matches, and a city feed keeps its own credit", async () => {
  const app = await openApp(`${TRIP}&mode=auto`, {
    routes: {
      ...straightRoutes(),
      "/api/search/along": (_, { searchParams }) =>
        searchParams.get("osm_tag") === CHARGER
          ? {
              features: [place(1, "Hub", CHARGER, HALFWAY), place(2, "22", CHARGER, END)],
              total: 2,
              complete: true,
            }
          : empty,
      [CHARGING]: {
        locations: [
          { id: "1", name: "Other", lngLat: HALFWAY, source: "ndw", connectors: [] },
          {
            id: "2",
            operator: "Hub GmbH",
            lngLat: [HALFWAY[0] + 0.002, HALFWAY[1]],
            source: "ndw",
            connectors: [],
          },
          { id: "3", name: "City", lngLat: START, source: "hamburg", connectors: [] },
        ],
        fetched: {},
      },
    },
  });
  const panel = within(await along());
  await click(panel.getByRole("button", { name: "Charging" }));
  await waitFor(() => expect(names(app)).toEqual(["City", "Hub"]));
  expect(panel.queryByText("Not all of the route could be searched.")).toBeNull();
  const credit = app.$(".along-route .charging-source");
  expect(credit?.textContent).toContain("Hamburg");
  expect(credit?.textContent).not.toContain("NDW");
  await click(panel.getByRole("button", { name: "Cafés" }));
  await panel.findByText("Nothing found close to this route.");
  expect(app.asked(CHARGING)).toHaveLength(1);
  expect(app.$(".along-route .charging-source")).toBeNull();
});
