// @vitest-environment page
import { expect, test, vi } from "vitest";
import {
  type App,
  act,
  button,
  click,
  type FakeFeature,
  goBack,
  later,
  openApp,
  press,
  tick,
  waitFor,
} from "../test/app.tsx";

/** What a tap on the drawn map does. That a tap hits what is drawn: e2e/smoke.e2e.ts. */
const tap = ({ map }: App, at: [number, number], ...drawn: FakeFeature[]) =>
  act(async () => {
    map.features = drawn;
    map.pointer("click", at);
  });

const heading = () => document.querySelector(".place-card h2")?.textContent;
const saved = (): { id: string }[] => JSON.parse(localStorage.getItem("owm:saved") ?? "[]");

const CAFE: [number, number] = [6.9575, 50.9411];
const cafe: FakeFeature = {
  layer: { id: "pois" },
  geometry: { type: "Point", coordinates: CAFE },
  properties: { kind: "cafe", name: "Café Reichard" },
};
const indexed = {
  features: [
    {
      geometry: { coordinates: CAFE },
      properties: {
        ...{ osm_type: "N", osm_id: 42, osm_key: "amenity", osm_value: "cafe", type: "house" },
        ...{ name: "Café Reichard", street: "Unter Fettenhennen", housenumber: "11" },
        extra: { website: "https://cafe.example" },
      },
    },
  ],
};
const NOTHING = { features: [] };

test("a tapped POI opens its card at once, and the search adds its details", async () => {
  const search = later();
  const app = await openApp("/#map=18/50.9411/6.9575", {
    routes: { "/api/search/api": () => search.promise },
  });
  await tap(app, CAFE, cafe);
  expect(heading()).toBe("Café Reichard");
  expect(app.$(".place-card a[href='https://cafe.example']")).toBeNull();
  await search.resolve(indexed);
  await waitFor(() => expect(app.$(".place-card a[href^='https://cafe.example']")).not.toBeNull());
  expect(app.$(".place-card")?.textContent).toContain("Unter Fettenhennen 11");
  // the same place: one step back
  await goBack();
  expect(app.$(".home-panel")).not.toBeNull();
});

test("a map label the index doesn't know asks for its photos as soon as the search has answered, and at once when saved", async () => {
  const search = later();
  const MEDIA = "/api/places/v1/media";
  const app = await openApp("/#map=18/50.9411/6.9575", {
    now: "2026-03-10T12:00:00Z",
    routes: { "/api/search/api": () => search.promise, [MEDIA]: { photos: [] } },
  });
  await tap(app, CAFE, cafe);
  expect(heading()).toBe("Café Reichard");
  // No throwaway request while tags could still arrive (up to 800 ms).
  await tick(500);
  expect(app.asked("/api/search/api").length).toBeGreaterThan(0);
  expect(app.asked(MEDIA)).toEqual([]);
  await search.resolve(NOTHING);
  expect(app.asked(MEDIA).length).toBeGreaterThan(0);
  // saved, and opened again from the list: nothing looks its tags up, nothing to wait for
  await click(button("Save"));
  await press("Escape", document.body);
  const before = app.asked(MEDIA).length;
  await click(app.$(".home .place-list .list-item"));
  expect(heading()).toBe("Café Reichard");
  expect(app.asked(MEDIA).length).toBeGreaterThan(before);
});

test("a POI saved while search can't answer keeps its star, and becomes the place once it can", async () => {
  let offline = true;
  const app = await openApp("/#map=18/50.9411/6.9575", {
    routes: {
      "/api/search/api": () => (offline ? new Response("", { status: 503 }) : indexed),
    },
  });
  const star = () => app.$(".place-actions .active svg")?.getAttribute("fill");
  await tap(app, CAFE, cafe);
  expect(star()).toBeUndefined();
  await click(button("Save"));
  expect(star()).toBe("currentColor");
  expect(saved().map((p) => p.id.split(":")[0])).toEqual(["poi"]);
  // tapped again, still offline: the saved one, its star filled at once
  await press("Escape", document.body);
  expect(app.$(".place-card")).toBeNull();
  await tap(app, CAFE, cafe);
  expect(star()).toBe("currentColor");
  // online again: the bookmark becomes the place of the index, one entry, star still filled
  // (its own icon is on the map now, over the label)
  offline = false;
  await press("Escape", document.body);
  const [drawn] = app.map.data("owm-saved");
  await tap(app, CAFE, { ...drawn, layer: { id: "owm-saved" } });
  await waitFor(() => expect(saved().map((p) => p.id)).toEqual(["N42"]));
  expect(star()).toBe("currentColor");
});

test("a tap on a house is that house, a tap beside it a dropped pin", async () => {
  const app = await openApp("/#map=19/48.23302/9.40127", {
    routes: {
      "/api/search/reverse": {
        features: [
          {
            geometry: { coordinates: [9.40128, 48.23303] },
            properties: {
              ...{ osm_type: "W", osm_id: 7, osm_key: "building", osm_value: "house" },
              ...{ type: "house", street: "Kettenacker Straße", housenumber: "34" },
              ...{ city: "Pfronstetten", countrycode: "DE" },
            },
          },
        ],
      },
    },
  });
  const [w, s, e, n] = [9.4011, 48.2329, 9.4014, 48.2331];
  await tap(app, [9.40127, 48.23302], {
    layer: { id: "buildings" },
    // biome-ignore format: a ring
    geometry: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
    properties: { kind: "building" },
  });
  await waitFor(() => expect(heading()).toBe("Kettenacker Straße 34"));
  expect(app.$(".place-card")?.textContent).toContain("House");
  // the yard east of it (some 10 m): a pin, said to be near that house
  await press("Escape", document.body);
  expect(app.$(".place-card")).toBeNull();
  await tap(app, [9.40145, 48.23302]);
  expect(heading()).toBe("Dropped pin");
  await waitFor(() =>
    expect(app.$(".place-card")?.textContent).toContain("Near Kettenacker Straße 34"),
  );
});

test("a second pin at the same spot keeps its address when the first lookup times out", async () => {
  const first = new AbortController();
  const pending = later();
  let retry = false;
  const app = await openApp("/#map=18/50.9411/6.9575", {
    routes: { "/api/search/reverse": () => (retry ? indexed : pending.promise) },
  });
  // Enter on the map can drop a pin at the same centre again.
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(first.signal);
  await tap(app, CAFE);
  await press("Escape", document.body);
  retry = true;
  await tap(app, CAFE);
  const card = () => app.$(".place-card")?.textContent;
  expect(card()).toContain("Near Café Reichard");
  await act(async () => first.abort());
  expect(card()).toContain("Near Café Reichard");
});

// a town's name on the map, which has another one in English
const COLOGNE: [number, number] = [6.96, 50.94];
const cologne: FakeFeature = {
  layer: { id: "places_locality" },
  geometry: { type: "Point", coordinates: COLOGNE },
  properties: { name: "Köln", "name:en": "Cologne", kind: "locality", kind_detail: "city" },
};
const found = {
  features: [
    {
      geometry: { coordinates: COLOGNE },
      properties: {
        ...{ osm_type: "R", osm_id: 62578, osm_key: "place", osm_value: "city" },
        ...{ name: "Found Town", type: "city" },
      },
    },
  ],
};
const PLACE = "/?place=6.958100,50.941300&name=Testplatz#map=9/50.9413/6.9581";
const preview = () => document.querySelector(".place-card[aria-busy=true] h2")?.textContent;

test("Back while a tapped town is looked up closes its preview and stays on the page", async () => {
  const app = await openApp(PLACE, { routes: { "/api/search/api": () => later().promise } });
  await tap(app, COLOGNE, cologne);
  expect(preview()).toBe("Cologne");
  // asked for by its name where it is, shown by the one on the map
  expect(app.asked("/api/search/api")[0]?.searchParams.get("q")).toBe("Köln");
  await goBack();
  expect(preview()).toBeUndefined();
  expect(heading()).toBe("Testplatz");
  expect(new URLSearchParams(location.search).get("name")).toBe("Testplatz");
});

test("closing a town's preview returns to the page before, a re-tap still finds the town", async () => {
  const search = later();
  const app = await openApp(PLACE, { routes: { "/api/search/api": () => search.promise } });
  const entries = history.length;
  await tap(app, COLOGNE, cologne);
  expect(preview()).toBe("Cologne");
  // the map moved meanwhile stays where it is
  await act(async () => app.map.jumpTo({ center: [6.9, 50.9], zoom: 9 }));
  await act(async () => {
    const popped = new Promise((done) => addEventListener("popstate", done, { once: true }));
    button("Back").click();
    await popped;
  });
  expect(heading()).toBe("Testplatz");
  expect(location.href).toMatch(/name=Testplatz.*#map=9\/50\.9\/6\.9$/);

  // double-click: the second click dismisses the first one's preview and taps the label again
  await tap(app, COLOGNE, cologne);
  await tap(app, COLOGNE, cologne);
  expect(preview()).toBe("Cologne");
  await search.resolve(found);
  expect(heading()).toBe("Found Town");
  expect(preview()).toBeUndefined();
  // one entry for the town, right after the card's
  expect(history.length).toBe(entries + 1);
  await goBack();
  expect(heading()).toBe("Testplatz");
});

test("a town the search can't find keeps the name the map shows", async () => {
  const app = await openApp("/#map=9/50.9413/6.9581");
  await tap(app, COLOGNE, cologne);
  await waitFor(() => expect(app.$(".place-actions")).not.toBeNull());
  expect(heading()).toBe("Cologne");
});
