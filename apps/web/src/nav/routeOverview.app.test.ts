// @vitest-environment happy-dom
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { act, button, click, openApp, screen, waitFor } from "../test/app.tsx";
import { askedRouter, noPath, stopsOf, straightRoutes, straightTrip } from "../test/router.ts";

const CORNER: LngLat = [6.97, 50.94];
const END: LngLat = [6.97, 50.95];

/** Partway along the first of two segments, so the fit can't use a whole segment. */
async function drive() {
  const app = await openApp("/?dir=6.78,50.94;6.97,50.95&names=Origin|Destination&mode=auto", {
    position: null,
    routes: straightRoutes({ lines: [[[6.78, 50.94], CORNER, END]] }),
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await app.device.move([6.94, 50.94]);
  await waitFor(() => expect(app.$(".nav-distance")).not.toBeNull());
  return app;
}

test("the overview fits only the way ahead, and Re-centre follows the latest position", async () => {
  const { $, map, device } = await drive();
  // the driving style hides road names and numbers, which an overview needs
  const roadNames = () => map.getLayoutProperty("roads_labels_major", "visibility");
  await waitFor(() => expect(roadNames()).toBe("none"));
  await click(button("Show remaining route"));
  const fit = map.moves.findLast((move) => move.kind === "fitBounds")?.options;
  expect(fit).toMatchObject({ bearing: 0, pitch: 0 });
  const [west, south, east, north] = fit.bounds.flat();
  expect(west).toBeCloseTo(6.94, 4);
  expect([south, east, north]).toEqual([50.94, 6.97, 50.95]);

  await waitFor(() => expect(roadNames()).not.toBe("none"));
  // the whole trip's time would contradict the trip bar; the alternatives keep theirs
  expect(map.getLayoutProperty("owm-route-time", "visibility")).toBe("visible");
  expect(map.getFilter("owm-route-time")).toEqual([
    "all",
    ["has", "label"],
    ["!", ["get", "selected"]],
  ]);

  // the next position updates guidance, but leaves the overview where it is
  const moves = map.moves.length;
  const before = $(".nav-eta")?.textContent;
  await device.move([6.955, 50.94]);
  await waitFor(() => expect($(".nav-eta")?.textContent).not.toBe(before));
  expect(map.moves).toHaveLength(moves);

  await click(button("Re-centre"));
  expect(map.getCenter().lng).toBeCloseTo(6.955, 4);
  expect(button("Show remaining route")).toBeTruthy();
  await waitFor(() => expect(roadNames()).toBe("none"));
});

test("a reroute fits the new route, unless the user has zoomed, panned or tilted since", async () => {
  const PLANNED: LngLat[] = [[6.78, 50.94], CORNER, END];
  const app = await openApp("/?dir=6.78,50.94;6.97,50.95&names=Origin|Destination&mode=auto", {
    position: null,
    routes: straightRoutes((body) => {
      if (body.exclude_locations) return noPath();
      const stops = stopsOf(body);
      const planned = stops[0]?.[0] === 6.78;
      return { trip: straightTrip(stops, planned ? { lines: [PLANNED] } : {}) };
    }),
  });
  const { $, map, device } = app;
  await click(await screen.findByRole("button", { name: "Start" }));
  await device.move([6.94, 50.94]);
  await waitFor(() => expect($(".nav-distance")).not.toBeNull());
  const fits = () => map.moves.filter((move) => move.kind === "fitBounds");
  const box = () => fits().at(-1)?.options.bounds.flat();
  /** Off the road at `lat`: the third position asks for a new route from there. */
  const drift = async (lat: number, from = 1) => {
    for (let i = from; i <= 3; i++) await device.move([6.94 + i * 0.0001, lat]);
    await waitFor(async () => {
      const last = (await askedRouter(app)).at(-1);
      expect(last.locations[0].lat).toBeCloseTo(lat, 4);
      expect($(".nav-status")).toBeNull();
      expect($(".nav-distance")).not.toBeNull();
    });
  };

  // off the route nothing says what is still ahead: the whole route and the car
  await device.move([6.9401, 50.93]);
  await click(button("Show remaining route"));
  expect(box()).toEqual([6.78, 50.93, 6.97, 50.95]);
  await drift(50.93, 2);
  await waitFor(() => expect(box()?.[0]).toBeCloseTo(6.9403, 4));

  const own: [string, () => void][] = [
    ["zoom", () => map.zoomIn({}, { originalEvent: new MouseEvent("click") })],
    ["pan", () => map.fire("dragstart", { originalEvent: new MouseEvent("mousemove") })],
    ["3D", () => $(".map-button.tilt")?.click()],
  ];
  for (const [i, [name, look]] of own.entries()) {
    await act(async () => look());
    const before = fits().length;
    await drift(50.92 - i * 0.01);
    expect(fits(), name).toHaveLength(before);
    await click(button("Re-centre"));
    await click(button("Show remaining route"));
    expect(fits(), name).toHaveLength(before + 1);
  }
});

test("Re-centre stays after arriving in the overview", async () => {
  const { $, device } = await drive();
  await click(button("Show remaining route"));
  await device.move(END);
  await waitFor(() => expect($(".nav-main")?.textContent).toBe("You have arrived"));
  await click(button("Re-centre"));
  expect(screen.queryByRole("button", { name: "Re-centre" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Show remaining route" })).toBeNull();
});
