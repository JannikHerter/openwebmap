// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { type App, click, openApp, screen, waitFor } from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";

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

async function startAt(m: number, bakery = 1500, side = 0) {
  const trip = tripTo(bakery, side);
  const dir = [0, bakery, -10].map((stop) => at(stop).join(",")).join(";");
  const app = await openApp(`/?dir=${dir}&names=Home|Bakery|Home&mode=auto`, {
    position: at(m),
    routes: { ...driveRoutes, "/api/route/route": { trip } },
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
});

test("the trip opened again on the way back goes on there once the car moves", async () => {
  const app = await startAt(800);
  for (const m of [800, 770, 740]) await app.device.move(at(m), { accuracy: 8 });
  expect(left(app)).toBe("750 m");
});

test("after kilometres without a position the car is still on the way out", async () => {
  // GPS puts the car on the side of the way back
  const app = await startAt(0, 12_000, 3);
  for (const m of [20, 40, 10_000]) await app.device.move(at(m, 4), { accuracy: 8 });
  expect(left(app)).toBe("14 km");
  for (const m of [10_020, 10_040]) await app.device.move(at(m, 4), { accuracy: 8 });
  expect(left(app)).toBe("14 km");
  expect(app.speech.said.join()).not.toContain("Bakery");
});

test("a stop visited without a position counts once the car drives back", async () => {
  const app = await startAt(0, 12_000);
  for (const m of [20, 40, 9000, 8980, 8960]) await app.device.move(at(m), { accuracy: 8 });
  expect(left(app)).toBe("9 km");
  expect(app.speech.said.join()).toContain("Bakery");
});

test("with few positions the car goes on from the stop it was at", async () => {
  const app = await startAt(9800, 12_000);
  // (the way out, once the car moves)
  for (const m of [9820, 12_000, 11_400, 11_380]) await app.device.move(at(m), { accuracy: 8 });
  expect(left(app)).toBe("11 km");
  expect(app.speech.said.join()).toContain("Bakery");
});
