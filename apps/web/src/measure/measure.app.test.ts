// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { act, button, click, openApp, press, screen } from "../test/app.tsx";

test("measure distance from the map menu", async () => {
  const { map, $ } = await openApp("/#map=14/50.9413/6.9583");
  const point = (type: string, at: [number, number]) => act(async () => map.pointer(type, at));
  const start: [number, number] = [6.9583, 50.9413];
  const total = () => $(".measure-total")?.textContent;
  await point("contextmenu", start);
  await click(button("Measure distance"));
  screen.getByRole("status", { name: "Measure distance" });
  // the pointer moving over the map keeps the crosshair
  await point("mousemove", [6.96, 50.9413]);
  expect(map.getCanvas().style.cursor).toBe("crosshair");
  // 0.009° east, then 0.005° north
  await point("click", [6.9673, 50.9413]);
  expect(total()).toBe("650 m");
  await point("click", [6.9673, 50.9463]);
  expect(total()).toBe("1.2 km");
  expect(map.data("owm-measure").map((f) => f.geometry.type)).toEqual([
    "LineString",
    "Point",
    "Point",
    "Point",
  ]);
  await click(button("Undo"));
  expect(total()).toBe("650 m");
  await press("Backspace");
  expect(total()).toBe("0 m");
  expect(map.data("owm-measure")).toHaveLength(1);
  await click(button("Done"));
  expect($(".measure-bar")).toBeNull();
  expect(map.getSource("owm-measure")).toBeUndefined();
  expect(map.getCanvas().style.cursor).toBe("");
});
