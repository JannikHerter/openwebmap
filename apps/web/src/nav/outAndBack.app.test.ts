// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { type App, type AppOptions, click, openApp, screen, tick, waitFor } from "../test/app.tsx";
import { breakRules, driveRoutes } from "../test/drive.ts";
import { askedRouter, stopsOf, straightRoutes } from "../test/router.ts";

/** Metres east of home along one straight street (and north of its middle). */
const at = (m: number, side = 0): [number, number] => [6.95 + m / 70_120, 50.943 + side / 111_195];
const leg = (from: number, to: number, instruction: string, side = 0) => {
  const length = Math.abs(to - from) / 1000;
  const summary = { length, time: length * 72 };
  const go = { type: 1, instruction, begin_shape_index: 0, end_shape_index: 1, ...summary };
  const arrive = { type: 4, instruction: "Arrive.", begin_shape_index: 1, end_shape_index: 1 };
  return {
    shape: encodePolyline([at(from, side), at(to, side)], 6),
    maneuvers: [go, { ...arrive, length: 0, time: 0 }],
    summary,
  };
};
// to the bakery and back home the same way, to a door 10 m west of where the car is parked
const tripTo = (bakery: number, side: number) => ({
  legs: [leg(0, bakery, "Head east."), leg(bakery, -10, "Head west.", side)],
  summary: { length: (2 * bakery + 10) / 1000, time: 217 },
});

async function startAt(
  m: number,
  { bakery = 1500, side = 0, ...given }: { bakery?: number; side?: number } & AppOptions = {},
) {
  const trip = tripTo(bakery, side);
  const dir = [0, bakery, -10].map((stop) => at(stop).join(",")).join(";");
  const app = await openApp(`/?dir=${dir}&names=Home|Bakery|Home&mode=auto`, {
    position: at(m),
    ...given,
    routes: {
      ...driveRoutes,
      "/api/route/route": { trip },
      "/api/route/trace_attributes": {
        shape: encodePolyline([at(0), at(bakery), at(-10)], 6),
        edges: [
          {
            begin_shape_index: 1,
            end_shape_index: 2,
            speeds_non_faded: { current_flow: 5, no_flow: 50 },
          },
        ],
      },
    },
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await waitFor(() => expect(app.$(".nav-eta")).not.toBeNull());
  return app;
}
const left = ({ $ }: App) => $(".nav-eta")?.textContent?.split(" · ")[1];

test("out and back on one street, the trip begins on the way out", async () => {
  // GPS puts the parked car 6 m west: nearer to the end of the route than to its start
  const app = await startAt(-6);
  expect(left(app)).toBe("3 km");
  await app.device.move(at(20), { accuracy: 8 });
  await app.device.move(at(500), { accuracy: 8 });
  expect(left(app)).toBe("2.5 km");
  expect(app.speech.said).toEqual([]);
  expect(app.map.data("owm-route-traveled")).toEqual([]);
});

test("the trip opened again on the way back goes on there once the car moves", async () => {
  const app = await startAt(800);
  for (const m of [800, 770, 740]) await app.device.move(at(m), { accuracy: 8 });
  expect(left(app)).toBe("750 m");
  // The jam is on the way home. Only the part from the bakery to the car can cover it.
  const [jam] = app.map.data("owm-route-traffic");
  expect(jam.properties.level).toBe("jam");
  const lines = app.map.data("owm-route-traveled");
  expect(lines).toHaveLength(1);
  const gray = lines[0].geometry.coordinates;
  expect(gray).toHaveLength(2);
  expect(gray[0]).toEqual(jam.geometry.coordinates[0]);
  expect(gray[1][0]).toBeCloseTo(at(740)[0], 5);
});

test("a stop reached before losing GPS stays behind on the next reroute", async () => {
  const dir = [0, 1500, -10].map((stop) => at(stop).join(",")).join(";");
  const app = await openApp(`/?dir=${dir}&names=Home|Bakery|Home&mode=auto`, {
    now: "2026-11-20T17:40:00Z",
    position: at(0),
    routes: straightRoutes({}),
  });
  const { $, device, speech } = app;
  await click(await screen.findByRole("button", { name: "Start" }));
  await waitFor(() => expect($(".nav-eta")).not.toBeNull());
  for (const m of [0, 500, 1000, 1450, 1500]) await device.move(at(m), { speed: 10 });
  const reached = "Stop reached: Bakery";
  expect(speech.said).toContain(reached);
  await tick(20_000);
  expect($(".nav-gps")?.textContent).toContain("Waiting for a GPS signal");
  const detour = (north: number): [number, number] => [at(1400)[0], 50.943 + north / 111_195];
  for (const north of [60, 70, 80]) await device.move(detour(north), { speed: 10 });
  await waitFor(() => expect($(".nav-status")).toBeNull());
  expect($(".nav-gps")).toBeNull();
  const stops = stopsOf((await askedRouter(app)).at(-1));
  expect(stops).toHaveLength(2);
  expect(stops[0]?.[1]).toBeCloseTo(detour(80)[1], 5);
  expect(stops[1]?.[0]).toBeCloseTo(at(-10)[0], 5);
  expect(speech.said.filter((line) => line === reached || line === "Recalculating…")).toEqual([
    reached,
    "Recalculating…",
  ]);
});

test("the same when the shared rules fail before they know which way the car goes", async () => {
  const app = await startAt(800, { stored: { sharedNavigationRules: true } });
  const failed = await breakRules();
  for (const m of [800, 770, 740]) await app.device.move(at(m), { accuracy: 8 });
  expect(failed).toHaveBeenCalledOnce();
  expect(left(app)).toBe("750 m");
});

test("after kilometres without a position the car is still on the way out", async () => {
  // GPS puts the car on the side of the way back
  const app = await startAt(0, { bakery: 12_000, side: 3 });
  for (const m of [20, 40, 10_000]) await app.device.move(at(m, 4), { accuracy: 8 });
  expect(left(app)).toBe("14 km");
  for (const m of [10_020, 10_040]) await app.device.move(at(m, 4), { accuracy: 8 });
  expect(left(app)).toBe("14 km");
  expect(app.speech.said.join()).not.toContain("Bakery");
});

test("a stop visited without a position counts once the car drives back", async () => {
  const app = await startAt(0, { bakery: 12_000 });
  for (const m of [20, 40, 9000, 8980, 8960]) await app.device.move(at(m), { accuracy: 8 });
  expect(left(app)).toBe("9 km");
  expect(app.speech.said.join()).toContain("Bakery");
});

test("with few positions the car goes on from the stop it was at", async () => {
  const app = await startAt(9800, { bakery: 12_000 });
  // (the way out, once the car moves)
  for (const m of [9820, 12_000, 11_400, 11_380]) await app.device.move(at(m), { accuracy: 8 });
  expect(left(app)).toBe("11 km");
  expect(app.speech.said.join()).toContain("Bakery");
});
