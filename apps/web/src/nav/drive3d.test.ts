import { expect, it } from "vitest";
import { cumulative, type LngLat, snapToLine } from "../lib/geo.ts";
import { driveCamera, turnArrow, turnExtent } from "./drive3d.ts";
import { streetScene } from "./streetScene.ts";

it("only starts the turn in a lane when its count and junction match the road", () => {
  const shape: LngLat[] = [
    [7, 51],
    [7, 51.001],
  ];
  const cum = cumulative(shape);
  const toM = cum[1] as number;
  const street = { fromM: 0, toM, roadClass: "primary", lanes: 2, signal: true };
  const details = { streets: [street], tunnels: [], speedLimits: [], lanes: new Map() };
  const straight = { indications: ["straight"], valid: false };
  const lanes = [straight, { indications: ["right"], valid: true }];
  const at = streetScene(shape, cum, details, 50, toM, lanes);
  expect(at.laneOffset).toBeGreaterThan(0);
  expect(at.signs).toHaveLength(1);
  // Lane count changes the paint within the street, never its outer edge.
  const five = { ...details, streets: [{ ...street, lanes: 5 }] };
  const busy = streetScene(shape, cum, five, 50, toM, [straight, straight, straight, ...lanes]);
  expect(busy.signs).toEqual(at.signs);
  expect(streetScene(shape, cum, details, 50, toM - 15, lanes).laneOffset).toBeUndefined();
  expect(streetScene(shape, cum, details, 50, toM, lanes.slice(1)).laneOffset).toBeUndefined();
  // Driving north, signs stand to the east, and to the west where people drive on the left.
  const british = streetScene(shape, cum, details, 50, toM, lanes, false, true);
  expect(at.signs[0]?.point[0]).toBeGreaterThan(7);
  expect(british.signs[0]?.point[0]).toBeLessThan(7);
});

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
  const cum = cumulative(shape);
  const extent = turnExtent(shape, cum, { beginShapeIndex: 1, type: 15 }, 3);
  if (!extent) throw new Error("missing turn");
  const arrow = turnArrow(extent);
  const snap = snapToLine(shape, [7, 51.0014]);
  if (!snap) throw new Error("missing turn lane");
  expect(snap.alongM).toBeLessThan(extent.tip);
  const approach = driveCamera(shape, cum, snap, 30, 10, 0);
  const through = driveCamera(shape, cum, snap, 600, 10, 0, snap.alongM - extent.tip);
  expect(through.pitch).toBe(approach.pitch);
  expect(through.zoom).toBe(approach.zoom);
  expect(through.zoom).toBeGreaterThan(driveCamera(shape, cum, snap, 600, 10, 0).zoom);
  // The closed ring repeats the first point after the two sides and the tip.
  const tip = arrow[arrow.length / 2 - 1];
  expect(tip?.[0]).toBeLessThan(6.9999);
  expect(tip?.[0]).toBeGreaterThan(6.9997);
  expect(tip?.[1]).toBeCloseTo(51.0018, 6);
});

it("ends the arrow just after a shallow right or a U-turn across 180 degrees", () => {
  for (const [type, end] of [
    [10, [7.004, 51.003]],
    [12, [6.9999, 50.998]],
  ] as const) {
    const shape: LngLat[] = [[7, 51], [7, 51.001], [...end]];
    const cum = cumulative(shape);
    expect(turnExtent(shape, cum, { type, beginShapeIndex: 1 })?.tip).toBe((cum[1] as number) + 26);
  }
});
