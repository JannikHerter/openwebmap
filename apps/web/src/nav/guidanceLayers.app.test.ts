// @vitest-environment page
import { decodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { BUILDINGS_3D_LAYER, CANOPY_LAYER } from "../map/style.ts";
import { click, openApp, screen, waitFor, within } from "../test/app.tsx";
import { DRIVE, driveRoutes, recorded, START } from "../test/drive.ts";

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
