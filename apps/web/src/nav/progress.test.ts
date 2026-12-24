import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";
import { type TraveledLine, traveledLine, tripFrom } from "./progress.ts";

// a straight route east along 52° N, about 685 m per 0.01°
const shape: LngLat[] = Array.from({ length: 11 }, (_, i) => [13 + i * 0.01, 52]);

describe("tripFrom", () => {
  it("leaves out the stops already reached and keeps the destination", () => {
    const at = (name: string): Place => ({ id: name, name, lngLat: [13, 52] });
    const names = (trip: string[], reached: number) =>
      tripFrom(at("here"), trip.map(at), reached).map((p) => p?.name);
    expect(names(["A", "B", "C", "D"], 0)).toEqual(["here", "B", "C", "D"]);
    expect(names(["A", "B", "C", "D"], 1)).toEqual(["here", "C", "D"]);
    expect(names(["A", "D"], 0)).toEqual(["here", "D"]);
  });
});

describe("traveledLine", () => {
  it("runs from the start of the route to the position on it", () => {
    expect(traveledLine(shape, { index: 2, point: [13.025, 52] }).end).toEqual([
      [13, 52],
      [13.01, 52],
      [13.02, 52],
      [13.025, 52],
    ]);
  });

  it("is only the start point at the start", () => {
    expect(traveledLine(shape, { index: 0, point: [13, 52] }).end).toEqual([
      [13, 52],
      [13, 52],
    ]);
  });

  const long = Array.from({ length: 6000 }, (_, i): LngLat => [13 + i / 10000, 52]);
  const fix = (index: number) => ({ index, point: [13 + (index + 0.5) / 10000, 52] as LngLat });

  it("only replaces the long prefix occasionally, with one shared vertex and no missing segments", () => {
    let line: TraveledLine | undefined;
    let submitted = 0;
    for (let i = 5500; i < 5800; i++) {
      const snap = fix(i);
      const next = traveledLine(long, snap, line);
      if (next.prefix !== line?.prefix) submitted += next.prefix?.length ?? 0;
      submitted += next.end.length;
      line = next;
      expect(line.prefix?.at(-1)).toBe(line.end[0]);
      expect(line.end.at(-1)).toBe(snap.point);
      expect((line.prefix?.length ?? 1) + line.end.length - 1).toBe(i + 2);
    }
    expect(submitted).toBeLessThan(100_000);
  });

  it("allows jitter at a split and retreats even past it", () => {
    const before = traveledLine(long, fix(500));
    const after = traveledLine(long, fix(628), before);
    expect(after.prefix).not.toBe(before.prefix);
    const back = traveledLine(long, fix(627), after);
    expect(back.prefix).toBe(after.prefix);
    for (const i of [627, 499, 10]) {
      const { prefix, end } = traveledLine(long, fix(i), back);
      expect([...(prefix?.slice(0, -1) ?? []), ...end]).toEqual([
        ...long.slice(0, i + 1),
        fix(i).point,
      ]);
    }
  });
});
