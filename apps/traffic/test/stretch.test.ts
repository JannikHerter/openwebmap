import type { Position } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { describe, expect, it } from "vitest";
import { directionsOf } from "../src/sources/stretches.ts";
import {
  opposed,
  placeStretch,
  plausibleLength,
  roadKey,
  type Stretch,
  stretchKey,
} from "../src/stretch.ts";
import type { TracedEdge, TraceResult } from "../src/valhalla.ts";

const A: Position = [-3, 40];
const B: Position = [-2.98, 40];
const AB_M = distanceM(A, B);

/** A trace along `shape`, one edge per piece. */
function trace(shape: Position[], edges: Array<Partial<TracedEdge>>): TraceResult {
  return {
    shape,
    lengthM: 0,
    edges: edges.map((e, i) => ({
      id: i + 1,
      wayId: i + 1,
      lengthM: distanceM(shape[i] as Position, shape[i + 1] as Position),
      speedKph: 90,
      roadClass: "primary",
      use: "road",
      beginShapeIndex: i,
      endShapeIndex: i + 1,
      names: ["N-901"],
      fromAlong: 0,
      toAlong: 1,
      twoWay: false,
      ...e,
    })),
  };
}
const straight = trace([A, [-2.99, 40], B], [{}, {}]);
const place = (s: Partial<Stretch>, answer: TraceResult | undefined = straight) =>
  placeStretch({ trace: async () => answer }, { from: A, to: B, road: "N-901", ...s });

describe("placeStretch", () => {
  it("takes the road between the ends when number, direction and length agree", async () => {
    const placed = await place({ compassDeg: 90, lengthM: 1800 });
    expect("match" in placed && placed.match.edges.map((e) => e.id)).toEqual([1, 2]);
    // what the matcher packs: nothing of the checks is left on the edges
    expect("match" in placed && Object.keys(placed.match.edges[0] ?? {})).not.toContain("names");
  });

  it("writes road numbers one way", () => {
    expect(["A-7", "a 7", "A7", "A0007"].map(roadKey)).toEqual(["A7", "A7", "A7", "A7"]);
    expect(roadKey("N-121-A")).toBe("N121A");
    expect(roadKey("CV-10")).not.toBe(roadKey("CV-100"));
  });

  it("refuses a road with another number, but not a roundabout without one", async () => {
    expect(await place({ road: "N-902" })).toEqual({ rejected: "another road" });
    const roundabout = trace([A, [-2.9995, 40], B], [{ names: [] }, {}]);
    expect(await place({}, roundabout)).toHaveProperty("match");
    const detour = trace([A, [-2.995, 40], B], [{ names: ["M-1"] }, {}]);
    expect(await place({}, detour)).toEqual({ rejected: "another road" });
    expect(await place({ road: undefined })).toEqual({ rejected: "no road number" });
  });

  it("cuts off the ramps at the ends when points in between are on the road", async () => {
    const mid: Position = [-2.99, 40];
    const shape: Position[] = [A, [-2.995, 40], mid, [-2.985, 40], B];
    const ramps = trace(shape, [{ names: ["Exit 7"] }, {}, {}, { names: [] }]);
    expect(await place({}, ramps)).toEqual({ rejected: "another road" });
    const placed = await place({ via: [mid] }, ramps);
    if (!("match" in placed)) throw new Error(placed.rejected);
    expect(placed.match.edges.map((e) => [e.id, e.beginShapeIndex, e.endShapeIndex])).toEqual([
      [2, 0, 1],
      [3, 1, 2],
    ]);
    expect(placed.match.shape).toEqual(shape.slice(1, 4));

    // the point in between is on the other road, or nothing is on the wanted one
    expect(await place({ via: [[-2.998, 40]] }, ramps)).toEqual({ rejected: "another road" });
    expect(await place({ via: [mid], road: "N-902" }, ramps)).toEqual({
      rejected: "another road",
    });
    // … or the ramps are most of it
    expect(await place({ via: [mid], lengthM: 1700 }, ramps)).toEqual({ rejected: "length" });
  });

  it("traces through the points in between, and remembers the answer for them only", async () => {
    const via: Position[] = [
      [-2.995, 40],
      [-2.985, 40],
    ];
    const asked: Position[][] = [];
    const tracer = {
      trace: async (coords: Position[]) => {
        asked.push(coords);
        return straight;
      },
    };
    const s: Stretch = { from: A, to: B, road: "N-901" };
    await placeStretch(tracer, { ...s, via });
    await placeStretch(tracer, s);
    expect(asked).toEqual([
      [A, ...via, B],
      [A, B],
    ]);
    expect(stretchKey({ ...s, via })).not.toBe(stretchKey(s));
    expect(stretchKey({ ...s, via })).not.toBe(stretchKey({ ...s, via: via.slice(1) }));
    expect(stretchKey({ ...s, via: [] })).toBe(stretchKey(s));

    expect(directionsOf({ ...s, via, both: true }).map((d) => [d.from, d.via, d.to])).toEqual([
      [A, via, B],
      [B, via.toReversed(), A],
    ]);
    expect(directionsOf({ ...s, via, both: false }).map((d) => d.via)).toEqual([via]);
  });

  it("asks less of the ends when points in between are on the road", async () => {
    const off = (m: number): Position => [A[0], A[1] + m / 110_540];
    const via: Position[] = [[-2.99, 40]];
    expect(await place({ from: off(45) })).toEqual({ rejected: "ends off the road" });
    expect(await place({ from: off(45), via })).toHaveProperty("match");
    expect(await place({ from: off(55), via })).toEqual({ rejected: "ends off the road" });
  });

  it("never takes a crossing road, and refuses a way round on one", async () => {
    // 10 km along the road, `m` of it on another one
    const over = (m: number) => {
      const [from, to]: [Position, Position] = [A, [A[0] + 0.12, A[1]]];
      const shape: Position[] = [from, [-2.94, 40], [-2.94 + m / 85_300, 40], to];
      return placeStretch(
        { trace: async () => trace(shape, [{}, { names: ["A-92"], roadClass: "motorway" }, {}]) },
        { from, to, road: "N-901" },
      );
    };
    const placed = await over(150);
    expect("match" in placed && placed.match.edges.map((e) => e.id)).toEqual([1, 3]);
    expect(await over(300)).toEqual({ rejected: "another road" });
  });

  it("refuses ends that contradict the direction the feed names", async () => {
    expect(await place({ compassDeg: 270 })).toEqual({
      rejected: "direction contradicts the ends",
    });
    // a road running east can be called southBound as a whole
    expect(await place({ compassDeg: 180 })).toHaveProperty("match");
    expect(opposed(350, 10)).toBe(false);
    expect(opposed(-170, 10)).toBe(true);
  });

  it("takes hairpins on a two-way road, but no long way round on a dual carriageway", async () => {
    const shape: Position[] = [A, [-2.99, 40.02], B];
    const bends = (e: Partial<TracedEdge>) => trace(shape, [e, e]);
    expect(await place({}, bends({ twoWay: true }))).toHaveProperty("match");
    expect(await place({}, bends({}))).toEqual({ rejected: "length" });
    // … split around a traffic island
    const island = trace(
      [A, [-2.9995, 40], ...shape.slice(1)],
      [{}, { twoWay: true }, { twoWay: true }],
    );
    expect(await place({}, island)).toHaveProperty("match");
    // the kilometre points decide where there are some
    expect(await place({ lengthM: AB_M }, bends({ twoWay: true }))).toEqual({ rejected: "length" });
  });

  it("refuses a length the kilometre points rule out", async () => {
    expect(await place({ lengthM: 5000 })).toEqual({ rejected: "length" });
    expect(plausibleLength(AB_M, AB_M)).toBe(true);
    expect(plausibleLength(AB_M * 2, AB_M)).toBe(false);
    expect(plausibleLength(AB_M * 2, AB_M, AB_M * 2)).toBe(true);
  });

  it("refuses a road beside the ends, a trace that turns round, and no trace", async () => {
    const beside = trace(
      [
        [-3, 40.001],
        [-2.98, 40.001],
      ],
      [{}],
    );
    expect(await place({}, beside)).toEqual({ rejected: "ends off the road" });
    const round = trace([A, [-2.99, 40], B], [{ id: 1 }, { id: 1 }]);
    expect(await place({}, round)).toEqual({ rejected: "doubles back" });
    expect(
      await placeStretch({ trace: async () => undefined }, { from: A, to: B, road: "N1" }),
    ).toEqual({ rejected: "no match" });
  });

  it("leaves out end edges the stretch only touches", async () => {
    // both ends lie 20 m into a long edge before and after the stretch
    const shape: Position[] = [A, [-2.99977, 40], [-2.98023, 40], B];
    const touched = trace(shape, [{ fromAlong: 0.95 }, {}, { toAlong: 0.05 }]);
    const placed = await place({}, touched);
    expect("match" in placed && placed.match.edges.map((e) => e.id)).toEqual([2]);
    // the only edge stays, however little of it is covered
    const alone = await place({}, trace([A, B], [{ fromAlong: 0.4, toAlong: 0.45 }]));
    expect("match" in alone && alone.match.edges).toHaveLength(1);
  });

  it("leaves the ramp behind an interchange open when points in between make the rest certain", async () => {
    // the last `m` metres are on an edge the stretch covers less than half of
    const ending = (m: number, s: Partial<Stretch>) => {
      const joint: Position = [B[0] - m / 85_300, 40];
      return place(s, trace([A, joint, B], [{}, { toAlong: 0.45 }]));
    };
    const ids = async (placed: ReturnType<typeof ending>) => {
      const p = await placed;
      return "match" in p && p.match.edges.map((e) => e.id);
    };
    const via: Position[] = [[-2.99, 40]];
    expect(await ids(ending(70, {}))).toEqual([1, 2]);
    expect(await ids(ending(70, { via }))).toEqual([1]);
    expect(await ids(ending(400, { via }))).toEqual([1, 2]);
  });
});
