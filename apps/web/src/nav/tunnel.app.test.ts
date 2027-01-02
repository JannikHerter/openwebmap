// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { cumulative, type LngLat, pointAlong } from "../lib/geo.ts";
import { act, button, click, openApp, screen, tick } from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";
import { straightRoutes } from "../test/router.ts";

const line: LngLat[] = [
  [6.9, 51],
  [6.901, 51],
  [6.902, 51],
  [6.902, 51.003],
  [6.902, 51.004],
];
const cum = cumulative(line);
const at = (m: number) => pointAlong(line, cum, m).point;

async function drive() {
  const app = await openApp("/?dir=6.9,51;6.902,51.004&mode=auto", {
    now: "2026-03-10T12:00:00Z",
    position: null,
    routes: {
      ...straightRoutes({ lines: [line] }),
      "/api/route/trace_attributes": async (request) => ({
        shape: encodePolyline(line, 6),
        edges: (await bodyOf(request)).filters.attributes.includes("edge.tunnel")
          ? [
              {
                begin_shape_index: 1,
                end_shape_index: 2,
                tunnel: true,
                speed_limit: 36,
                length: 0.07,
              },
              { begin_shape_index: 2, end_shape_index: 3, tunnel: true, length: 0.334 },
            ]
          : [],
      }),
    },
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  return app;
}

test("a gap just before a tunnel follows its bend at most at the limit and waits at the exit", async () => {
  const { map, device, $ } = await drive();
  await device.move(at(60), { speed: 20 });
  await tick(20_000);
  expect(map.getCenter().lat).toBeCloseTo(at(260)[1], 4);
  expect($(".nav-gps")?.textContent).toContain("Waiting for a GPS signal");
  expect($(".speedometer")).toBeNull();
  await act(async () => {
    map.fire("dragstart", { originalEvent: new MouseEvent("mousemove") });
  });
  const center = map.getCenter().toArray();
  await tick(40_000);
  expect(map.getCenter().toArray()).toEqual(center);
  expect(map.data("owm-route-traveled")[0]?.geometry.coordinates.at(-1)).toEqual(line[3]);
  await click(button("Re-centre"));
  expect(map.getCenter().toArray()).toEqual(line[3]);
  await device.move(at(350), { speed: 0 });
  await tick(10_000);
  expect(map.getCenter().lat).toBeCloseTo(at(350)[1], 6);
  expect($(".nav-gps")).toBeNull();
});

test("no prediction outside the tunnel or standing, and a returning position ends it", async () => {
  const { map, device } = await drive();
  await device.move(line[0], { speed: 10 });
  await tick(10_000);
  expect(map.getCenter().toArray()).toEqual(line[0]);
  await device.move(at(160), { speed: 5 });
  await tick(10_000);
  expect(map.getCenter().lat).toBeCloseTo(at(210)[1], 4);
  await device.move(at(180), { speed: 0 });
  await tick(30_000);
  expect(map.getCenter().lat).toBeCloseTo(at(180)[1], 6);
});
