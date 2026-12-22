// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { act, button, click, later, openApp, screen, tick } from "../test/app.tsx";

/** The pin of a place stays in view when the sheet grows over it, unless the user looks elsewhere. */

const PIN: [number, number] = [4.88504, 52.359843];
const MUSEUM = `/?place=${PIN}&name=Rijksmuseum&osm=w29989787&cat=tourism%3Dmuseum`;
const FLOOR_0 = [4.884, 52.3604];
const shop = (id: number, level: string, coordinates: number[]) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates },
  properties: {
    osm_type: "N",
    osm_id: id,
    osm_key: "shop",
    osm_value: "gift",
    name: `Shop ${id}`,
    extra: { level },
  },
});
const INSIDE = {
  type: "FeatureCollection",
  features: [1, 2, 3, 4, 5].map((id) => shop(id, "0", FLOOR_0)),
  venue: {
    osm: "W29989787",
    name: "Rijksmuseum",
    bbox: [4.8834, 52.3589, 4.8866, 52.3608],
    parts: 1,
  },
};

/** The museum's card on a phone, the camera at rest on its pin; moves take their time from now. */
async function openMuseum() {
  const { map } = await openApp(MUSEUM, {
    now: "2026-03-10T12:00:00Z",
    mobile: true,
    routes: { "/api/search/inside": INSIDE },
  });
  await screen.findByRole("heading", { name: "At this place" });
  await tick(1000);
  // a small map: what is a street away is out of view
  map.width = 412;
  map.height = 300;
  map.animates = true;
  map.moves = [];
  return map;
}
/** No layout here, so no sheet that grows: a new window size has the app look at it again. */
const sheetGrows = () => act(async () => void window.dispatchEvent(new Event("resize")));
const drag = { originalEvent: new MouseEvent("mousemove") };
const fix = { geolocateSource: true };
const ELSEWHERE: [number, number] = [4.95, 52.37];

test("a floor asked for while the sheet grows stays in the middle", async () => {
  const map = await openMuseum();
  await click(button("View all (5)"));
  await sheetGrows();
  await tick(69);
  await click(button("Floor plan"));
  await tick(2000);
  expect(map.getCenter().toArray()).toEqual(FLOOR_0);
  expect(map.moves).toHaveLength(1);
});

test("the map stays where the user moved it while the sheet grew", async () => {
  const map = await openMuseum();
  // over before the pin is looked for
  await sheetGrows();
  await act(async () => void map.easeTo({ center: ELSEWHERE, duration: 100 }, drag));
  await tick(2000);
  expect(map.getCenter().toArray()).toEqual(ELSEWHERE);
  // begun before the sheet grew
  await act(async () => void map.easeTo({ center: FLOOR_0, zoom: 19, duration: 800 }, drag));
  await sheetGrows();
  await tick(2000);
  expect(map.getCenter().toArray()).toEqual(FLOOR_0);
  // "Center on my location"
  await act(async () => void map.flyTo({ center: ELSEWHERE, duration: 800 }, fix));
  await sheetGrows();
  await tick(2000);
  expect(map.getCenter().toArray()).toEqual(ELSEWHERE);
});

test("a hidden pin comes back when the map rests, and after the app's own flight", async () => {
  const map = await openMuseum();
  // the user's move was over before the sheet grew; the window's new size is no move
  await act(async () => void map.easeTo({ center: ELSEWHERE, duration: 100 }, drag));
  await tick(200);
  await sheetGrows();
  await act(async () => void map.resize());
  await tick(150);
  expect(map.moves).toHaveLength(2);
  // the sheet grows again on the way: this move ends first
  await sheetGrows();
  await tick(2000);
  expect(map.moves).toHaveLength(2);
  expect(map.getCenter().toArray()).toEqual(PIN);
});

test("a pin comes back while the map follows the position", async () => {
  const map = await openMuseum();
  await act(async () => void map.flyTo({ center: ELSEWHERE, duration: 100 }, fix));
  await tick(200);
  await sheetGrows();
  await act(async () => void map.flyTo({ center: [4.951, 52.37], duration: 100 }, fix));
  await tick(2000);
  expect(map.getCenter().toArray()).toEqual(PIN);

  // it follows on through the flight to a place
  await act(async () => void map.flyTo({ center: ELSEWHERE, duration: 100 }, fix));
  await tick(200);
  await click(button(/^Shop 1/));
  await sheetGrows();
  await tick(400);
  await act(async () => void map.flyTo({ center: [4.951, 52.37], duration: 100 }, fix));
  await tick(2000);
  expect(map.getCenter().toArray()).toEqual(FLOOR_0);
});

test("a drag wins while a tapped place is looked up", async () => {
  const found = later();
  const { map } = await openApp("/#map=16/52.36/4.885", {
    now: "2026-03-10T12:00:00Z",
    mobile: true,
    routes: { "/api/search/api": () => found.promise },
  });
  await tick(1000);
  map.width = 412;
  map.height = 300;
  map.animates = true;
  const at: [number, number] = [4.885, 52.36];
  map.features = [
    {
      layer: { id: "pois" },
      geometry: { type: "Point", coordinates: at },
      properties: { name: "Shop 1", kind: "gift" },
    },
  ];
  await act(async () => map.pointer("click", at));
  await tick(1000);
  // the pin under the sheet, but not out of view
  const under: [number, number] = [4.885, 52.3612];
  await act(async () => void map.easeTo({ center: under, duration: 800 }, drag));
  await sheetGrows();
  await found.resolve({ features: [shop(1, "0", at)] });
  await tick(2000);
  expect(new URLSearchParams(location.search).get("osm")).toBe("n1");
  expect(map.getCenter().toArray()).toEqual(under);
});
