// @vitest-environment page
import { encodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, expect, test, vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { openApp, waitFor } from "../test/app.tsx";
import { driveRoutes, recorded } from "../test/drive.ts";
import { SKY, serveStreets } from "../test/sky.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const [A, B]: LngLat[] = [
  [7.612, 51.95],
  [7.624, 51.95],
];
const SUNNY = [A, B] as LngLat[];
const SHADY = [A, [7.618, 51.952], B] as LngLat[];
const steps = recorded.trip.legs[0]?.maneuvers ?? [];
const trip = (shape: LngLat[], time: number) => {
  const summary = { ...recorded.trip.summary, length: 0.9, time };
  const maneuvers = [steps[0], steps.at(-1)].map((m, i) => ({
    ...m,
    begin_shape_index: i * (shape.length - 1),
    end_shape_index: shape.length - 1,
    length: i ? 0 : 0.9,
    time: i ? 0 : time,
  }));
  const leg = { summary, shape: encodePolyline(shape, 6), maneuvers, elevation: [40, 40] };
  return { ...recorded.trip, summary, legs: [leg] };
};

test.each([
  ["2027-03-20T11:00:00Z", "about 0 % in the sun, 100 % behind trees"],
  ["2027-07-20T11:00:00Z", "about 0 % in the sun, 100 % in tree shade"],
])("walking alternatives say how much of them is in the sun (%s)", async (now, trees) => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  serveStreets([
    { line: SUNNY, kind: 0 },
    { line: SHADY, kind: 2 },
  ]);
  const routes = {
    ...driveRoutes,
    "/tiles/sky.json": SKY,
    "/api/route/route": { trip: trip(SUNNY, 660), alternates: [{ trip: trip(SHADY, 700) }] },
  };
  const app = await openApp("/?dir=7.612,51.95;7.624,51.95&names=A|B&mode=pedestrian", { routes });
  const options = () => [...document.querySelectorAll(".route-option")].map((o) => o.textContent);
  await waitFor(() => expect(options()[0]).toContain("If it's clear: about 100 % in the sun"));
  expect(options()[1]).toContain(`If it's clear: ${trees}`);
  expect(app.$(".panel")?.textContent).toMatch(/Heights: Geobasis NRW \(dl-de\/zero-2-0\)(?!;)/);
});
