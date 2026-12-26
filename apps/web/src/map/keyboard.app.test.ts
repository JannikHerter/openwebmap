// @vitest-environment page
import { expect, test } from "vitest";
import {
  act,
  box,
  button,
  click,
  fill,
  later,
  openApp,
  option,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { noPath, stopsOf, straightRoutes, straightTrip } from "../test/router.ts";

/** What is chosen while a phone's keyboard makes the page short is in view once it has closed. */

const HANNOVER = {
  type: "Feature",
  geometry: { type: "Point", coordinates: [9.7385, 52.3745] },
  properties: {
    ...{ osm_type: "R", osm_id: 59418, osm_key: "place", osm_value: "city", type: "city" },
    ...{ name: "Hannover", countrycode: "DE", extent: [9.6044, 52.4543, 9.9186, 52.3051] },
  },
};
const SEARCH = { "/api/search/*": { type: "FeatureCollection", features: [HANNOVER] } };

type Map = Awaited<ReturnType<typeof openApp>>["map"];
/** The keyboard opens or closes: the page's height changes, and the map's with it. */
const pageHeight = (map: Map, height: number) =>
  act(async () => {
    map.width = 342;
    map.height = height;
    map.resize();
  });
const fits = (map: Map) => map.moves.filter((m) => m.kind === "fitBounds").length;

/** Hannover's card, chosen on a map of this height; moves take their time. */
async function chooseHannover(height: number) {
  const { map } = await openApp("/", {
    now: "2026-03-10T12:00:00Z",
    mobile: true,
    routes: SEARCH,
  });
  await tick(1000);
  map.animates = true;
  await pageHeight(map, height);
  await fill(box("Search places and addresses"), "hannover");
  await click(await option(/^Hannover/));
  await waitFor(() => expect(fits(map)).toBe(1));
  return map;
}

test("a town chosen with the keyboard open is as large as without", async () => {
  const tall = await chooseHannover(662);
  await tick(2000);
  const zoom = tall.getZoom();

  // the keyboard closes in two steps, during the flight
  const map = await chooseHannover(150);
  await pageHeight(map, 400);
  await pageHeight(map, 662);
  await tick(2000);
  expect(map.getZoom()).toBe(zoom);
  expect(fits(map)).toBe(3);

  // it opens again for another search, which is given up: the town stays as it is
  await pageHeight(map, 150);
  await pageHeight(map, 662);
  await tick(2000);
  expect(fits(map)).toBe(3);
});

test("bringing the pin back doesn't end the wait for the keyboard", async () => {
  const map = await chooseHannover(150);
  await tick(2000);
  // the fit left the pin under the sheet
  map.jumpTo({ center: [13.4, 52.5], zoom: 6 });
  await act(async () => void window.dispatchEvent(new Event("resize")));
  await tick(2000);
  expect(map.moves.at(-1)?.kind).toBe("easeTo");
  await pageHeight(map, 662);
  await tick(2000);
  expect(fits(map)).toBe(2);
});

test("a map moved before the keyboard has closed keeps its zoom", async () => {
  const map = await chooseHannover(150);
  await act(async () => void map.easeTo({ zoom: 13, duration: 100 }));
  await tick(200);
  await pageHeight(map, 662);
  await tick(2000);
  expect(map.getZoom()).toBe(13);
  expect(fits(map)).toBe(1);
});

test("the ends of a trip without a route are fitted again, not the route before", async () => {
  const answer = later();
  let changed = false;
  const { map } = await openApp("/?dir=9.73,52.37;13.4,52.52&names=Hannover|Berlin&mode=auto", {
    now: "2026-03-10T12:00:00Z",
    mobile: true,
    routes: straightRoutes((body) =>
      changed
        ? answer.promise
        : body.exclude_locations
          ? noPath()
          : { trip: straightTrip(stopsOf(body)) },
    ),
  });
  await waitFor(() => expect(fits(map)).toBeGreaterThan(0));
  await pageHeight(map, 150);
  await tick(1000);
  changed = true;
  await click(button("Swap start and destination"));
  map.moves = [];
  await answer.resolve(noPath());
  await screen.findByText("No route found.");
  await waitFor(() => expect(fits(map)).toBe(1));
  await pageHeight(map, 662);
  await act(async () => void window.dispatchEvent(new Event("resize")));
  await tick(1000);
  // (the route's own fit would come after these)
  expect(fits(map)).toBe(2);
});
