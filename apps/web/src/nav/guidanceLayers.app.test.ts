// @vitest-environment page
import { decodePolyline } from "@openwebmap/shared/polyline";
import type { Marker } from "maplibre-gl";
import { expect, test } from "vitest";
import { BUILDINGS_3D_LAYER, CANOPY_LAYER } from "../map/style.ts";
import { act, click, openApp, screen, tick, waitFor, within } from "../test/app.tsx";
import { DRIVE, driveRoutes, recorded, START } from "../test/drive.ts";
import { straightRoutes } from "../test/router.ts";

test("the car, camera and driven line round the corner together between GPS updates", async () => {
  const { $, map, device } = await openApp("/?dir=6.9,51;6.91,51.01&mode=auto", {
    now: "2026-03-10T12:00:00Z",
    position: null,
    routes: straightRoutes({
      lines: [
        [
          [6.9, 51],
          [6.91, 51],
          [6.91, 51.01],
        ],
      ],
    }),
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await device.move([6.9098, 51]);
  const car = () =>
    ($(".nav-position") as HTMLElement & { marker: Marker }).marker.getLngLat().toArray();
  await tick(1000);
  map.animates = true;
  await device.move([6.91, 51.00012]);
  // The target has arrived but the camera has not yet moved.
  expect(car()).toEqual([6.9098, 51]);
  await act(async () => map.cameraFrame(0.25));
  const partway = car();
  expect(partway[0]).toBeGreaterThan(6.9098);
  expect(partway[0]).toBeLessThan(6.91);
  expect(partway[1]).toBe(51);
  expect(map.getCenter().toArray()).toEqual(partway);
  expect(map.data("owm-route-traveled")[0]?.geometry.coordinates.at(-1)).toEqual(partway);
  await act(async () => map.cameraFrame(0.75));
  expect(car()[0]).toBe(6.91);
  expect(car()[1]).toBeGreaterThan(51);
  expect(car()[1]).toBeLessThan(51.00012);
  // The fake clock also advances while React handles each GPS update.
  await tick(map.moves.at(-1)?.options.duration);
  expect(car()).toEqual([6.91, 51.00012]);
  // A red light. The next fix arrives just before the last animation frame.
  await device.move([6.91, 51.0002]);
  await act(async () => map.cameraFrame(0.999));
  await device.move([6.91, 51.0002], { speed: 0 });
  expect(map.isMoving()).toBe(false);
  const moves = map.moves.length;
  await device.move([6.91, 51.0002], { speed: 0 });
  expect(map.moves).toHaveLength(moves);
  // With reduced motion MapLibre applies each fix immediately, without easing.
  map.animates = false;
  await tick(1000);
  await device.move([6.91, 51.00023]);
  expect(car()).toEqual([6.91, 51.00023]);
  expect(map.getCenter().toArray()).toEqual(car());
  expect(map.data("owm-route-traveled")[0]?.geometry.coordinates.at(-1)).toEqual(car());
  // A move outside guidance must not drag the car with it.
  await act(async () => {
    map.jumpTo({ center: [6.901, 51] });
  });
  expect(car()).toEqual([6.91, 51.00023]);
});

test("guidance keeps the chosen layers and a flat map at the next turn", async () => {
  const { $, device, map } = await openApp(DRIVE, {
    position: START,
    stored: { "map-layers": { streetPhotos: true } },
    routes: driveRoutes,
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  const turn = () => $(".nav-main")?.textContent;
  await waitFor(() => expect(turn()).toBeTruthy());
  const first = turn();
  await waitFor(() => expect(map.getLayer("owm-street-sequences")).toBeDefined());
  // The driving view is steeper close to a turn (drive3d.ts).
  await waitFor(() => expect(map.getPitch()).toBeGreaterThan(60));
  await waitFor(() => expect(map.getLayer(CANOPY_LAYER)).toBeDefined());
  expect(map.getPaintProperty(BUILDINGS_3D_LAYER, "fill-extrusion-opacity")).toBe(1);
  for (const layer of [BUILDINGS_3D_LAYER, CANOPY_LAYER]) {
    expect(map.getPaintProperty(layer, "fill-extrusion-vertical-gradient")).toBe(false);
  }

  await click(screen.getByRole("button", { name: "Map layers" }));
  const panel = within(await screen.findByRole("dialog", { name: "Map layers" }));
  const tilt = panel.getByRole("button", { name: "3D" });
  expect(tilt.getAttribute("aria-pressed")).toBe("true");
  await click(panel.getByRole("button", { name: "Street photos" }));
  await click(panel.getByRole("button", { name: "Live traffic" }));
  await click(panel.getByRole("button", { name: "Satellite" }));
  await click(tilt);
  expect(tilt.getAttribute("aria-pressed")).toBe("false");
  await click(panel.getByRole("button", { name: "Close" }));

  const leg = recorded.trip.legs[0];
  const past = (leg?.maneuvers[1]?.begin_shape_index ?? 0) + 1;
  const point = decodePolyline(leg?.shape ?? "", 6)[past];
  if (!point) throw new Error("Missing point after the first turn");
  await device.move([point[0], point[1]]);
  await waitFor(() => expect(turn()).not.toBe(first));
  await waitFor(() => expect(map.getCenter().lng).toBeCloseTo(point[0], 3));
  expect(map.getPitch()).toBe(0);
  expect(map.getLayoutProperty(BUILDINGS_3D_LAYER, "visibility")).toBe("none");
  expect(map.getLayer(CANOPY_LAYER)).toBeUndefined();
  expect($(".map-button.tilt")?.getAttribute("aria-pressed")).toBe("false");
  expect($(".map-button.traffic")?.getAttribute("aria-pressed")).toBe("false");
  expect(map.getLayer("owm-street-sequences")).toBeUndefined();
  expect(map.getLayer("owm-imagery")).toBeDefined();
  expect(map.getLayer("owm-route")).toBeDefined();
});
