// @vitest-environment page
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { act, button, click, openApp, screen, tick, waitFor } from "../test/app.tsx";
import { bodyOf, driveRoutes } from "../test/drive.ts";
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

test("the same missed turn as on Android reroutes in overview and follows again after Re-centre", async () => {
  const fixture = (name: string) =>
    readFileSync(
      `${import.meta.dirname}/../../../android/app/src/test/resources/fixtures/route/${name}`,
      "utf8",
    );
  const original = JSON.parse(fixture("koeln-car.json"));
  const changed = JSON.parse(fixture("koeln-car-reroute.json"));
  const starts: LngLat[] = [];
  let driving = false;
  const { $, map, device, speech } = await openApp(
    "/?dir=6.9183,50.9512;6.9805,50.9423&names=Ehrenfeld|Koelnmesse&mode=auto",
    {
      position: null,
      now: "2026-11-20T17:40:00Z",
      routes: {
        ...driveRoutes,
        "/api/route/route": async (request) => {
          const body = await bodyOf(request);
          if (body.exclude_locations) return noPath();
          if (!driving || body.costing !== "auto") return original;
          const { lon, lat } = body.locations[0];
          if (body.directions_type === "none") return changed;
          starts.push([lon, lat]);
          return changed;
        },
      },
    },
  );
  await click(await screen.findByRole("button", { name: "Start" }));
  await device.move([6.918302, 50.951226], { speed: 10 });
  await waitFor(() => expect($(".nav-distance")).not.toBeNull());
  await click(button("Show remaining route"));
  const fits = () => map.moves.filter((m) => m.kind === "fitBounds");
  const before = fits().length;
  driving = true;
  let previous = 0;
  for (const row of fixture("missed-turn.csv").trim().split("\n")) {
    const [seconds, lon, lat] = row.split(",");
    await tick((Number(seconds) - previous) * 1000);
    previous = Number(seconds);
    await device.move([Number(lon), Number(lat)], { speed: 10 });
    if (previous < 3) expect(starts).toEqual([]);
  }
  await waitFor(() => expect(fits().length).toBeGreaterThan(before));
  expect(starts).toEqual([[6.92138, 50.952545]]);
  expect(speech.said.filter((line) => line === "Recalculating…")).toHaveLength(1);
  expect(fits().at(-1)?.options).toMatchObject({ pitch: 0 });
  await click(button("Re-centre"));
  expect(map.getCenter().lng).toBeCloseTo(6.92138, 4);
  expect(map.getCenter().lat).toBeCloseTo(50.952545, 4);
  expect(button("Show remaining route")).toBeTruthy();
});
