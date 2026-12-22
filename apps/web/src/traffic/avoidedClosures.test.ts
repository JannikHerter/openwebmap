import type { TrafficEvent } from "@openwebmap/shared";
import { expect, it, vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { avoidedClosures } from "./routeEvents.ts";

// Same roads as the Android RouterTest. The drive follows a ramp beside the
// usual route before the two diverge, then rejoins it at the far junction.
const usual: LngLat[] = [
  [7, 51],
  [7.02, 51],
];
const drive: LngLat[] = [
  [7, 51],
  [7.002, 51.0002],
  [7.01, 51.01],
  [7.02, 51],
];
function closure(...coordinates: LngLat[]): TrafficEvent {
  return {
    id: "block",
    source: "bw-roadworks",
    kind: "closure",
    title: "K1",
    description: [],
    active: true,
    blocking: true,
    updatedAt: "",
    geometry: { type: "LineString", coordinates },
  };
}

it("requires both comparisons to use the same stretch in the same direction", async () => {
  const reports = [closure([7.015, 51], [7.005, 51])]; // a two-way closure drawn in reverse
  const compare = (line: LngLat[]) => avoidedClosures(reports, drive, usual, async () => line);
  expect(
    await compare([
      [7, 51],
      [7.01, 51],
      [7.02, 51],
    ]),
  ).toEqual(reports);
  expect(await compare(usual.toReversed())).toEqual([]);
  expect(await compare(drive)).toEqual([]); // a jam still diverts the drive
});

it("skips the extra request for a parallel road, a closed exit or an advisory", async () => {
  const block = closure([7.005, 51], [7.015, 51]);
  const reports = [
    closure([7.005, 51.0002], [7.015, 51.0002]),
    closure([7.005, 51], [7.00586, 51.00009], [7.0086, 51.0008]),
    closure([7.01, 51]),
    { ...block, advisory: true },
    { ...block, active: false },
    { ...block, blocking: false, penalized: true },
  ];
  const probe = vi.fn(async () => usual);
  expect(await avoidedClosures(reports, drive, usual, probe)).toEqual([]);
  expect(await avoidedClosures([block], usual, usual, probe)).toEqual([]);
  expect(probe).not.toHaveBeenCalled();
});
