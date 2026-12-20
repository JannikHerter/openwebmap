import { expect, it } from "vitest";
import { cumulative, type LngLat, snapToLine } from "../lib/geo.ts";
import { driveCamera, turnArrow } from "./drive3d.ts";

it("keeps the camera on the approach even when the look-ahead would cross the turn", () => {
  const shape: LngLat[] = [
    [7, 51],
    [7, 51.001],
    [7.005, 51.001],
  ];
  const snap = snapToLine(shape, [7, 51.00095]);
  if (!snap) throw new Error("missing approach");
  const cum = cumulative(shape);
  const camera = driveCamera(shape, cum, snap, (cum[1] as number) - snap.alongM, 20, 0);
  expect(camera.bearing).toBeCloseTo(0);
});

it("draws through a long left-turn lane and stops before the next junction", () => {
  // The instruction starts 90 m before the left bend, then a right turn 20 m later.
  const shape: LngLat[] = [
    [7, 51],
    [7, 51.001],
    [7, 51.0018],
    [6.9997, 51.0018],
    [6.9997, 51.003],
  ];
  const arrow = turnArrow(shape, cumulative(shape), { beginShapeIndex: 1, type: 15 }, 3);
  // The closed ring repeats the first point after the two sides and the tip.
  const tip = arrow?.[arrow.length / 2 - 1];
  expect(tip?.[0]).toBeLessThan(6.9999);
  expect(tip?.[0]).toBeGreaterThan(6.9997);
  expect(tip?.[1]).toBeCloseTo(51.0018, 6);
});
