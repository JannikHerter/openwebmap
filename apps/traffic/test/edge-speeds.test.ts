import { describe, expect, it } from "vitest";
import {
  addSpeed,
  mergeSpeeds,
  packSpeeds,
  SourceSpeeds,
  type SpeedTable,
  sortSpeeds,
} from "../src/edge-speeds.ts";
import type { EdgeSpeed } from "../src/sources/types.ts";

const tableOf = (speeds: Map<number, EdgeSpeed>) => sortSpeeds(packSpeeds(speeds));
const rows = (t: SpeedTable) =>
  Array.from(t.ids, (id, k) => [id, t.speedKph[k], t.freeFlowKph[k], t.closed[k]]);

/** The rule, written with objects: closures win, otherwise the slowest, the first of equals. */
function reference(maps: Map<number, EdgeSpeed>[]): Map<number, EdgeSpeed> {
  const merged = new Map<number, EdgeSpeed>();
  for (const map of maps)
    for (const [id, speed] of map) {
      const known = merged.get(id);
      if (!known || (!known.closed && (speed.closed || speed.speedKph < known.speedKph)))
        merged.set(id, speed);
    }
  return merged;
}

describe("mergeSpeeds", () => {
  it("lets closures win, otherwise the slowest", () => {
    const a = new Map([
      [1, { speedKph: 50, origin: "a" }],
      [2, { speedKph: 0, closed: true, origin: "a" }],
    ]);
    const b = new Map([
      [3, { speedKph: 30, freeFlowKph: 60, origin: "b" }],
      [1, { speedKph: 20, origin: "b" }],
      [2, { speedKph: 10, origin: "b" }],
    ]);
    expect(rows(mergeSpeeds([tableOf(a), tableOf(b)]))).toEqual([
      [1, 20, Number.NaN, 0],
      [2, 0, Number.NaN, 1],
      [3, 30, 60, 0],
    ]);
    expect(mergeSpeeds([]).ids).toHaveLength(0);
  });

  it("gives what merging one source after the other gives, ties included", () => {
    // few ids and few speeds: every pair of sources collides, many with the same speed
    let seed = 1;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    for (let sources = 1; sources <= 9; sources++) {
      const maps = Array.from({ length: sources }, () => {
        const map = new Map<number, EdgeSpeed>();
        for (let k = random(60); k > 0; k--) {
          const closed = random(8) === 0;
          map.set(random(50) * 2 ** 25 + random(3), {
            speedKph: closed ? 0 : 10 * (1 + random(4)),
            freeFlowKph: 50 + random(1000),
            ...(closed ? { closed } : {}),
            origin: "",
          });
        }
        return map;
      });
      expect(rows(mergeSpeeds(maps.map(tableOf)))).toEqual(rows(tableOf(reference(maps))));
    }
  });
});

describe("addSpeed", () => {
  it("keeps the closure, otherwise the slowest, in whatever order they come", () => {
    const closure = { speedKph: 0, closed: true, origin: "closure" };
    const penalty = { speedKph: 5, origin: "penalty" };
    const jam = { speedKph: 68, freeFlowKph: 120, origin: "jam" };
    const last = (...speeds: EdgeSpeed[]) => {
      const edges = new Map<number, EdgeSpeed>();
      for (const speed of speeds) addSpeed(edges, 1, speed);
      return edges.get(1);
    };
    for (const softer of [penalty, jam]) {
      expect(last(closure, softer)).toBe(closure);
      expect(last(softer, closure)).toBe(closure);
    }
    expect(last(penalty, jam)).toBe(penalty);
    expect(last(jam, penalty)).toBe(penalty);
  });
});

describe("SourceSpeeds", () => {
  it("decides equal speeds by the order of the sources, not of their polls", () => {
    const speeds = new SourceSpeeds(["first", "second"]);
    const free = (freeFlowKph: number) =>
      packSpeeds(new Map([[7, { speedKph: 40, freeFlowKph, origin: "" }]]));
    speeds.set("second", free(100));
    speeds.set("first", free(80));
    expect(rows(speeds.merged())).toEqual([[7, 40, 80, 0]]);
    speeds.delete("first");
    expect(rows(speeds.merged())).toEqual([[7, 40, 100, 0]]);
    speeds.clear();
    expect(rows(speeds.merged())).toEqual([]);
  });
});
