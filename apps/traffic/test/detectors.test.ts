import type { Position } from "@openwebmap/shared";
import { distanceM, EARTH_RADIUS_M } from "@openwebmap/shared/geo";
import { describe, expect, it } from "vitest";
import type { MatchRequest } from "../src/matcher.ts";
import { cutLine, toPositions } from "../src/polyline.ts";
import {
  chainDirection,
  chainHeadings,
  type Detector,
  detectorSnapshot,
  laneHeading,
  linkDetectors,
  MAX_SNAP_M,
  REACH_M,
} from "../src/sources/detectors.ts";
import type { MatchedEdge, MatchResult } from "../src/valhalla.ts";

/** Metres per degree of latitude, as `distanceM` measures them. */
const M_PER_DEG = (EARTH_RADIUS_M * Math.PI) / 180;
/** A point `north` metres north and `east` metres east of 51°N 4°E. */
const at = (north: number, east = 0): Position => [
  4 + east / (M_PER_DEG * Math.cos((51 * Math.PI) / 180)),
  51 + north / M_PER_DEG,
];
const NORTH: [number, number] = [0, 1];
const SOUTH: [number, number] = [0, -1];

const NOW = Date.parse("2026-12-09T09:05:00Z");
const detector = (id: string, north: number, heading = NORTH, speedKph?: number): Detector => ({
  id,
  chain: heading === NORTH ? "n" : "s",
  position: at(north),
  heading,
  ...(speedKph !== undefined ? { speedKph, measuredAt: "2026-12-09T09:00:00.000Z" } : {}),
});

describe("laneHeading", () => {
  it("drives with the lanes running from right to left", () => {
    // rightmost lane east, next ones 3.5 m further west: driving north
    const h = laneHeading([at(0, 7), at(0, 3.5), at(0, 0)]);
    expect(h?.[0]).toBeCloseTo(0);
    expect(h?.[1]).toBeCloseTo(1);
    // rightmost lane west: driving south
    expect(laneHeading([at(0, 0), at(0, 3.5)])?.[1]).toBeCloseTo(-1);
  });

  it("gives no direction for one lane or lanes that aren't one cross-section", () => {
    expect(laneHeading([at(0)])).toBeUndefined();
    expect(laneHeading([at(0, 0), at(0, 0.5)])).toBeUndefined();
    expect(laneHeading([at(0, 0), at(0, 30)])).toBeUndefined();
  });
});

describe("chainDirection", () => {
  // a north–south motorway: one carriageway 15 m east of the other, `along` growing northwards
  const east = [0, 1000, 2000].map((n) => ({ position: at(n, 15), along: n }));
  const west = [0, 1000, 2000].map((n) => ({ position: at(n, 0), along: n }));

  it("finds the direction from the opposite carriageway on the left", () => {
    expect(chainDirection(east, west)).toBe(1); // drives north, towards growing `along`
    expect(chainDirection(west, east)).toBe(-1);
  });

  it("gives up without an opposite carriageway nearby", () => {
    const far = west.map((p) => ({ ...p, position: at(p.along, -500) }));
    expect(chainDirection(east, far)).toBeUndefined();
    expect(chainDirection(east.slice(0, 1), west)).toBeUndefined();
  });

  it("turns the road's direction into headings", () => {
    const headings = chainHeadings(west, -1);
    for (const h of headings.values()) expect(h[1]).toBeCloseTo(-1);
    expect(headings.size).toBe(3);
  });
});

describe("linkDetectors", () => {
  it("links each detector to the nearest one downstream on its carriageway", () => {
    const a = detector("a", 0);
    const b = detector("b", 1000);
    const c = detector("c", 2500);
    const far = detector("far", 9000);
    const south = detector("s", 500, SOUTH);
    const links = linkDetectors([c, a, south, b, far]);
    expect(links.map((l) => `${l.from.id}>${l.to.id}`).sort()).toEqual(["a>b", "b>c"]);
    // offsetM is equirectangular: within 1% of the great-circle distance
    expect(links.find((l) => l.from === a)?.distanceM).toBeCloseTo(1000, -2);
  });

  it("doesn't link a detector heading the other way", () => {
    const a = detector("a", 0);
    const back: Detector = { ...detector("b", 1000, SOUTH), chain: "n" };
    expect(linkDetectors([a, back])).toEqual([]);
  });
});

describe("cutLine", () => {
  it("cuts a line at exact distances", () => {
    const line = [at(0), at(1000), at(2000)];
    const cut = cutLine(line, 500, 1500);
    expect(cut).toHaveLength(3);
    expect(distanceM(cut[0] as Position, at(500))).toBeLessThan(0.5);
    expect(distanceM(cut[2] as Position, at(1500))).toBeLessThan(0.5);
    expect(cutLine(line, 3000, 4000)).toEqual([]);
  });
});

/** A straight northbound match from `fromM` to `toM` in edges of `edgeM`. */
function straightMatch(fromM: number, toM: number, edgeM: number): MatchResult {
  const edges: MatchedEdge[] = [];
  const shape: Position[] = [at(fromM)];
  for (let pos = fromM, i = 0; pos < toM; pos += edgeM, i++) {
    const len = Math.min(edgeM, toM - pos);
    shape.push(at(pos + len));
    edges.push({
      id: 100 + i,
      wayId: 1,
      lengthM: len,
      speedKph: 110,
      speedLimitKph: 120,
      roadClass: "motorway",
      beginShapeIndex: i,
      endShapeIndex: i + 1,
    });
  }
  return { edges, shape, lengthM: toM - fromM };
}

describe("detectorSnapshot", () => {
  const matcher = (byStart: Map<number, MatchResult>, cachedOnly = false) => {
    const lookup = (req: MatchRequest) =>
      byStart.get(Math.round((((req.coords[0] as Position)[1] - 51) * M_PER_DEG) / 100) * 100);
    return {
      cached: (req: MatchRequest) => (cachedOnly ? lookup(req) : null),
      match: async (req: MatchRequest) => lookup(req),
    };
  };

  it("gives each detector the road halfway to its neighbour and slows only slow edges", async () => {
    const a = detector("a", 0, NORTH, 40); // jam
    const b = detector("b", 2000, NORTH, 110); // free flow
    const snapshot = await detectorSnapshot(
      "miv",
      [a, b],
      matcher(new Map([[0, straightMatch(0, 2000, 500)]])),
      NOW,
    );
    expect(snapshot.itemCount).toBe(2);
    expect(snapshot.matchedCount).toBe(2);
    const flow = new Map(snapshot.flow.map((f) => [f.id, f]));
    expect(flow.get("miv:a>b:from")).toMatchObject({
      speedKph: 40,
      level: "slow",
      freeFlowKph: 120,
    });
    expect(flow.get("miv:a>b:to")).toMatchObject({ speedKph: 110, level: "free" });
    // a's half: the first two edges (1 km); b at 110 km/h doesn't slow its edges
    expect([...snapshot.edgeSpeeds.keys()]).toEqual([100, 101]);
    expect(snapshot.edgeSpeeds.get(100)).toMatchObject({ speedKph: 40, origin: "miv:a>b:from" });
  });

  it("never makes a road faster than Valhalla plans with", async () => {
    // 120 allowed, but Valhalla plans with 60 (a slip road), 90 and 100
    const match = straightMatch(0, 2000, 500);
    [60, 90, 100].forEach((kph, i) => {
      (match.edges[i] as MatchedEdge).speedKph = kph;
    });
    const snapshot = await detectorSnapshot(
      "miv",
      [detector("a", 0, NORTH, 90), detector("b", 2000, NORTH, 90)],
      matcher(new Map([[0, match]])),
      NOW,
    );
    expect([...snapshot.edgeSpeeds.keys()]).toEqual([102, 103]);
  });

  it("covers at most REACH_M from each detector on a long link", async () => {
    const a = detector("a", 0, NORTH, 20);
    const b = detector("b", 4000, NORTH, 20);
    const snapshot = await detectorSnapshot(
      "cita-flow",
      [a, b],
      matcher(new Map([[0, straightMatch(0, 4000, 500)]])),
      NOW,
    );
    // 8 edges of 500 m: 3 from each end (1.5 km), the 2 in the middle unknown
    expect([...snapshot.edgeSpeeds.keys()].sort()).toEqual([100, 101, 102, 105, 106, 107]);
    const after = snapshot.flow.find((f) => f.id === "cita-flow:a>b:from");
    if (!after) throw new Error("no detector segment");
    const end = toPositions(after.coords.subarray(-2))[0];
    if (!end) throw new Error("empty detector segment");
    expect(distanceM(end, at(REACH_M))).toBeLessThan(1);
  });

  it("ignores values older than MAX_VALUE_AGE_MS", async () => {
    const stale = { ...detector("a", 0, NORTH, 20), measuredAt: "2026-12-09T08:40:00.000Z" };
    const snapshot = await detectorSnapshot(
      "miv",
      [stale, detector("b", 2000, NORTH, 110)],
      matcher(new Map([[0, straightMatch(0, 2000, 500)]])),
      NOW,
    );
    expect(snapshot.itemCount).toBe(1);
    expect(snapshot.edgeSpeeds.size).toBe(0);
    expect(snapshot.flow.map((f) => f.id)).toEqual(["miv:a>b:to"]);
  });

  it("drops a match that runs beside its detectors (the opposite carriageway)", async () => {
    const beside = (eastM: number): MatchResult => ({
      ...straightMatch(0, 2000, 500),
      shape: [0, 500, 1000, 1500, 2000].map((n) => at(n, eastM)),
    });
    const run = (eastM: number) =>
      detectorSnapshot(
        "miv",
        [detector("a", 0, NORTH, 40), detector("b", 2000, NORTH, 40)],
        matcher(new Map([[0, beside(eastM)]])),
        NOW,
      );
    const opposite = await run(14); // the wrong carriageway of the E313 ran 13.8 m away
    expect(opposite.flow).toEqual([]);
    expect(opposite.edgeSpeeds.size).toBe(0);
    expect(opposite.matchedCount).toBe(0);
    expect((await run(MAX_SNAP_M - 2)).matchedCount).toBe(2); // a wide lane: still the road
  });

  it("lets a detector allow more room (tunnels), on both ends of the link", async () => {
    const beside: MatchResult = {
      ...straightMatch(0, 2000, 500),
      shape: [0, 500, 1000, 1500, 2000].map((n) => at(n, 15)),
    };
    const run = (fromM?: number, toM?: number) => {
      const a = { ...detector("a", 0, NORTH, 40), ...(fromM ? { maxSnapM: fromM } : {}) };
      const b = { ...detector("b", 2000, NORTH, 40), ...(toM ? { maxSnapM: toM } : {}) };
      return detectorSnapshot("cita-flow", [a, b], matcher(new Map([[0, beside]])), NOW);
    };
    expect((await run(20, 20)).matchedCount).toBe(2);
    expect((await run(20)).matchedCount).toBe(0);
    expect((await run(undefined, 20)).matchedCount).toBe(0);
    // a stale value doesn't lose the allowance: the neighbour's speed is still drawn
    const stale = {
      ...detector("a", 0, NORTH, 40),
      measuredAt: "2026-12-09T08:00:00.000Z",
      maxSnapM: 20,
    };
    const b = { ...detector("b", 2000, NORTH, 40), maxSnapM: 20 };
    const snap = await detectorSnapshot(
      "cita-flow",
      [stale, b],
      matcher(new Map([[0, beside]])),
      NOW,
    );
    expect(snap.matchedCount).toBe(1);
  });

  it("skips links without values and links it can't match, keeps the budget", async () => {
    const quiet = [detector("a", 0), detector("b", 1000)]; // no values (night)
    expect((await detectorSnapshot("miv", quiet, matcher(new Map()), NOW)).flow).toEqual([]);

    const unmatched = await detectorSnapshot(
      "miv",
      [detector("a", 0, NORTH, 50), detector("b", 1000, NORTH, 50)],
      matcher(new Map()),
      NOW,
    );
    expect(unmatched.matchedCount).toBe(0);
    expect(unmatched.unmatched).toEqual([]);

    const budget = { remaining: 0 };
    const pending = await detectorSnapshot(
      "miv",
      [detector("a", 0, NORTH, 50), detector("b", 1000, NORTH, 50)],
      matcher(new Map([[0, straightMatch(0, 1000, 500)]])),
      NOW,
      budget,
    );
    expect(pending.pending).toBe(1);
    const cached = await detectorSnapshot(
      "miv",
      [detector("a", 0, NORTH, 50), detector("b", 1000, NORTH, 50)],
      matcher(new Map([[0, straightMatch(0, 1000, 500)]]), true),
      NOW,
      budget,
    );
    expect(cached.matchedCount).toBe(2);
  });
});
