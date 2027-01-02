// @vitest-environment page
import { expect, test } from "vitest";
import { act, box, button, click, fill, openApp, press, screen, tick } from "../test/app.tsx";
import { DRIVE, driveRoutes, START } from "../test/drive.ts";

test.each(["fitted", "zoomed"])("resizing the sheet while measuring on a %s trip", async (view) => {
  const { map } = await openApp(DRIVE, {
    routes: driveRoutes,
    mobile: true,
    now: "2026-03-10T12:00:00Z",
  });
  await tick(1000);
  const fits = () => map.moves.filter((m) => m.kind === "fitBounds").length;
  expect(fits()).toBeGreaterThan(0);
  if (view === "zoomed") await act(async () => void map.easeTo({ center: START, zoom: 16 }));
  await act(async () => map.pointer("contextmenu", START));
  for (const action of ["Measure distance", "Done"]) {
    const before = fits();
    await click(button(action));
    await act(async () => {
      map.resize();
      window.dispatchEvent(new Event("resize"));
    });
    await tick(500);
    if (view === "zoomed") expect(map.getZoom()).toBe(16);
    else expect(fits()).toBeGreaterThan(before);
  }
});

test("measure distance from the map menu", async () => {
  const { map, $ } = await openApp("/#map=14/50.9413/6.9583", {
    now: "2026-03-10T12:00:00Z",
    stored: { recent: [{ id: "berlin", name: "Berlin", lngLat: [13.4, 52.52] }] },
  });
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
  expect(map.data("owm-measure").map((f) => f.geometry.type)).toEqual([
    "LineString",
    "Point",
    "Point",
    "Point",
  ]);
  // Escape belongs to the search field while typing, even with a measurement on the map.
  await fill(box("Search places and addresses"), "Ber");
  screen.getByRole("option", { name: /Berlin/ });
  await press("Escape");
  await tick(250);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(total()).toBe("1.187 km");

  await click(button("Undo"));
  expect(total()).toBe("631 m");
  await press("Backspace");
  expect(total()).toBe("0 m");
  expect(map.data("owm-measure")).toHaveLength(1);
  await click(button("Done"));
  expect($(".measure-bar")).toBeNull();
  expect(map.getSource("owm-measure")).toBeUndefined();
  expect(map.getCanvas().style.cursor).toBe("");
});

test("moving the map previews the total to the target, and the point keeps it", async () => {
  const { map, $ } = await openApp("/#map=14/50.9413/6.9583", {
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
  expect(map.data("owm-measure")).toHaveLength(1);
  expect(spoken()).toBe("");
  await tick(400);
  expect(spoken()).toBe(second);

  await click(button("Add point"));
  expect($(".measure-aim")).toBeNull();
  expect(total()).toBe(second);
  expect(map.data("owm-measure")).toHaveLength(3);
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
  expect(map.data("owm-measure")).toHaveLength(3);
});

test("Backspace and Escape in a saved place's note leave the measurement alone", async () => {
  const place = {
    id: "pin:6.958300,50.941300",
    name: "Dom",
    lngLat: [6.9583, 50.9413],
    note: "Meet here",
  };
  const { map, $ } = await openApp("/?place=6.958300,50.941300&name=Dom", {
    stored: { saved: [place] },
  });
  await act(async () => map.pointer("contextmenu", [6.9583, 50.9413]));
  await click(button("Measure distance"));
  await act(async () => map.pointer("click", [6.9673, 50.9413]));
  const total = () => $(".measure-total")?.textContent;
  expect(total()).toBe("631 m");

  await click(screen.getByRole("textbox", { name: "Note" }));
  await press("Backspace");
  expect(total()).toBe("631 m");
  await press("Escape");
  expect(total()).toBe("631 m");
});
