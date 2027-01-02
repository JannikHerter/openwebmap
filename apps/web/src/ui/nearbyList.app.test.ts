// @vitest-environment page
import type { PlaceMediaResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import {
  type App,
  act,
  button,
  change,
  click,
  type FakeFeature,
  goBack,
  goForward,
  openApp,
  type Routes,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";

const REVERSE = "/api/search/reverse";

/** A place as the geocoder answers it, `east` metres (about) from the middle. */
const place = (
  id: number,
  name: string,
  [lon, lat]: [number, number],
  tag: string,
  extra: Record<string, string> = {},
) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [lon, lat] },
  properties: {
    osm_type: "N",
    osm_id: id,
    osm_key: tag.split("=")[0],
    osm_value: tag.split("=")[1],
    name,
    countrycode: "DE",
    extra,
  },
});
type Found = ReturnType<typeof place>;

/** Answers the list's lookups (not the start screen's for the town in view). */
const nearby = (answer: (params: URLSearchParams) => Found[]): Routes => ({
  [REVERSE]: (_, { searchParams }) => ({
    type: "FeatureCollection",
    features: searchParams.has("osm_tag") ? answer(searchParams) : [],
  }),
});

const names = ({ $$ }: App) => $$(".category .result-name").map((row) => row.textContent);

test("a Nearby pin adds a point while measuring and opens its card after Done", async () => {
  const at: [number, number] = [6.958, 50.941];
  const app = await openApp("/#map=16/50.941/6.958", {
    routes: nearby(() => [place(1, "Market Pharmacy", at, "amenity=pharmacy")]),
  });
  const { map, $ } = app;
  await click(button("Pharmacies"));
  await waitFor(() => expect(names(app)).toEqual(["Market Pharmacy"]));
  await act(async () => map.pointer("contextmenu", [6.961, 50.941]));
  await click(button("Measure distance"));
  const pin = map.data("owm-nearby")[0] as FakeFeature;
  map.features = [{ ...pin, layer: { id: "owm-nearby-dots" } }];
  await act(async () => map.pointer("click", at));
  expect($(".measure-total")?.textContent).toBe("210 m");
  expect($(".place-card")).toBeNull();
  expect(names(app)).toEqual(["Market Pharmacy"]);

  await click(button("Done"));
  await act(async () => map.pointer("click", at));
  expect($(".place-card h2")?.textContent).toBe("Market Pharmacy");
});

test("the list and card name the weekday only for changes on another local day", async () => {
  const pharmacy = (id: number, name: string, opening_hours: string) =>
    place(id, name, [13.379 + id / 10000, 52.516], "amenity=pharmacy", { opening_hours });
  const { $, $$ } = await openApp("/#map=16/52.516/13.379", {
    // Saturday at 08:00 in Berlin, still Friday on the device.
    now: "2027-01-09T07:00:00Z",
    timeZone: "America/Los_Angeles",
    routes: nearby(() => [
      pharmacy(1, "Market Pharmacy", "Mo-Fr 09:00-18:00"),
      pharmacy(2, "Park Pharmacy", "Mo-Sa 09:00-18:00; PH off"),
      pharmacy(3, "Station Pharmacy", "Sa 07:00-02:00"),
    ]),
  });
  await click(button("Pharmacies"));
  await waitFor(() =>
    expect($$(".category .result-open").map((line) => line.textContent)).toEqual([
      "Closed · opens Mon at 9:00 AM",
      "Closed · opens 9:00 AM",
      "Open now · closes Sun at 2:00 AM",
    ]),
  );
  await click(screen.getByText("Market Pharmacy"));
  await waitFor(() =>
    expect($(".place-card")?.textContent).toContain("Closed · opens Mon at 9:00 AM"),
  );
});

test("open now: a list of closed shops looks further for an open one (Sunday)", async () => {
  // Sunday noon in Cologne: the 20 supermarkets within 1 km are closed, the one at the station
  // (2 km away, in the 3 km answer) is open
  const shop = (id: number, name: string, km: number, opening_hours: string) =>
    place(id, name, [6.958 + km / 70, 50.941], "shop=supermarket", { opening_hours });
  const closed = Array.from({ length: 20 }, (_, i) =>
    shop(i + 1, `Closed ${i + 1}`, 0.04 * (i + 1), "Mo-Sa 08:00-20:00"),
  );
  const radii: string[] = [];
  const app = await openApp("/#map=15/50.941/6.958", {
    now: "2026-12-13T11:00:00Z",
    position: null,
    routes: nearby((params) => {
      const radius = params.get("radius") ?? "";
      radii.push(radius);
      return Number(radius) < 3
        ? closed
        : [...closed, shop(99, "Station Market", 2, "Mo-Su 06:00-23:00")];
    }),
  });
  await click(button("Supermarkets"));
  await waitFor(() => expect(names(app)).toEqual(closed.map((s) => s.properties.name)));
  // 20 within 1 km: enough for the plain list
  expect(radii).toEqual(["1"]);
  await click(button("Open now"));
  await waitFor(() => expect(names(app)).toEqual(["Station Market"]));
  // (one open is fewer than the list wants: on to the cap, as without "open now". The 1 km
  // answer is still there from the plain list.)
  expect(radii).toEqual(["1", "3", "8", "20"]);
});

test("open now finds the 51st pharmacy once, even when the first 50 are closed", async () => {
  const pharmacies = Array.from({ length: 101 }, (_, i) =>
    place(i + 1, `Pharmacy ${i + 1}`, [6.958 + i / 10000, 50.941], "amenity=pharmacy", {
      opening_hours: i === 50 || i === 100 ? "24/7" : "Mo-Sa 08:00-20:00",
    }),
  );
  const requests: string[] = [];
  const app = await openApp("/#map=15/50.941/6.958", {
    now: "2026-12-13T11:00:00Z",
    position: null,
    routes: nearby((params) => {
      const limit = Number(params.get("limit"));
      const includesPharmacies = params.getAll("osm_tag").includes("amenity:pharmacy");
      requests.push(`${params.get("radius")}/${limit}/${includesPharmacies}`);
      return includesPharmacies ? pharmacies.slice(0, limit) : [];
    }),
  });
  await click(button("Pharmacies"));
  await waitFor(() => expect(names(app)).toHaveLength(50));
  await click(button("Open now"));
  await waitFor(() => expect(names(app)).toEqual(["Pharmacy 51"]));
  expect(app.map.data("owm-nearby").map((f) => f.properties.name)).toEqual(["Pharmacy 51"]);
  expect(requests).toEqual(["1/50/true", "1/100/true", "1/50/false"]);
  await click(button("Open now"));
  await waitFor(() => expect(names(app)).toHaveLength(50));
});

test("nearby at Sunday 3 AM filters pins and rows, survives Back and clears", async () => {
  const food = (id: number, name: string, kind: string, opening_hours?: string) =>
    place(
      id,
      name,
      [11.57549 + id / 10000, 48.13715],
      `amenity=${kind}`,
      opening_hours ? { opening_hours } : {},
    );
  const lunch = Array.from({ length: 50 }, (_, i) =>
    food(
      i + 1,
      i === 0 ? "1 Lunch" : `Lunch ${i}`,
      "restaurant",
      i === 1 ? undefined : "11:00-14:00",
    ),
  );
  const app = await openApp("/#map=16/48.13715/11.57549", {
    now: "2026-07-04T10:00:00Z",
    position: null,
    // the nearest 50 are restaurants: the less common kinds only come when asked for alone
    routes: nearby((params) =>
      params.getAll("osm_tag").includes("amenity:restaurant")
        ? lunch
        : [
            food(51, "Night Kitchen", "fast_food", "Sa 18:00-04:00"),
            food(52, "Unknown", "fast_food"),
          ],
    ),
  });
  const { $, map } = app;
  await click(button("Restaurants"));
  await waitFor(() => expect(names(app)).toHaveLength(49));
  await click(button("Open at…"));
  const dialog = () => screen.findByRole("dialog", { name: "Opening hours" });
  const hours = within(await dialog());
  const [day, time] = [hours.getByLabelText("Day"), hours.getByLabelText("Time")];
  await change(day, (day as HTMLSelectElement).options[1]?.text.trim() ?? "");
  await change(time, (time as HTMLSelectElement).options[3]?.text.trim() ?? "");
  await click(hours.getByRole("button", { name: "Done" }));
  const active = await screen.findByRole("button", {
    name: /Open Sun.*3:00\s*AM/,
    pressed: true,
  });
  await waitFor(() => expect(names(app)).toEqual(["Night Kitchen"]));
  // the rows don't say "open" or "closed" as of now
  expect($(".category .result-open")).toBeNull();
  const pins = () => map.data("owm-nearby").map((f) => f.properties.name);
  await waitFor(() => expect(pins()).toEqual(["Night Kitchen"]));

  await click($(".category .list-item"));
  await waitFor(() => expect($(".place-card h2")?.textContent).toBe("Night Kitchen"));
  await click(button("Back"));
  await waitFor(() => expect(names(app)).toEqual(["Night Kitchen"]));
  await click(screen.getByRole("button", { name: active.textContent?.trim(), pressed: true }));
  await click(within(await dialog()).getByRole("button", { name: "Clear hours filter" }));
  await waitFor(() => expect(names(app)).toHaveLength(49));
  screen.getByRole("button", { name: "Open at…", pressed: false });
});

test("chips from the results' tags, notable sights first, credited thumbnails", async () => {
  const at = (n: number): [number, number] => [13.3777 + n / 2000, 52.5163];
  const app = await openApp("/#map=16/52.5163/13.3777", {
    position: null,
    routes: {
      ...nearby((params) =>
        params.getAll("osm_tag").includes("amenity:restaurant")
          ? [
              place(1, "Steakhaus", at(1), "amenity=restaurant"),
              place(2, "Grünzeug", at(2), "amenity=restaurant", { "diet:vegan": "yes" }),
            ]
          : [
              place(3, "Little Gallery", at(1), "tourism=gallery"),
              place(4, "Small Museum", at(2), "tourism=museum"),
              place(6, "Late Museum", at(4), "tourism=museum"),
              place(5, "Brandenburg Gate", at(3), "tourism=attraction", {
                wikidata: "Q82425",
                wikipedia: "de:Brandenburger Tor",
              }),
            ],
      ),
      "/api/places/v1/media": {
        photos: [
          {
            kind: "photo",
            url: "/api/places/v1/img/full",
            thumbUrl: "/api/places/v1/img/thumb",
            author: "A. Author",
            license: "CC BY-SA 4.0",
            source: "Wikimedia Commons",
            sourceUrl: "https://commons.wikimedia.org/wiki/File:Gate.jpg",
          },
        ],
        summary: "Monument in Berlin",
      } as unknown as PlaceMediaResponse,
    },
  });
  const { $ } = app;
  await click(button("Restaurants"));
  await waitFor(() => expect(names(app)).toEqual(["Steakhaus", "Grünzeug"]));
  await click(button("Vegan"));
  expect(names(app)).toEqual(["Grünzeug"]);
  expect(button("Vegan").getAttribute("aria-pressed")).toBe("true");

  await click(button("Back"));
  await click(button("Things to do"));
  await waitFor(() => expect(names(app)[0]).toBe("Brandenburg Gate"));
  await click(button("Nearest first"));
  expect(names(app)).toEqual(["Little Gallery", "Small Museum", "Brandenburg Gate", "Late Museum"]);
  await click(button("Museum"));
  expect(names(app)).toEqual(["Small Museum", "Late Museum"]);
  await click(button("Museum"));
  await waitFor(() => expect($(".result-thumb")).not.toBeNull());
  // each photo's page (its licence links to its text)
  const credit = $(".nearby-photo-credit li");
  expect(credit?.textContent).toMatch(/^Brandenburg Gate: .*A\. Author.*CC BY-SA 4\.0/);
  expect(
    credit?.querySelector('a[href="https://commons.wikimedia.org/wiki/File:Gate.jpg"]'),
  ).not.toBeNull();
});

test("'Search this area' in a place's list: a list of the area, Back and Forward keep both", async () => {
  const app = await openApp("/?place=13.3777,52.5163&name=Gate#map=16/52.5163/13.3777", {
    position: null,
    // two restaurants around wherever is asked, one of them vegan
    routes: nearby((params) => {
      const [lon, lat] = [Number(params.get("lon")), Number(params.get("lat"))];
      const where = lon < 13.38 ? "Gate" : "Area";
      return [
        place(lon < 13.38 ? 1 : 3, `${where} Inn`, [lon + 0.001, lat], "amenity=restaurant"),
        place(lon < 13.38 ? 2 : 4, `${where} Vegan`, [lon + 0.002, lat], "amenity=restaurant", {
          "diet:vegan": "yes",
        }),
      ];
    }),
  });
  const { map } = app;
  const title = () => app.$(".category h2")?.textContent;
  const shows = (heading: string, rows: string[]) =>
    waitFor(() => expect([title(), names(app)]).toEqual([heading, rows]));
  const near = ["Gate Inn", "Gate Vegan"];
  const area = ["Area Inn", "Area Vegan"];

  await waitFor(() => expect(app.$(".place-card")).not.toBeNull());
  const chips = screen.getByRole("navigation", { name: "Near Gate" });
  await click(within(chips).getByRole("button", { name: "Restaurants" }));
  await shows("Near Gate", near);
  // the list's own fitting of the results doesn't offer it, a pan of the user's does
  expect(screen.queryByRole("button", { name: "Search this area" })).toBeNull();
  await act(async () => {
    map.jumpTo({ center: [13.4, 52.52], zoom: 13.2 });
    const originalEvent = new MouseEvent("mouseup");
    map.fire("movestart", { originalEvent }).fire("moveend", { originalEvent });
  });
  const moves = map.moves.length;
  await click(button("Search this area"));
  await shows("Nearby", area);
  // the view stays as the user put it
  expect(map.moves.slice(moves)).toEqual([]);

  await goBack();
  await shows("Near Gate", near);
  await goForward();
  await shows("Nearby", area);
  // a chip of the area's, then the app's own Back button: to the place's list too (not home),
  // its chips started over
  await click(button("Vegan"));
  expect(names(app)).toEqual(["Area Vegan"]);
  await click(button("Back"));
  await shows("Near Gate", near);
  expect(app.$('.nearby-filters [aria-pressed="true"]')).toBeNull();
});
