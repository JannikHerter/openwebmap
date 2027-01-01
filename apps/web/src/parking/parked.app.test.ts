// @vitest-environment page
import { expect, test } from "vitest";
import {
  type App,
  act,
  button,
  click,
  fill,
  goBack,
  openApp,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import { askedRouter, stopsOf, straightRoutes } from "../test/router.ts";
import type { ParkingSpot } from "../ui/HomePanel.tsx";

/** The parked car, set by hand: where from, what its card changes, and the way back to it. */

const HERE: [number, number] = [6.131898, 49.6116];
const SPOT: [number, number] = [6.9583, 50.9413];
const NOON = "2026-03-10T12:00:00Z";
const PARKED = { lngLat: SPOT, at: "2026-03-10T11:30:00Z" };

const remembered = (): ParkingSpot | null =>
  JSON.parse(localStorage.getItem("owm:parking") ?? "null");
const card = () => screen.getByRole("article", { name: "Parked car" });
const inCard = (name: string | RegExp) => within(card()).getByRole("button", { name });
const tap = ({ map }: App, at: [number, number], type = "click") =>
  act(async () => map.pointer(type, at));
const openCard = (spot: object = {}, options = {}) =>
  openApp("/?parked=1", {
    now: NOON,
    timeZone: "UTC",
    stored: { parking: { ...PARKED, ...spot } },
    ...options,
  });

test("'I parked here' at the blue dot remembers the car, and sends its spot nowhere", async () => {
  const app = await openApp("/#map=15/49.6116/6.1319", { now: NOON, position: HERE });
  await click(button("Show my location"));
  await click(await screen.findByRole("button", { name: "Your location" }));
  const before = app.requests.length;
  await click(button("I parked here"));
  await waitFor(() => expect(card().textContent).toContain("Parked at"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(remembered()).toEqual({ lngLat: HERE, at: expect.stringContaining("2026-03-10T12:0") });
  // not in the address, which a reload would send to the server
  expect(location.search).toBe("?parked=1");
  await tick(2000);
  const sent = app.requests.slice(before).map((r) => r.url);
  expect(sent.filter((url) => /6\.13|49\.61|media|reviews|weather/.test(url))).toEqual([]);
  // nor among the recent places
  expect(localStorage.getItem("owm:recent") ?? "").not.toContain("Parked car");
});

test("a spot on the map can be where the car is, from its menu and from a dropped pin", async () => {
  const app = await openApp("/#map=15/50.94/6.95", { now: NOON });
  await tap(app, SPOT, "contextmenu");
  await click(button("I parked here"));
  await waitFor(() => expect(remembered()?.lngLat).toEqual(SPOT));
  await fill(await screen.findByLabelText("Note"), "Level 3");
  await goBack();

  await tap(app, HERE, "contextmenu");
  await click(button("What's here?"));
  await click(await screen.findByRole("button", { name: "I parked here" }));
  // another spot: the last one's note doesn't belong to it
  await waitFor(() =>
    expect(remembered()).toEqual({ lngLat: HERE, at: expect.stringContaining("2026-03-10T12") }),
  );
});

test("the car moves to a tap, a dragged pin or the position, only while 'Move' is on", async () => {
  const app = await openCard({ note: "Row F" }, { position: null });
  await waitFor(() => card());
  await click(inCard("Move"));
  await tap(app, [6.96, 50.942]);
  expect(remembered()).toEqual({ ...PARKED, lngLat: [6.96, 50.942], note: "Row F" });

  // biome-ignore lint/suspicious/noExplicitAny: the stub's marker, to drag it
  const pin = () => (app.$(".marker.pin") as any).marker;
  await waitFor(() => expect(pin().getLngLat().lng).toBe(6.96));
  await click(inCard("Use my position"));
  const dragged = pin();
  await act(async () => {
    dragged.setLngLat([6.961, 50.943]).fire("dragstart");
  });
  await app.device.move(HERE);
  // Replacing the marker before the finger lifts would lose the rest of the drag.
  expect(dragged.getElement().isConnected).toBe(true);
  await act(async () => {
    dragged.fire("dragend");
  });
  expect(remembered()?.lngLat).toEqual([6.961, 50.943]);

  await click(inCard("Use my position"));
  await waitFor(() => expect(remembered()?.lngLat).toEqual(HERE));
  await click(inCard("Done"));
  expect(pin().isDraggable()).toBe(false);
  // a tap is a tap on the map again
  await tap(app, SPOT);
  expect(remembered()?.lngLat).toEqual(HERE);
});

test("a tap while waiting for GPS sets the spot to walk back to", async () => {
  const ticket = { note: "Level 3", until: "2026-03-10T14:00:00Z" };
  const app = await openCard(ticket, { mobile: true, position: null, routes: straightRoutes() });
  await waitFor(() => card());
  await click(inCard("Move"));
  await click(inCard("Use my position"));
  await act(async () => void app.map.setZoom(18));
  const chosen: [number, number] = [6.9586, 50.9414];
  await tap(app, chosen);
  expect(remembered()?.lngLat).toEqual(chosen);

  // The phone finally gets a fix a street away, outside the visible map.
  const center = app.map.getCenter().toArray();
  await app.device.move([6.9601, 50.9413], { accuracy: 150 });
  expect(remembered()).toEqual({ ...PARKED, ...ticket, lngLat: chosen });
  expect(app.map.getCenter().toArray()).toEqual(center);
  await click(inCard("Done"));

  const from: [number, number] = [6.954, 50.9413];
  await app.device.move(from);
  await click(inCard("Walk back"));
  await waitFor(async () => {
    const [asked] = await askedRouter(app);
    expect(stopsOf(asked)).toEqual([from, chosen]);
  });
});

test("Done cancels a pending position even if Move is opened again", async () => {
  const app = await openCard({}, { position: null });
  await waitFor(() => card());
  await click(inCard("Move"));
  await click(inCard("Use my position"));
  await click(inCard("Done"));
  await click(inCard("Move"));
  await app.device.move(HERE);
  expect(remembered()).toEqual(PARKED);
});

test("without a position the car stays where it is", async () => {
  await openCard({}, { position: "denied" });
  await waitFor(() => card());
  await click(inCard("Move"));
  await click(inCard("Use my position"));
  await waitFor(() => expect(within(card()).getByRole("status").textContent).not.toMatch(/^Tap/));
  expect(remembered()?.lngLat).toEqual(SPOT);
});

test("the end of the parking time counts down, and the card says that it can't remind", async () => {
  await openCard();
  await waitFor(() => card());
  expect(card().textContent).toContain("This web page can’t remind you");
  await click(inCard("in 1 h"));
  expect(remembered()?.until).toContain("2026-03-10T13:00:0");
  expect(card().textContent).toContain("1 h left");
  await tick(30 * 60_000);
  expect(card().textContent).toContain("30 min left");
  await tick(31 * 60_000);
  expect(card().textContent).toMatch(/Parking ended at/);
  await click(inCard("Remove the end time"));
  expect(remembered()).toEqual(PARKED);
  await click(inCard("Forget parking spot"));
  expect(remembered()).toBeNull();
  expect(screen.queryByRole("article")).toBeNull();
});

test("the note and the end show on the home screen", async () => {
  const app = await openApp("/", {
    now: NOON,
    timeZone: "UTC",
    stored: { parking: { ...PARKED, note: "Level 3, row F", until: "2026-03-10T14:00:00Z" } },
  });
  await waitFor(() => expect(app.$(".parked-car")?.textContent).toContain("Level 3, row F"));
  expect(app.$(".parked-car")?.textContent).toMatch(/Parked at .*11:30.* until .*(14:00|2:00)/);
});

test("the car's marker on the map opens its card", async () => {
  const app = await openApp("/", { now: NOON, stored: { parking: PARKED } });
  await waitFor(() => expect(app.$(".parked-car-marker")).not.toBeNull());
  await click(app.$(".parked-car-marker"));
  await waitFor(() => card());
  // the pin stands there now
  expect(app.$(".parked-car-marker")).toBeNull();
});

test("'Walk back' asks for a way on foot from the position to the car", async () => {
  const app = await openCard({}, { position: HERE, routes: straightRoutes() });
  await waitFor(() => card());
  await click(inCard("Walk back"));
  await waitFor(async () => {
    const [asked] = await askedRouter(app);
    expect(asked.costing).toBe("pedestrian");
    expect(stopsOf(asked)).toEqual([HERE, SPOT]);
  });
});

test("parked while a trip is planned: the trip stays, also when the car is forgotten", async () => {
  const app = await openApp("/?dir=6.95,50.94;6.97,50.94&names=A|B&mode=auto#map=14/50.94/6.96", {
    now: NOON,
    routes: straightRoutes(),
  });
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  await tap(app, SPOT, "contextmenu");
  await click(button("I parked here"));
  // the small card beside the directions, and the car's own card behind "Details"
  await waitFor(() => expect(app.$(".trip-card h2")?.textContent).toBe("Parked car"));
  expect(location.search).not.toContain("6.9583");
  await click(inCard("Details"));
  await click(await screen.findByRole("button", { name: "Move" }));
  await tap(app, HERE);
  // Back: the small card again, where the car is now
  await goBack();
  await waitFor(() => expect(app.$(".trip-card")).not.toBeNull());
  // biome-ignore lint/suspicious/noExplicitAny: the stub's marker
  const pin = () => (app.$(".marker.over-trip") as any).marker.getLngLat();
  await waitFor(() => expect(pin().lng).toBe(HERE[0]));
  await click(inCard("Details"));
  await click(await screen.findByRole("button", { name: "Forget parking spot" }));
  expect(remembered()).toBeNull();
  expect(screen.queryByRole("article", { name: "Parked car" })).toBeNull();
  expect(app.$(".route-summary")).not.toBeNull();
});

test("a link to the parked car on a device without one opens the start screen", async () => {
  const app = await openApp("/?parked=1");
  expect(app.$(".home-panel")).not.toBeNull();
});
