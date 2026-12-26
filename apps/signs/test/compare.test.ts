import { describe, expect, it } from "vitest";
import { checkSign, judge } from "../src/compare.ts";
import { speedSign } from "../src/limits.ts";
import type { PlacedSign } from "../src/place.ts";
import { parseLocate, type Road, type RoadQuery } from "../src/roads.ts";
import { type Sighting, sightings } from "../src/sightings.ts";

const sign = (over: Partial<PlacedSign> = {}): PlacedSign => ({
  code: "FR:B14[30]",
  lngLat: [6.1448, 49.6032],
  facing: 180,
  sizeM: 0.6,
  seen: [],
  photos: 4,
  runs: 2,
  firstSeen: "2025-11-28T10:00:00.000Z",
  lastSeen: "2026-03-07T10:00:00.000Z",
  ...over,
});
const road = (over: Partial<Road> = {}): Road => ({
  wayId: 1,
  names: ["Rue de Hamm"],
  limitKph: 50,
  distanceM: 5,
  at: [6.1448, 49.6032],
  ends: [],
  pastEndM: 0,
  ...over,
});
/** What is ahead of the sign: this road at all of the first four spots. */
const along = (r = road()): Road[][] => [[r], [r], [r], [r]];
const limit = { kph: 30, zone: false };

describe("speedSign", () => {
  it.each([
    ["FR:B14[50]", 50, false],
    ["FR:B30", 30, true],
    ["NL:A01[30]", 30, false],
    ["NL:A01ZB[60]", 60, true],
    ["BE:C43[70]", 70, false],
    ["DE:274[100]", 100, false],
    ["DE:274.1", 30, true],
  ])("reads %s", (code, kph, zone) => {
    expect(speedSign(code)).toEqual({ kph, zone });
  });

  it.each([
    "FR:B14[30];FR:M4f", // only for some
    "FR:B33[50]", // the end of a limit
    "NL:A02[30]",
    "FR:B14[3]", // a misread
    "FR:B14[250]",
    "FR:B1",
    "maxspeed",
  ])("leaves %s alone", (code) => {
    expect(speedSign(code)).toBeUndefined();
  });
});

describe("judge", () => {
  it("keeps the road from the sign on, for the arrow on the map", () => {
    const ahead = [49.6032, 49.6033, 49.6034, 49.6035, 49.6036].map((lat) => [
      road({ at: [6.1448, lat] }),
    ]);
    const { finding } = judge(sign(), limit, ahead, []);
    // the stretch it was matched on, not all of the road ahead
    expect(finding?.line.map(([, lat]) => lat)).toEqual([49.6032, 49.6033, 49.6034, 49.6035]);
  });

  it("reports a road whose limit differs", () => {
    const verdict = judge(sign(), limit, along(), [[road()]]);
    expect(verdict).toMatchObject({
      outcome: "finding",
      finding: { wayId: 1, mapKph: 50, signKph: 30 },
    });
  });

  it("reports a road without a limit", () => {
    const verdict = judge(sign(), limit, along(road({ limitKph: undefined })), []);
    expect(verdict.outcome).toBe("finding");
    expect(verdict.finding).not.toHaveProperty("mapKph");
  });

  it("agrees when the limit starts a little after the sign", () => {
    const verdict = judge(sign(), limit, [[road()], [road({ wayId: 2, limitKph: 30 })]], []);
    expect(verdict.outcome).toBe("agrees");
  });

  it("names the road after the sign, not the one that ends there", () => {
    const next = road({ wayId: 2 });
    const verdict = judge(sign(), limit, [[road()], [road()], [next], [next], []], []);
    expect(verdict.finding?.wayId).toBe(2);
  });

  it("agrees when the map's limit starts 45 m later", () => {
    const later = road({ wayId: 2, limitKph: 30 });
    const verdict = judge(sign(), limit, [[road()], [road()], [road()], [road()], [later]], []);
    expect(verdict.outcome).toBe("agrees");
  });

  it("leaves a fork alone where the other road has the sign's limit", () => {
    const other = road({ wayId: 2, limitKph: 30, distanceM: 9 });
    expect(judge(sign(), limit, [[road(), other], [road()]], []).outcome).toBe(
      "a road beside it agrees",
    );
  });

  it("drops a road that ends before the sign", () => {
    const off = road({ pastEndM: 6 });
    expect(judge(sign(), limit, [[off], [off]], []).outcome).toBe("not beside the road");
  });

  it("drops a sign the cameras saw from a road that runs beside this one", () => {
    const service = road({ wayId: 9, names: [] });
    const verdict = judge(sign(), limit, [[service]], [[road()], [road()]]);
    expect(verdict.outcome).toBe("seen from another road");
  });

  it("keeps a side street's sign that the cameras passed", () => {
    expect(judge(sign(), limit, along(), [[], []]).outcome).toBe("finding");
  });

  it("leaves a sign to the small road that has its limit", () => {
    const main = road({ limitKph: 70, distanceM: 9 });
    const small = road({ wayId: 9, names: [], limitKph: undefined, distanceM: 6, minor: true });
    const beside = along(main).map((r) => [small, ...r]);
    // a path beside a main road says nothing
    expect(judge(sign(), limit, beside, []).finding?.wayId).toBe(1);
    const with30 = along(main).map((r) => [...r, { ...small, distanceM: 11, limitKph: 30 }]);
    expect(judge(sign(), limit, with30, []).outcome).toBe("a road beside it agrees");
    // photographed from the small road
    const cameras = [[{ ...small, distanceM: 1 }, main]];
    expect(judge(sign(), limit, along(main), cameras).outcome).toBe("seen from another road");
    // never the road a finding is about
    expect(judge(sign(), limit, along(small), []).outcome).toBe("no road along it");
  });

  it("asks for a road that goes on after the sign", () => {
    expect(judge(sign(), limit, [[road()], [road()], [road()], [], []], []).outcome).toBe(
      "its road ends there",
    );
    // it ends 16 m on: the point 30 m on still finds its end, 14 m back
    const ended = road({ pastEndM: 14 });
    expect(judge(sign(), limit, [[road()], [road()], [road()], [ended], []], []).outcome).toBe(
      "its road ends there",
    );
    // round a bend
    const bend = [[road()], [road()], [road()], [], [], [road()]];
    expect(judge(sign(), limit, bend, []).outcome).toBe("finding");
    const other = road({ wayId: 5, names: ["Rue de Bonnevoie"] });
    expect(judge(sign(), limit, [[road()], [road()], [other], [other]], []).outcome).toBe(
      "unclear at a junction",
    );
  });

  it("follows a nameless road only where its pieces touch", () => {
    const piece = (wayId: number, ends: Road["ends"]) => road({ wayId, names: [], ends });
    const [a, b, c] = [
      piece(1, [
        [6, 49],
        [6, 50],
      ]),
      piece(2, [
        [6, 50],
        [6, 51],
      ]),
      piece(3, [
        [7, 50],
        [7, 51],
      ]),
    ];
    expect(judge(sign(), limit, [[a], [a], [b], [b]], []).finding?.wayId).toBe(2);
    expect(judge(sign(), limit, [[a], [a], [c], [c]], []).outcome).toBe("unclear at a junction");
  });
});

describe("checkSign", () => {
  it("looks along the way the traffic drives, against the sign's face", async () => {
    const asked: RoadQuery[] = [];
    await checkSign(sign({ facing: 90 }), async (queries) => {
      asked.push(...queries);
      return queries.map(() => [road()]);
    });
    expect(asked.map((q) => q.heading)).toEqual([
      ...[270, 270, 270, 270, 270],
      ...[235, 305, 235, 305], // round a bend
    ]);
    const straight = asked.slice(0, 5);
    const west = straight.map((q) => q.lngLat[0]);
    expect(west).toEqual(west.toSorted((a, b) => b - a));
    expect(straight.map((q) => q.lngLat[1].toFixed(6))).toEqual(straight.map(() => "49.603200"));
  });

  it("asks nothing about signs that are too small or seen too rarely", async () => {
    const never = () => Promise.reject(new Error("asked"));
    expect(await checkSign(sign({ sizeM: 0.33 }), never)).toEqual({
      outcome: "too small for a road sign",
    });
    expect(await checkSign(sign({ photos: 2 }), never)).toEqual({ outcome: "seen too rarely" });
    expect(await checkSign(sign({ code: "FR:B14[10]" }), never)).toEqual({
      outcome: "too low for a public road",
    });
    const [works] = sightings({
      id: "a",
      run: "run",
      credit: "",
      lngLat: [6.1448, 49.603],
      takenAt: "2026-03-07T10:00:00.000Z",
      azimuth: 0,
      fieldOfView: 90,
      width: 4000,
      height: 3000,
      signs: [
        { code: "FR:B14[30]", box: [100, 200, 140, 240] },
        { code: "FR:AK5", box: [95, 150, 145, 195] },
      ],
    });
    const seen = [{ sighting: works as Sighting, distanceM: 20 }];
    expect(await checkSign(sign({ seen }), never)).toEqual({ outcome: "at roadworks" });
    expect(await checkSign(sign({ code: "FR:B1" }), never)).toBeUndefined();
  });
});

describe("parseLocate", () => {
  const query: RoadQuery = { lngLat: [6.1448, 49.6032], heading: 0, radiusM: 16 };
  const edge = (over: object = {}) => ({
    distance: 5,
    heading: 10,
    correlated_lat: 49.6032,
    correlated_lon: 6.1448,
    edge: { access: { car: true }, classification: { use: "road" } },
    edge_info: { way_id: 7, names: ["A"], speed_limit: 50 },
    ...over,
  });

  it("keeps roads for cars that run the way asked for, and knows the small ones", () => {
    const roads = parseLocate(query, {
      edges: [
        edge({ distance: 8, edge_info: { way_id: 8, speed_limit: 0 } }),
        edge(),
        edge({ distance: 9, edge_info: { way_id: 9, speed_limit: "unlimited" } }),
        edge({ heading: 190 }),
        edge({ edge: { access: { car: false }, classification: { use: "road" } } }),
        edge({
          distance: 12,
          edge: { access: { car: true }, classification: { use: "service_road" } },
          edge_info: { way_id: 10 },
        }),
      ],
    });
    expect(roads.map((r) => [r.wayId, r.limitKph, r.minor])).toEqual([
      [7, 50, undefined],
      [8, undefined, undefined],
      [9, "unlimited", undefined],
      [10, undefined, true],
    ]);
  });

  it("takes a heading just west of north as north", () => {
    expect(parseLocate(query, { edges: [edge({ heading: 351.8 })] })).toHaveLength(1);
  });

  it("measures how far the point is beyond the road's end", () => {
    const [road] = parseLocate(query, {
      edges: [edge({ heading: 0, correlated_lat: 49.6032 - 9 / 111_195 })],
    });
    expect(road?.pastEndM).toBeCloseTo(9, 1);
  });

  it("finds no road where Valhalla has none", () => {
    expect(parseLocate(query, { edges: null })).toEqual([]);
  });
});
