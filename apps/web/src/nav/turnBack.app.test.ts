// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { click, openApp, screen, waitFor } from "../test/app.tsx";
import { bodyOf, driveRoutes } from "../test/drive.ts";

/** Metres east of home along one straight street, and north of it. */
const at = (m: number, north = 0): [number, number] => [
  6.95 + m / 70_120,
  50.943 + north / 111_195,
];
const leg = (from: number, to: number) => {
  const summary = { length: Math.abs(to - from) / 1000, time: 60 };
  const go = { type: 1, instruction: "Go.", begin_shape_index: 0, end_shape_index: 1, ...summary };
  const arrive = { type: 4, instruction: "Arrive.", begin_shape_index: 1, end_shape_index: 1 };
  return {
    shape: encodePolyline([at(from), at(to)], 6),
    maneuvers: [go, { ...arrive, length: 0, time: 0 }],
    summary,
  };
};

test("after a reroute before a stop, driving away from it does not reach it", async () => {
  const asked: number[][] = [];
  const dir = [0, 1500, 0].map((m) => at(m).join(",")).join(";");
  const { $, device, speech } = await openApp(`/?dir=${dir}&names=Home|Bakery|Home&mode=auto`, {
    position: at(0),
    routes: {
      ...driveRoutes,
      "/api/route/route": async (request) => {
        const metres = (await bodyOf(request)).locations.map((l: { lon: number }) =>
          Math.round((l.lon - 6.95) * 70_120),
        );
        asked.push(metres);
        const legs = [leg(metres[0], 1500), leg(1500, 0)];
        return { trip: { legs, summary: { length: 3, time: 120 } } };
      },
    },
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await waitFor(() => expect($(".nav-eta")).not.toBeNull());
  const move = (m: number, north = 0) => device.move(at(m, north), { accuracy: 5 });
  for (const m of [500, 1000, 1350]) await move(m);
  // into a side street: a new route, from the street at 1350 m to the bakery and back
  for (const north of [60, 70, 80]) await move(1350, north);
  await waitFor(() => expect(asked.at(-1)).toEqual([1350, 1500, 0]));
  await waitFor(() => expect($(".nav-status")).toBeNull());
  // out of it again and home, away from the bakery: the next route still goes there
  for (const m of [1330, 1310, 1290, 1280, 1270]) await move(m);
  await waitFor(() => expect(asked.at(-1)).toEqual([1270, 1500, 0]));
  expect(speech.said.filter((text) => text.includes("Bakery"))).toEqual([]);
});
