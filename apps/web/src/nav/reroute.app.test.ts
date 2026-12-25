// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import {
  act,
  box,
  button,
  click,
  later,
  openApp,
  option,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { bodyOf, DRIVE, DRIVE_FROM_HERE, driveRoutes, recorded, START } from "../test/drive.ts";
import { noPath } from "../test/router.ts";

const ROUTE = "/api/route/route";

test("navigation from a trip planned elsewhere says it starts from the user's location", async () => {
  const here: [number, number] = [9.5, 48.3];
  const answer = later();
  const starts: number[] = [];
  let driving = false;
  const { $, device } = await openApp(DRIVE, {
    position: here,
    routes: {
      ...driveRoutes,
      [ROUTE]: async (request) => {
        if (!driving) return { trip: recorded.trip };
        starts.push((await bodyOf(request)).locations[0].lon);
        return answer.promise;
      },
    },
  });
  await waitFor(() =>
    expect($(".start-from-here")?.textContent).toBe(
      "Navigation starts from your location, not from Geisingen.",
    ),
  );
  driving = true;
  await click(button("Start"));
  await waitFor(() => expect($(".navigation")).not.toBeNull());
  // the reroute waits for three positions
  for (let i = 1; i <= 3; i++) await device.move([here[0] + i * 0.00001, here[1]]);
  await waitFor(() => expect($(".nav-status")?.textContent).toBe("Route from your location…"));
  await waitFor(() => expect(starts).not.toHaveLength(0));
  for (const lon of starts) expect(lon).toBeCloseTo(here[0], 3);
  await answer.resolve({ trip: recorded.trip });
  await waitFor(() => expect($(".nav-status")).toBeNull());
});

test("a driver on the road through an enclave gets a new route from there", async () => {
  // Armenia's M2 in Karki, where no stop can be
  const here: [number, number] = [44.955, 39.79];
  const region = { countries: ["am"], bounds: [43.4, 38.8, 46.7, 41.4], roadLimitM: 1_500_000 };
  let driving = false;
  const { $, asked, device } = await openApp(
    "/?dir=44.7,39.83;45.33,39.76&names=Ararat|Yeghegnadzor&mode=auto",
    {
      position: here,
      stored: { region },
      routes: {
        ...driveRoutes,
        "/tiles/region.json": region,
        // the destination of the new route is one no car gets to, only near it
        [ROUTE]: async (request) => {
          const { locations } = await bodyOf(request);
          if (driving && !locations[1].radius) return noPath();
          return { trip: recorded.trip };
        },
      },
    },
  );
  await click(await screen.findByRole("button", { name: "Start" }));
  await waitFor(() => expect($(".navigation")).not.toBeNull());
  driving = true;
  const before = asked(ROUTE).length;
  for (let i = 1; i <= 3; i++) await device.move([here[0] + i * 0.00001, here[1]]);
  await waitFor(() => expect(asked(ROUTE).length).toBeGreaterThan(before));
  await waitFor(() => expect($(".nav-status")).toBeNull());
});

test("navigation keeps its route when a reroute fails, and retries", async () => {
  let online = true;
  let failed = 0;
  const { $, device } = await openApp(DRIVE_FROM_HERE, {
    now: "2026-06-10T10:00:00Z",
    position: START,
    routes: {
      ...driveRoutes,
      [ROUTE]: () => {
        if (online) return { trip: recorded.trip };
        failed++;
        throw new TypeError("Failed to fetch");
      },
    },
  });
  await click(box("Start"));
  await click(await option("Your location"));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  await device.move([9.402801, 48.23447], { accuracy: 3 });
  await click(button("Start"));
  await waitFor(() => expect($(".nav-main")?.textContent).toContain("Im Brünnle"));
  online = false;
  failed = 0;
  // 300 m beside the route
  for (let i = 0; i < 3; i++) await device.move([9.4068 + i * 0.00001, 48.23447], { accuracy: 3 });
  await waitFor(() => expect($(".nav-status")?.textContent).toContain("trying again"));
  const first = failed;
  expect(first).toBeGreaterThan(0);
  // still something to follow
  expect($(".nav-instruction .nav-main")?.textContent).toBeTruthy();
  await tick(5000);
  await waitFor(() => expect(failed).toBeGreaterThan(first));
  await waitFor(() => expect($(".nav-status")?.textContent).toContain("trying again"));
  online = true;
  await tick(10_000);
  await waitFor(() => expect($(".nav-status")).toBeNull());
  expect($(".nav-instruction .nav-main")?.textContent).toBeTruthy();
});

test("north-up guidance follows new fixes after a reload and re-centre", async () => {
  await openApp("/");
  await click(button("Settings"));
  const choice = screen.getByRole<HTMLInputElement>("checkbox", { name: "Keep north at the top" });
  expect(choice.checked).toBe(false);
  await click(choice);
  expect(choice.checked).toBe(true);

  // A westbound street, so the normal follow camera would turn away from north.
  const at = (lon: number): [number, number] => [lon, 50.943];
  const summary = { length: 0.84, time: 90 };
  const maneuvers = [
    { type: 1, instruction: "Head west.", begin_shape_index: 0, end_shape_index: 1, ...summary },
    {
      type: 4,
      instruction: "Arrive.",
      begin_shape_index: 1,
      end_shape_index: 1,
      length: 0,
      time: 0,
    },
  ];
  const shape = encodePolyline([at(6.958), at(6.946)], 6);
  const trip = { summary, legs: [{ shape, maneuvers }] };
  const { $, device, map } = await openApp(
    "/?dir=6.958,50.943;6.946,50.943&names=Start|End&mode=auto",
    { keepStorage: true, position: at(6.958), routes: { ...driveRoutes, [ROUTE]: { trip } } },
  );
  await waitFor(() => expect($(".start-button")).not.toBeNull());
  await click($(".start-button"));
  const follows = (lon: number, pitch = 0) =>
    waitFor(() => {
      expect(map.getCenter().lng).toBeCloseTo(lon, 5);
      expect([map.getZoom(), map.getBearing(), map.getPitch()]).toEqual([17, 0, pitch]);
    });
  await follows(6.958);
  // looking around pauses the camera
  await act(async () => {
    map.fire("dragstart", { originalEvent: new MouseEvent("mousemove") });
    map.jumpTo({ center: at(6.95), bearing: 70, pitch: 30 });
  });
  await device.move(at(6.9575));
  expect(map.getBearing()).toBe(70);
  await click(button("Re-centre"));
  await follows(6.9575);
  await device.move(at(6.957));
  await follows(6.957);
  // 3D is off here at first. Switched on, it stays on for the trip, with north still at the top.
  const tilt = $(".map-button.tilt");
  expect(tilt?.getAttribute("aria-pressed")).toBe("false");
  await click(tilt);
  await follows(6.957, 50);
  await device.move(at(6.956));
  await follows(6.956, 50);
});
