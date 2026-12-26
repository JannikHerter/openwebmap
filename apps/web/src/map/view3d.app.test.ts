// @vitest-environment page
import { expect, test } from "vitest";
import { button, click, openApp } from "../test/app.tsx";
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
