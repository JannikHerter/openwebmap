// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { type App, click, openApp, screen, waitFor } from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";

/** Metres east of home along one straight street. */
const at = (m: number): [number, number] => [6.95 + m / 70_120, 50.943];
const leg = (from: number, to: number, instruction: string) => {
  const length = Math.abs(to - from) / 1000;
  const summary = { length, time: length * 72 };
  const go = { type: 1, instruction, begin_shape_index: 0, end_shape_index: 1, ...summary };
  const arrive = { type: 4, instruction: "Arrive.", begin_shape_index: 1, end_shape_index: 1 };
  return {
    shape: encodePolyline([at(from), at(to)], 6),
    maneuvers: [go, { ...arrive, length: 0, time: 0 }],
    summary,
  };
};
// to the bakery and back home the same way, to a door 10 m west of where the car is parked
const trip = {
  legs: [leg(0, 1500, "Head east."), leg(1500, -10, "Head west.")],
  summary: { length: 3.01, time: 217 },
};

async function startAt(m: number) {
  const dir = [0, 1500, -10].map((stop) => at(stop).join(",")).join(";");
  const app = await openApp(`/?dir=${dir}&names=Home|Bakery|Home&mode=auto`, {
    position: at(m),
    routes: {
      ...driveRoutes,
      "/api/route/route": { trip },
      "/api/route/trace_attributes": {
        shape: encodePolyline([at(0), at(1500), at(-10)], 6),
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
