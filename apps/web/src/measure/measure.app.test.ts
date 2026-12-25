// @vitest-environment page
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { type App, act, button, click, openApp, press, screen, tick } from "../test/app.tsx";

/** The line on the map; a closed one ends where it starts. */
const line = (map: App["map"]): LngLat[] =>
  map.data("owm-measure").find((f) => f.geometry.type === "LineString")?.geometry.coordinates ?? [];
const filled = (map: App["map"]) =>
  map.data("owm-measure").some((f) => f.geometry.type === "Polygon");

test("measure distance from the map menu", async () => {
  const { map, $, $$ } = await openApp("/#map=14/50.9413/6.9583");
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
  expect(total()).toBe("631 m");
  await point("click", [6.9673, 50.9463]);
  expect(total()).toBe("1.187 km");
  expect(line(map)).toHaveLength(3);
  expect($$(".measure-point")).toHaveLength(3);
  // the length of each piece
  expect($$(".measure-piece").map((el) => el.textContent)).toEqual(["631 m", "556 m"]);
  await click(button("Undo"));
  expect(total()).toBe("631 m");
  await press("Backspace");
  expect(total()).toBe("0 m");
  expect($$(".measure-point")).toHaveLength(1);
  await click(button("Done"));
  expect($(".measure-bar, .measure-point")).toBeNull();
  expect(map.getSource("owm-measure")).toBeUndefined();
  expect(map.getCanvas().style.cursor).toBe("");
});

test("moving the map previews the total to the target, and the point keeps it", async () => {
  const { map, $, $$ } = await openApp("/#map=14/50.9413/6.9583", {
    stored: { distanceUnits: "miles" },
    now: "2026-03-10T12:00:00Z",
  });
  const canvas = map.getCanvas();
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, map.width, map.height);
  await act(async () => map.pointer("contextmenu", [6.9583, 50.9413]));
  await click(button("Measure distance"));
  const total = () => $(".measure-total")?.textContent;
  const spoken = () => screen.getByTestId("measure-announcement").textContent;
  const move = (center: [number, number], originalEvent?: Event) =>
    act(async () => map.easeTo({ center }, originalEvent && { originalEvent }));

  // the app's own camera moves aim at nothing
  await move([6.96, 50.9413]);
  expect(total()).toBe("0 ft");
  expect(button("Add point").hasAttribute("disabled")).toBe(true);

  await move([6.9601, 50.9413], new MouseEvent("mousemove"));
  const first = total();
  await move([6.98, 50.9413], new MouseEvent("mousemove"));
  const second = total();
  expect(first).not.toBe("0 ft");
  expect(second).toMatch(/^\d\.\d{3} mi$/);
  expect(second).not.toBe(first);
  // nothing is added yet; the total is read out once the map rests
  expect($$(".measure-point")).toHaveLength(1);
  expect(spoken()).toBe("");
  await tick(400);
  expect(spoken()).toBe(second);

  await click(button("Add point"));
  expect($(".measure-aim")).toBeNull();
  expect(total()).toBe(second);
  expect($$(".measure-point")).toHaveLength(2);
  // the same words again are only read if they went away first
  expect(spoken()).toBe("");
  await tick(400);
  expect(spoken()).toBe(second);
  await click(button("Undo"));
  expect(total()).toBe("0 ft");

  // Enter clicks the middle of the free map: the same spot as the target
  await move([6.97, 50.9413], new MouseEvent("mousemove"));
  const aimed = total();
  expect(aimed).toMatch(/^\d\.\d{3} mi$/);
  await press("Enter", canvas);
  expect($(".measure-aim")).toBeNull();
  expect(total()).toBe(aimed);
  expect($$(".measure-point")).toHaveLength(2);
});

/** Measures along the corners of a field of 631 m by 556 m. */
async function field() {
  const app = await openApp("/#map=15/50.9438/6.9628");
  const { map, $ } = app;
  const tap = (at: LngLat) => act(async () => map.pointer("click", at));
  await act(async () => map.pointer("contextmenu", [6.9583, 50.9413]));
  await click(button("Measure distance"));
  await tap([6.9673, 50.9413]);
  await tap([6.9673, 50.9463]);
  await tap([6.9583, 50.9463]);
  return {
    ...app,
    tap,
    point: (n: number) => button(`Point ${n}`),
    text: () => $(".measure-bar > div")?.textContent,
    /** What MapLibre does when a marker is dragged there. */
    drag: (el: Element | undefined, at: LngLat) =>
      act(async () => {
        const { marker } = el as unknown as {
          marker: { setLngLat(at: LngLat): void; fire(type: string): void };
        };
        marker.setLngLat(at);
        marker.fire("drag");
        marker.fire("dragend");
      }),
  };
}

test("closing the shape measures its area, and its points can be corrected", async () => {
  const { map, $$, tap, point, text, drag } = await field();
  expect(text()).toBe("1.817 kmTap the first point to measure the area.");
  await click(point(1));
  expect(text()).toContain("35.06 haPerimeter 2.373 km");
  expect(button("Area").getAttribute("aria-pressed")).toBe("true");
  expect(line(map)).toHaveLength(5);
  expect(filled(map)).toBe(true);
  expect($$(".measure-piece")).toHaveLength(4);
  // it is complete: taps and moving the map leave it alone
  await tap([6.97, 50.95]);
  await act(async () =>
    map.easeTo({ center: [6.963, 50.944] }, { originalEvent: new MouseEvent("mousemove") }),
  );
  expect(line(map)).toHaveLength(5);
  expect(screen.queryByRole("button", { name: "Add point" })).toBeNull();

  // the second corner across the opposite side: no number instead of a wrong one
  await drag(point(2), [6.96, 50.95]);
  expect(text()).toMatch(/^Perimeter .* kmThe lines cross or touch/);
  expect(filled(map)).toBe(false);
  await click(button("Undo"));
  expect(text()).toContain("35.06 ha");

  // a length dragged out is a new corner
  await drag($$(".measure-piece")[0], [6.9628, 50.9393]);
  expect(line(map)[1]).toEqual([6.9628, 50.9393]);
  expect(document.activeElement).toBe(point(2));
  await click(button("Remove point"));
  expect(text()).toContain("35.06 ha");
  await click(button("Undo"));
  await click(button("Undo"));
  expect(line(map)).toHaveLength(5);
  await click(button("Redo"));
  expect(line(map)).toHaveLength(6);

  // open again: a distance, with the points it had
  await click(button("Undo"));
  await click(button("Area"));
  expect(text()).toContain("1.817 km");
  expect(line(map)).toHaveLength(4);
});

test("a point is moved and removed from the keyboard", async () => {
  const { map, point, text, $$ } = await field();
  await act(async () => point(3).focus());
  expect(text()).toContain("arrow keys");
  const before = line(map)[2] as LngLat;
  await press("ArrowRight", point(3));
  await press("ArrowUp", point(3));
  const [lon, lat] = line(map)[2] as LngLat;
  expect(lon).toBeGreaterThan(before[0]);
  expect(lat).toBeGreaterThan(before[1]);
  expect(document.activeElement).toBe(point(3));
  // each run of a key is a step
  await click(button("Undo"));
  await click(button("Undo"));
  expect(line(map)[2]).toEqual(before);
  await press("Delete", point(2));
  expect($$(".measure-point")).toHaveLength(3);
  expect(document.activeElement).toBe(map.getCanvas());
  // Enter on the first point closes the shape, as a tap does
  await press("Enter", point(1));
  expect(text()).toContain("ha");
});
