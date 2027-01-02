// @vitest-environment page
import { expect, test, vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  type App,
  act,
  button,
  click,
  type FakeFeature,
  goBack,
  goForward,
  later,
  openApp,
  press,
  waitFor,
} from "../test/app.tsx";
import { askedRouter, stopsOf, straightRoutes } from "../test/router.ts";

const START: LngLat = [13.38, 52.51];
const VIA: LngLat = [13.4, 52.51];
const END: LngLat = [13.42, 52.51];
/** Beside the road between the stop and the destination. */
const SPOT: LngLat = [13.41, 52.511];
const trip = (mode: string) =>
  `/?dir=${START};${VIA};${END}&names=Origin|Via|Destination&mode=${mode}#map=12/52.51/13.4`;

const heading = () => document.querySelector(".place-card h2")?.textContent;
const names = () => new URL(location.href).searchParams.get("names");
const tap = ({ map }: App, at: LngLat, ...drawn: FakeFeature[]) =>
  act(async () => {
    map.features = drawn;
    map.pointer("click", at);
  });
/** The card's own button: the directions beside a small card have one of the same name. */
const addStop = ({ $ }: App) => $(".place-card .action.primary");
const pins = ({ $$ }: App) => $$(".marker.start, .marker.via, .marker.end").length;

test("on a phone a spot tapped with a trip planned opens over it, and can become a stop", async () => {
  const address = later<object>();
  const app = await openApp(trip("auto"), {
    mobile: true,
    routes: { ...straightRoutes(), "/api/search/reverse": () => address.promise },
  });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  const view = () => [app.map.getCenter(), app.map.getZoom()];
  const before = view();

  // Hold each tap's reverse lookup until address.resolve(). On a busy machine even the first
  // lookup can time out with the last card open and replace its pin before it becomes a stop.
  const tapSpot = () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(new AbortController().signal);
    return tap(app, SPOT);
  };
  await tapSpot();
  expect(heading()).toBe("Dropped pin");
  // the whole card, in the directions' place: the trip stays on the map, which doesn't move
  expect(app.$(".route-summary")).toBeNull();
  expect(pins(app)).toBe(3);
  expect(view()).toEqual(before);

  // closed: the trip as it was, its route still there
  await press("Escape", document.body);
  expect(names()).toBe("Origin|Via|Destination");
  expect(app.$(".route-summary")).not.toBeNull();
  await tapSpot();
  await goBack();
  expect(app.$(".route-summary")).not.toBeNull();

  // added where it comes along the route, before its address is known
  await tapSpot();
  await click(addStop(app));
  await waitFor(async () =>
    expect(stopsOf((await askedRouter(app)).at(-1))).toEqual([START, VIA, SPOT, END]),
  );
  await address.resolve({
    features: [
      {
        geometry: { coordinates: SPOT },
        properties: { osm_type: "N", osm_id: 1, osm_key: "amenity", osm_value: "cafe", name: "X" },
      },
    ],
  });
  await waitFor(() => expect(names()).toBe("Origin|Via|X|Destination"));
});

test("Forward from a card over the trip goes to the directions asked for there", async () => {
  const app = await openApp(trip("auto"), { routes: straightRoutes() });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  await tap(app, SPOT);
  await click(button("Details"));
  await waitFor(() => expect(app.$(".trip-card")).toBeNull());
  // (the search bar has one of the same name)
  await click(app.$$(".place-card button").find((b) => b.textContent === "Directions"));
  const there = new URL(location.href).searchParams.get("dir");
  expect(there).toBe(";13.410000,52.511000");
  await goBack();
  expect(heading()).toBe("Dropped pin");
  await goForward();
  expect(new URL(location.href).searchParams.get("dir")).toBe(there);
});

test("on a phone a card opened again by Forward doesn't bring back the trip of then", async () => {
  const app = await openApp(trip("auto"), { mobile: true, routes: straightRoutes() });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  await tap(app, SPOT);
  await goBack();
  await click(button("Swap start and destination"));
  await goForward();
  expect(heading()).toBe("Dropped pin");
  await goBack();
  expect(names()).toBe("Destination|Via|Origin");
});

test("a town's name tapped with a trip planned opens over it, also while it is looked up", async () => {
  const search = later<object>();
  const app = await openApp(trip("auto"), {
    routes: { ...straightRoutes(), "/api/search/api": () => search.promise },
  });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  await tap(app, SPOT, {
    layer: { id: "places_locality" },
    geometry: { type: "Point", coordinates: SPOT },
    properties: { name: "Mitte", kind: "locality" },
  });
  expect(heading()).toBe("Mitte");
  expect(pins(app)).toBe(3);
  await search.resolve({ features: [] });
  await waitFor(() => expect(addStop(app)).not.toBeNull());
  await press("Escape", document.body);
  expect(names()).toBe("Origin|Via|Destination");
});

test("on a phone Back returns to the trip from a tapped house, and from places around a tapped spot", async () => {
  const [w, s, e, n] = [13.4099, 52.5109, 13.4101, 52.5111];
  const house = {
    geometry: { coordinates: SPOT },
    properties: {
      ...{ osm_type: "W", osm_id: 7, osm_key: "building", osm_value: "house", type: "house" },
      ...{ street: "Weg", housenumber: "7" },
    },
  };
  const address = later<object>();
  const app = await openApp(trip("auto"), {
    mobile: true,
    routes: { ...straightRoutes(), "/api/search/reverse": () => address.promise },
  });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  // Zoomed in and tapped in one step: the trip fits the map to itself once more when its sheet has
  // its size (`useTripRefit`), and between the two that zooms out to where a tap means no house.
  await act(async () => {
    app.map.jumpTo({ center: SPOT, zoom: 17 });
    await tap(app, SPOT, {
      layer: { id: "buildings" },
      // biome-ignore format: a ring
      geometry: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
      properties: { kind: "building" },
    });
  });
  // (the card is there before the answer, however slow the machine)
  expect(heading()).toBe("Dropped pin");
  await address.resolve({ features: [house] });
  await waitFor(() => expect(heading()).toBe("Weg 7"));
  await goBack();
  expect(app.$(".route-summary")).not.toBeNull();

  await tap(app, SPOT);
  await click(app.$(".search-chips .chip-button"));
  await waitFor(() => expect(heading()).toBeUndefined());
  await click(button("Back"));
  await waitFor(() => expect(heading()).toBe("Dropped pin"));
  await click(button("Back"));
  expect(names()).toBe("Origin|Via|Destination");
});

test("public transport takes no stops: a spot's card doesn't offer it", async () => {
  const app = await openApp(trip("transit"), { routes: straightRoutes() });
  await waitFor(() => expect(app.$(".directions")).not.toBeNull());
  await tap(app, SPOT);
  expect(heading()).toBe("Dropped pin");
  expect(addStop(app)).toBeNull();
});

const OTHER: LngLat = [13.39, 52.511];

test("on a big screen a tapped spot opens beside the directions, and can become a stop", async () => {
  const app = await openApp(trip("auto"), { routes: straightRoutes() });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  const url = location.search;
  await tap(app, SPOT);
  expect(app.$(".trip-card h2")?.textContent).toBe("Dropped pin");
  expect(app.$(".route-summary")).not.toBeNull();
  expect(pins(app)).toBe(3);
  // the page is still the trip's
  expect(location.search).toBe(url);

  // one page in the history, however many places were looked at
  await tap(app, OTHER);
  await goBack();
  expect(app.$(".trip-card")).toBeNull();
  expect(app.$(".route-summary")).not.toBeNull();

  await tap(app, SPOT);
  await click(addStop(app));
  await waitFor(async () =>
    expect(stopsOf((await askedRouter(app)).at(-1))).toEqual([START, VIA, SPOT, END]),
  );
  expect(app.$(".trip-card")).toBeNull();
});

test("closing the small card keeps what was changed in the directions beside it", async () => {
  const app = await openApp(trip("auto"), { routes: straightRoutes() });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  for (const [close, order] of [
    [() => press("Escape", document.body), "Destination|Via|Origin"],
    [() => click(app.$(".trip-card .icon-button")), "Origin|Via|Destination"],
    [goBack, "Destination|Via|Origin"],
  ] as const) {
    await tap(app, SPOT);
    await click(button("Swap start and destination"));
    expect(app.$(".trip-card")).not.toBeNull();
    await close();
    await waitFor(() => expect(app.$(".trip-card")).toBeNull());
    expect(names()).toBe(order);
  }
});

test("Details opens the whole card, and Back the small one and the directions again", async () => {
  const app = await openApp(trip("auto"), { routes: straightRoutes() });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  await tap(app, SPOT);
  await click(button("Details"));
  await waitFor(() => expect(heading()).toBe("Dropped pin"));
  expect(app.$(".trip-card")).toBeNull();
  expect(app.$(".route-summary")).toBeNull();
  await click(button("Back"));
  await waitFor(() => expect(app.$(".trip-card")).not.toBeNull());
  expect(app.$(".route-summary")).not.toBeNull();
  await press("Escape", document.body);
  await waitFor(() => expect(app.$(".trip-card")).toBeNull());
  expect(names()).toBe("Origin|Via|Destination");

  // another place tapped from the whole card: the small one again
  await tap(app, SPOT);
  await click(button("Details"));
  await tap(app, OTHER);
  expect(app.$(".trip-card")).not.toBeNull();
  expect(app.$(".route-summary")).not.toBeNull();

  // back through all of them the trip stays as it was changed beside the last one
  await click(button("Swap start and destination"));
  for (const small of [false, true, false]) {
    await goBack();
    await waitFor(() => expect(!!app.$(".trip-card")).toBe(small));
  }
  expect(app.$(".route-summary")).not.toBeNull();
  expect(names()).toBe("Destination|Via|Origin");
});
