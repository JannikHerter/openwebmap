// @vitest-environment page
import { expect, onTestFinished, test, vi } from "vitest";
import { button, click, later, openApp, waitFor } from "../test/app.tsx";
import { BUILDINGS_3D_LAYER } from "./style.ts";

test("3D view tilts the map and shows the extruded buildings, flat again hides them", async () => {
  const { map } = await openApp("/#map=16/50.9413/6.9583");
  const buildings = () => map.getLayoutProperty(BUILDINGS_3D_LAYER, "visibility");
  expect(buildings()).toBe("none");
  await click(button("3D view"));
  expect(button("3D view").getAttribute("aria-pressed")).toBe("true");
  expect(map.getPitch()).toBeGreaterThan(50);
  expect(buildings()).toBe("visible");
  expect(map.getPaintProperty(BUILDINGS_3D_LAYER, "fill-extrusion-opacity")).toBe(1);
  expect(map.getPaintProperty("buildings", "fill-translate")).toBeDefined();
  await click(button("3D view"));
  expect(map.getPitch()).toBe(0);
  expect(map.getPaintProperty("buildings", "fill-translate")).toBeUndefined();
  expect(buildings()).toBe("none");
});

test("the first tilt loads label checks once, even if the map has already settled", async () => {
  const check = vi.fn();
  const track = vi.fn(() => check);
  const ready = later<void>();
  const load = vi.fn(async () => {
    await ready.promise;
    return { trackLabelOcclusion: track };
  });
  // The previous map can still be importing the real module when this test starts.
  await vi.dynamicImportSettled();
  vi.doMock("./labelOcclusion.ts", load);
  onTestFinished(() => void vi.doUnmock("./labelOcclusion.ts"));
  const { map } = await openApp("/#map=16/50.9413/6.9583");
  expect(load).not.toHaveBeenCalled();
  await click(button("3D view"));
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  map.fire("idle");
  const repaint = vi.spyOn(map, "triggerRepaint");
  await ready.resolve();
  await waitFor(() => expect(track).toHaveBeenCalledWith(map));
  expect(repaint).toHaveBeenCalled();
  await click(button("3D view"));
  map.fire("idle");
  expect(check).toHaveBeenCalledWith(false);
  await click(button("3D view"));
  expect(track).toHaveBeenCalledOnce();
});
