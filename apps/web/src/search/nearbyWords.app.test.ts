// @vitest-environment page
import { expect, onTestFinished, test, vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  type App,
  act,
  box,
  button,
  click,
  fill,
  goBack,
  goForward,
  later,
  openApp,
  option,
  press,
  screen,
  waitFor,
} from "../test/app.tsx";

/** A place as the geocoder answers it. */
const place = (id: number, name: string, tag: string, at: LngLat, more: object = {}) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: at },
  properties: {
    ...{ osm_type: "N", osm_id: id, osm_key: tag.split("=")[0], osm_value: tag.split("=")[1] },
    ...{ name, countrycode: "DE", ...more },
  },
});
const found = (features: object[]) => ({ type: "FeatureCollection", features });
/** Answers the list's lookups (not the start screen's for the town in view). */
const nearby = (features: object[]) => ({
  "/api/search/reverse": (_: Request, { searchParams }: URL) =>
    found(searchParams.has("osm_tag") ? features : []),
});

const names = ({ $$ }: App) => $$(".category .result-name").map((row) => row.textContent);
const addresses = ({ $$ }: App) => $$(".category .result-address").map((a) => a.textContent);
const pressed = (name: string) => button(name).getAttribute("aria-pressed");
const search = (text: string) => fill(box("Search places and addresses"), text);
const options = () => screen.getAllByRole("option").map((o) => o.textContent);
/** Where the list's lookups were made. */
const centres = ({ asked }: App) =>
  new Set(
    asked("/api/search/reverse").flatMap(({ searchParams: q }) =>
      q.has("osm_tag") ? [`${q.get("lon")},${q.get("lat")}`] : [],
    ),
  );

test("a category word lists the places nearby, Back from one returns to the filtered list", async () => {
  const pharmacy = (id: number, name: string, opening_hours: string) =>
    place(id, name, "amenity=pharmacy", [9.475 + id * 0.005, 48.276], { extra: { opening_hours } });
  const app = await openApp("/#map=15/48.276/9.478", {
    position: null,
    routes: nearby([pharmacy(1, "Markt-Apotheke", "off"), pharmacy(2, "Park-Apotheke", "24/7")]),
  });
  // German in an English app
  await search("Apotheke");
  await click(await option(/^Pharmacies/));
  await waitFor(() => expect(names(app)).toEqual(["Markt-Apotheke", "Park-Apotheke"]));
  expect(app.asked("/api/search/reverse").at(-1)?.searchParams.getAll("osm_tag")).toContain(
    "amenity:pharmacy",
  );
  await click(button("Open now"));
  await waitFor(() => expect(names(app)).toEqual(["Park-Apotheke"]));
  const card = () => app.$(".place-card h2")?.textContent;
  const openCard = async () => {
    await click(screen.getByText("Park-Apotheke"));
    await waitFor(() => expect(card()).toBe("Park-Apotheke"));
  };
  const listAgain = async () => {
    await waitFor(() => expect(names(app)).toEqual(["Park-Apotheke"]));
    expect(pressed("Open now")).toBe("true");
  };
  await openCard();
  await goBack();
  await listAgain();
  await goForward();
  await waitFor(() => expect(card()).toBe("Park-Apotheke"));
  // the card's arrow and Escape follow the same path
  await click(app.$(".search-bar button[aria-label=Back]"));
  await listAgain();
  await openCard();
  await press("Escape", document.body);
  await listAgain();
  expect(centres(app)).toEqual(new Set(["9.478000,48.276000"]));
  // One step back from the list leaves it, without reopening the same card.
  await goBack();
  await waitFor(() => expect(app.$(".home-panel")).not.toBeNull());
});

test.each([
  { zoom: 12.8, gps: true },
  { zoom: 10.8, gps: false },
])(
  "Back from an automatic fit at zoom $zoom keeps the next category nearby",
  async ({ zoom, gps }) => {
    const results = [place(1, "Market", "shop=supermarket", [6.93, 50.941])];
    const app = await openApp("/#map=15.45/50.94117/6.95817", {
      position: null,
      routes: nearby(results),
    });
    if (gps) {
      const fix: LngLat = [6.92, 50.941];
      expect(app.map.getBounds().contains(fix)).toBe(false);
      vi.spyOn(await import("./pivot.ts"), "lastPosition").mockReturnValue({
        lngLat: fix,
        at: Date.now(),
      });
    }
    // FakeMap normally ignores padding. A desktop fit puts the search point to the
    // right of the canvas centre so the sidebar doesn't cover the nearest results.
    const camera = app.map.cameraForBounds.bind(app.map);
    vi.spyOn(app.map, "cameraForBounds").mockImplementationOnce((...args) => {
      const fit = camera(...args);
      fit.center.lng = 6.940336;
      return { ...fit, zoom };
    });
    await click(button("Supermarkets"));
    await waitFor(() => expect(names(app)).toEqual(["Market"]));
    expect(app.map.getZoom()).toBe(zoom);
    await click(app.$(".search-bar button[aria-label=Back]"));
    await act(async () => void app.map.resize()); // opening the keyboard
    results[0] = place(2, "Dom Café", "amenity=cafe", [6.95817, 50.94117]);
    await click(button("Cafés"));
    await waitFor(() => expect(names(app)).toEqual(["Dom Café"]));
    expect(centres(app)).toEqual(new Set(["6.958170,50.941170"]));
  },
);

test("a fresh Nearby search follows a pan, adding a category keeps the search centre", async () => {
  const cologne: LngLat = [6.958, 50.941];
  const berlin: LngLat = [13.405, 52.52];
  const pharmacies = new Set<string>();
  const app = await openApp("/#map=15/50.941/6.958", {
    position: null,
    routes: {
      "/api/search/reverse": (_, { searchParams: q }) => {
        const tags = q.getAll("osm_tag");
        if (tags.includes("shop:supermarket"))
          return found([place(1, "Market", "shop=supermarket", [6.93, 50.941])]);
        if (!tags.includes("amenity:pharmacy")) return found([]);
        pharmacies.add(`${q.get("lon")},${q.get("lat")}`);
        return found([place(2, "Apotheke", "amenity=pharmacy", berlin)]);
      },
    },
  });
  const pan = (center: LngLat) =>
    act(async () => {
      app.map.jumpTo({ center, zoom: 15 }, { originalEvent: new MouseEvent("mouseup") });
    });
  await click(button("Supermarkets"));
  await waitFor(() => expect(names(app)).toEqual(["Market"]));
  expect(app.map.getZoom()).toBeLessThan(15); // the pan replaces an automatic fit
  await pan(berlin);
  await search("pharmacies");
  await click(await option(/^Pharmacies/));
  await waitFor(() => expect(names(app)).toEqual(["Apotheke"]));
  expect(pharmacies).toEqual(new Set(["13.405000,52.520000"]));
  expect(screen.queryByRole("button", { name: "Search this area" })).toBeNull();

  await pan(cologne);
  await click(button("Cafés"));
  await waitFor(() =>
    expect(app.asked("/api/search/reverse").at(-1)?.searchParams.getAll("osm_tag")).toContain(
      "amenity:cafe",
    ),
  );
  expect(pharmacies).toEqual(new Set(["13.405000,52.520000"]));
});

const store = (id: number, city: string, at: LngLat, opening_hours: string) =>
  place(id, "IKEA", "shop=furniture", at, {
    type: "house",
    city,
    extra: { brand: "IKEA", opening_hours },
  });
const stores = [
  store(1, "Ulm", [10.0249, 48.3903], "Mo-Fr 13:00-17:00"),
  store(2, "Sindelfingen", [9.0036, 48.6935], "24/7"),
];
const ikea = {
  "/api/search/brand": (_: Request, { searchParams }: URL) =>
    found(searchParams.get("q")?.toLowerCase() === "ikea" ? stores : []),
};

test("typing a chain's name offers all its stores, nearest first", async () => {
  const app = await openApp("/#map=12/48.1554/9.4746", { routes: ikea, position: null });
  await search("ikea");
  const all = await option(/^IKEA.*All locations/);
  // it comes first, then the nearest store
  expect(options().slice(0, 2)).toEqual([all.textContent, expect.stringContaining("Ulm")]);
  // asked near the map
  expect(app.asked("/api/search/brand").at(-1)?.searchParams.get("lat")).toMatch(/^48\.155/);
  await click(all);
  expect(app.$(".category h2")?.textContent).toBe("IKEA");
  // where each store is tells them apart
  await waitFor(() =>
    expect(addresses(app)).toEqual([
      expect.stringMatching(/Ulm.*km/),
      expect.stringMatching(/Sindelfingen.*km/),
    ]),
  );

  // a route to "IKEA": the nearest store first, no "All locations" (the field picks a place)
  await openApp("/?dir=9.4746,48.1554;&names=Riedlingen|#map=12/48.1554/9.4746", { routes: ikea });
  await fill(box("Destination"), "ikea");
  await option(/Ulm/);
  expect(options()[0]).toContain("Ulm");
  expect(screen.queryByRole("option", { name: /All locations/ })).toBeNull();
});

test("Back keeps the selected chain store in view when Open now finishes filtering", async () => {
  const app = await openApp("/#map=12/48.1554/9.4746", {
    now: "2026-12-21T11:50:00Z", // Monday, 12:50 in Germany
    position: null,
    routes: ikea,
  });
  await search("ikea");
  await click(await option(/^IKEA.*All locations/));
  await click(button("Open now"));
  await waitFor(() => expect(addresses(app)).toEqual([expect.stringContaining("Sindelfingen")]));

  // Give each row a height so restoring the old scrollTop would leave the wrong store here.
  const rows = () => app.$$(".category .place-list > li");
  const plain = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const row = rows().findIndex((li) => li.contains(this));
    if (row < 0) return plain.call(this);
    return new DOMRect(0, 200 + row * 60 - (this.closest(".panel-body")?.scrollTop ?? 0), 300, 60);
  };
  await click(app.$(".category .list-item"));
  await waitFor(() => expect(app.$(".place-card h2")?.textContent).toBe("IKEA"));

  // The nearer store opens while the card is up. Hold the new hours until after Back.
  vi.setSystemTime(new Date("2026-12-21T12:10:00Z"));
  const hours = await import("../place/openingHours.ts");
  const evaluate = hours.evaluateOpenStates;
  const held = later<void>();
  const lookup = vi.spyOn(hours, "evaluateOpenStates").mockImplementationOnce(async (...args) => {
    await held.promise;
    return evaluate(...args);
  });
  await goBack();
  await waitFor(() => expect(lookup).toHaveBeenCalled());
  expect(rows()).toHaveLength(0);
  await held.resolve();
  await waitFor(() => expect(addresses(app)[1]).toContain("Sindelfingen"));
  expect(rows()[1]?.getBoundingClientRect().top).toBe(200);
});

/** A supermarket of the chain "Casino", which is also the word for a kind of place. */
const casino = place(1, "Casino", "shop=supermarket", [2.36, 48.86], {
  type: "house",
  extra: { brand: "Casino" },
});

test("a chain named like a kind of place is offered after that kind", async () => {
  await openApp("/#map=12/48.86/2.35", {
    position: null,
    routes: { "/api/search/brand": () => found([casino]) },
  });
  await search("Casino");
  await option(/^Casino.*All locations/);
  expect(options().slice(0, 2)).toEqual([
    expect.stringMatching(/^Casino.*Nearby/),
    expect.stringMatching(/^Casino.*All locations/),
  ]);
});

/** Holds back the table of the kinds of place, which loads when the search is used. */
function lateTable() {
  const table = later<void>();
  vi.doMock("./kindTable.ts", async (original) => {
    await table.promise;
    return await original();
  });
  onTestFinished(() => void vi.doUnmock("./kindTable.ts"));
  return table;
}

const resultFor = (name: string) =>
  expect.objectContaining({ places: [expect.objectContaining({ name })] });

test("results that come before the table of kinds wait for it, and so does Enter", async () => {
  const table = lateTable();
  const app = await openApp("/#map=12/48.86/2.35", {
    position: null,
    routes: { "/api/search/brand": () => found([casino]) },
  });
  const lookup = vi.spyOn(await import("./photon.ts"), "search");
  await search("Casino");
  await waitFor(() => expect(app.asked("/api/search/brand")).toHaveLength(1));
  await waitFor(() => expect(lookup).toHaveResolvedWith(resultFor("Casino")));
  expect(screen.queryAllByRole("option")).toEqual([]);
  await press("Enter");
  await table.resolve();
  // the kind's list, not the chain's or a store
  await waitFor(() => expect(pressed("Casino")).toBe("true"));
});

test("Enter before the table arrives finds parks in Dutch", async () => {
  const table = lateTable();
  await openApp("/", { stored: { language: "nl" } });
  await fill(box("Zoek plaatsen en adressen"), "parken bij mij in de buurt");
  await press("Enter");
  await table.resolve();
  await waitFor(() => expect(pressed("Park")).toBe("true"));
});

test("a table of kinds that comes during the search: the results wait for the town it asks for", async () => {
  const table = lateTable();
  const [named, town] = [later(), later()];
  const app = await openApp("/#map=12/48.1554/9.4746", {
    position: null,
    routes: {
      "/api/search/api": (_, { searchParams }) =>
        searchParams.get("q") === "Köln" ? town.promise : named.promise,
    },
  });
  const lookup = vi.spyOn(await import("./photon.ts"), "search");
  await search("Spielplatz in Köln");
  await table.resolve();
  await waitFor(() =>
    expect(app.asked("/api/search/api").some((u) => u.searchParams.get("q") === "Köln")).toBe(true),
  );
  await named.resolve(found([place(1, "Spielplatz in Köln", "shop=toys", [6.97, 50.94])]));
  await waitFor(() => expect(lookup).toHaveResolvedWith(resultFor("Spielplatz in Köln")));
  expect(screen.queryAllByRole("option")).toEqual([]);
  const city = { type: "city", osm_key: "place", osm_value: "city" };
  await town.resolve(found([place(9, "Köln", "place=city", [6.96, 50.938], city)]));
  await option(/^Spielplatz in Köln/);
  expect(options()[0]).toMatch(/^Playground.*Near.*Köln/);
});

test("'pizza near me' looks around the user, not the map", async () => {
  // the user is in Berlin, the map in Cologne
  const app = await openApp("/#map=14/50.9413/6.9583", {
    routes: nearby([
      place(1, "Da Mario", "amenity=restaurant", [13.406, 52.521], { extra: { cuisine: "pizza" } }),
      // a geocoder that doesn't know the cuisine filter
      place(2, "Sushi Bar", "amenity=restaurant", [13.405, 52.52], { extra: { cuisine: "sushi" } }),
    ]),
  });
  await search("pizza near me");
  await click(await option(/^Pizza.*Nearby/));
  await waitFor(() => expect(names(app)).toEqual(["Da Mario"]));
  expect(pressed("Pizza")).toBe("true");
  expect(centres(app)).toEqual(new Set(["13.405000,52.520000"]));
  expect(app.map.getCenter().lat).toBeCloseTo(52.52, 1);
});

test("a cuisine is searched by name too, while the radius is still being decided", async () => {
  const restaurant = (id: number, name: string, east: number, where: object) =>
    place(id, name, "amenity=restaurant", [6.958 + east, 50.941], where);
  const cologne = { city: "Köln" };
  const radius = later();
  const app = await openApp("/#map=15/50.941/6.958", {
    position: null,
    routes: {
      "/api/search/reverse": (_, { searchParams }) =>
        searchParams.has("osm_tag") ? radius.promise : found([]),
      "/api/search/api": (_, { searchParams }) => {
        if (!searchParams.has("osm_tag")) return found([]);
        // one name's lookup failing leaves the others
        if (searchParams.get("q") === "pizza") return new Response("", { status: 503 });
        return found([
          restaurant(1, "Pizzeria duplicate", 0, cologne),
          // beyond 1 km, inside the final radius
          restaurant(2, "Pizzeria Roma", 0.05, { locality: "Kalk" }),
          restaurant(3, "Pizzeria too far", 1, cologne),
        ]);
      },
    },
  });
  await search("pizza");
  await click(await option(/^Pizza.*Nearby/));
  const words = () =>
    app
      .asked("/api/search/api")
      .flatMap(({ searchParams: q }) => (q.has("osm_tag") ? [q.get("q")] : []));
  await waitFor(() => expect(new Set(words())).toEqual(new Set(["pizza", "pizzeria"])));
  expect(names(app)).toEqual([]);
  await radius.resolve(found([restaurant(1, "Pizza Napoli", 0, cologne)]));
  await waitFor(() => expect(names(app)).toEqual(["Pizza Napoli", "Pizzeria Roma"]));
  expect(addresses(app)).toEqual([
    expect.stringMatching(/ · Köln · /),
    expect.stringMatching(/ · Kalk · /),
  ]);

  // pointing at a row marks its pin
  const marked = () =>
    ["N1", "N2"].filter((id) => app.map.getFeatureState({ source: "owm-nearby", id }).hover);
  const point = (type: "pointerover" | "pointerout", row: number) =>
    act(async () => {
      const at = app.$$(".category .list-item")[row];
      at?.dispatchEvent(new PointerEvent(type, { bubbles: true }));
      at?.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), { bubbles: true }));
    });
  await point("pointerover", 0);
  expect(marked()).toEqual(["N1"]);
  await point("pointerout", 0);
  await point("pointerover", 1);
  expect(marked()).toEqual(["N2"]);
  await point("pointerout", 1);
  expect(marked()).toEqual([]);
});

test("modifiers become filters that can be switched off, words OSM can't answer a note", async () => {
  const cafe = (id: number, name: string, extra: object) =>
    place(id, name, "amenity=cafe", [6.9583 + id / 1000, 50.9413], { extra });
  const app = await openApp("/#map=15/50.9413/6.9583", {
    position: null,
    routes: nearby([
      cafe(1, "Terrace", { opening_hours: "24/7", outdoor_seating: "yes" }),
      cafe(2, "Indoors", { opening_hours: "24/7" }),
      cafe(3, "Closed", { opening_hours: "off", outdoor_seating: "yes" }),
    ]),
  });
  await search("günstiges Café mit Terrasse jetzt geöffnet");
  await click(await option(/^Cafés.*Outdoor seating.*Open now/));
  await waitFor(() => expect(names(app)).toEqual(["Terrace"]));
  expect(pressed("Open now")).toBe("true");
  expect(pressed("Outdoor seating")).toBe("true");
  expect(app.$(".intent-note")?.textContent).toContain("Prices aren't in OpenStreetMap");
  await click(button("Outdoor seating"));
  await waitFor(() => expect(names(app)).toEqual(["Terrace", "Indoors"]));
});

test("Nearby keeps unnamed facilities distinct and labels them by kind", async () => {
  const water = (id: number) =>
    place(id, "", "amenity=drinking_water", [6.958 + id / 1000, 50.9413], { name: undefined });
  const app = await openApp("/#map=15/50.9413/6.9583", {
    position: null,
    routes: nearby([water(1), water(1), water(2)]),
  });
  await search("drinking water");
  await click(await option(/^Drinking water.*Nearby/));
  await waitFor(() => expect(names(app)).toEqual(["Drinking water", "Drinking water"]));
});

test("a kind of place without a chip lists its places too, in any of the app's languages", async () => {
  const playground = place(1, "Räuberwald", "leisure=playground", [6.959, 50.9413]);
  const url = "/#map=15/50.9413/6.9583";
  const app = await openApp(url, { position: null, routes: nearby([playground]) });
  // Polish in an English app
  await search("plac zabaw");
  await click(await option(/^Playground.*Nearby/));
  await waitFor(() => expect(names(app)).toEqual(["Räuberwald"]));
  const tags = () => app.asked("/api/search/reverse").at(-1)?.searchParams.getAll("osm_tag");
  expect(tags()).toEqual(["leisure:playground", "leisure:indoor_play"]);
  // its chip is there while it is chosen, next to the usual ones
  expect(pressed("Playground")).toBe("true");
  expect(pressed("Restaurants")).toBe("false");
  await click(button("Pharmacies"));
  await waitFor(() => expect(tags()).toContain("amenity:pharmacy"));
  expect(tags()).toContain("leisure:playground");
  await click(button("Playground"));
  await waitFor(() => expect(tags()).not.toContain("leisure:playground"));
  expect(screen.queryByRole("button", { name: "Playground" })).toBeNull();
});

test("'Köln Apotheke' looks around the town, when the rest is one and nothing has that name", async () => {
  const town = { ...{ type: "city", osm_key: "place", osm_value: "city" } };
  const koeln = place(9, "Köln", "place=city", [6.96, 50.938], town);
  const cafe = place(8, "Café Köln", "amenity=cafe", [6.97, 50.94]);
  const app = await openApp("/#map=12/48.1554/9.4746", {
    position: null,
    routes: {
      ...nearby([place(1, "Dom-Apotheke", "amenity=pharmacy", [6.961, 50.939])]),
      "/api/search/api": (_: Request, { searchParams }: URL) => {
        const q = searchParams.get("q");
        return found(q === "Köln" ? [koeln] : q === "Café Köln" ? [cafe] : []);
      },
    },
  });
  await search("Köln Apotheke");
  await click(await option(/^Pharmacies.*Near.*Köln/));
  await waitFor(() => expect(names(app)).toEqual(["Dom-Apotheke"]));
  expect(centres(app)).toEqual(new Set(["6.960000,50.938000"]));

  // a place with that very name: that one
  await search("Café Köln");
  await option(/^Café Köln/);
  expect(screen.queryByRole("option", { name: /^Cafés/ })).toBeNull();
  // the rest is no town
  await search("Müller Apotheke");
  await waitFor(() =>
    expect(app.asked("/api/search/api").some((u) => u.searchParams.get("q") === "Müller")).toBe(
      true,
    ),
  );
  expect(screen.queryByRole("option", { name: /^Pharmacies/ })).toBeNull();
});

test("the user's own label comes before the kind of place it is also the word for", async () => {
  const mine = { id: "N7", name: "Dr. Molar", lngLat: [9.478, 48.276], ownLabel: "🦷 Dentist" };
  await openApp("/#map=15/48.276/9.478", { position: null, stored: { saved: [mine] } });
  await search("dentist");
  await option(/^Dentists?.*Nearby/);
  expect(options().slice(0, 2)).toEqual([
    expect.stringContaining("Dr. Molar"),
    expect.stringMatching(/Nearby/),
  ]);
});
