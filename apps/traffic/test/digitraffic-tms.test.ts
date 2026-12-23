import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toPositions } from "../src/polyline.ts";
import {
  createDigitrafficTmsSource,
  parseTmsStations,
  type StationDirection,
  stationDirections,
  stationEdge,
  tmsSnapshot,
  withoutTurned,
} from "../src/sources/digitraffic-tms.ts";
import type { SourceContext } from "../src/sources/types.ts";
import type { Stretch } from "../src/stretch.ts";
import type { LocatedEdge, MatchedEdge } from "../src/valhalla.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const load = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const stationsJson = load("digitraffic-tms-stations.json");
const dataJson = load("digitraffic-tms-data.json");
const NOW = Date.parse("2026-12-23T12:14:00Z");

/** The turned station of the fixture, on the E18 east of Helsinki. */
const TURNED = 23119;
const KOLARI = 21407;

const edge = (id: number, heading: number, over: Partial<LocatedEdge> = {}): LocatedEdge => ({
  id,
  wayId: 1,
  distanceM: 3,
  percentAlong: 0.5,
  forward: heading < 180,
  bridge: false,
  names: ["21", "E 8"],
  heading,
  use: "road",
  lengthM: 1000,
  speedKph: 90,
  speedLimitKph: 100,
  roadClass: "trunk",
  ...over,
});

afterEach(() => vi.unstubAllGlobals());

describe("TMS stations", () => {
  it("reads the road from the name, and leaves out stations without a bearing or values", () => {
    const stations = parseTmsStations(stationsJson);
    expect(stations.find((s) => s.id === KOLARI)).toMatchObject({ road: "21", bearing: 350 });
    expect(stations.some((s) => s.id === 89)).toBe(false);
  });

  it("drops a station whose bearing contradicts its road's other stations", () => {
    const stations = parseTmsStations(stationsJson);
    expect(stations.find((s) => s.id === TURNED)?.bearing).toBe(250);
    const kept = withoutTurned(stations);
    expect(stations.filter((s) => !kept.includes(s)).map((s) => s.id)).toEqual([TURNED]);
  });
});

describe("TMS values", () => {
  const detectors = stationDirections(withoutTurned(parseTmsStations(stationsJson)), dataJson);
  const of = (id: string) => detectors.find((d) => d.id === id) as StationDirection;

  it("gives each direction its speed, and the free-flow speed the feed's share implies", () => {
    // 44 km/h, 55 % of free flow
    expect(of("23117:1")).toMatchObject({ speedKph: 44, freeFlowKph: 80, chain: "1:1" });
    expect(of("23117:2")).toMatchObject({ speedKph: 46, freeFlowKph: 61, chain: "1:2" });
    // direction 2 drives against the bearing
    const [east, north] = of("23117:1").heading;
    expect(of("23117:2").heading[0]).toBeCloseTo(-east, 6);
    expect(of("23117:2").heading[1]).toBeCloseTo(-north, 6);
  });

  it("has no speed for a direction without vehicles", () => {
    expect(of("20016:1").speedKph).toBeUndefined();
    const few = structuredClone(dataJson);
    for (const s of few.stations)
      for (const v of s.sensorValues) if (v.name.startsWith("OHITUKSET")) v.value = 24;
    const none = stationDirections(parseTmsStations(stationsJson), few);
    expect(none.every((d) => d.speedKph === undefined)).toBe(true);
  });
});

describe("a station's road", () => {
  const d = { road: "21", heading: [0, 1] as [number, number] };

  it("is the edge with its number that heads its way", () => {
    expect(stationEdge(d, [edge(2, 180), edge(1, 20)])?.id).toBe(1);
    expect(stationEdge(d, [edge(1, 340)])?.id).toBe(1);
  });

  it("is never the other direction, a crossing road, a ramp or a road with another number", () => {
    expect(stationEdge(d, [edge(2, 170)])).toBeUndefined();
    expect(stationEdge(d, [edge(2, 80)])).toBeUndefined();
    expect(stationEdge(d, [edge(2, 0, { use: "ramp" })])).toBeUndefined();
    expect(stationEdge(d, [edge(2, 0, { names: ["E 8", "Kolarintie"] })])).toBeUndefined();
  });
});

describe("TMS flow", () => {
  const way: Position[] = [
    [23.8675, 67.245],
    [23.8675, 67.285],
  ];
  const kolari = stationDirections(
    parseTmsStations(stationsJson).filter((s) => s.id === KOLARI),
    dataJson,
  );
  const matcherWith = (over: Partial<LocatedEdge>) => ({
    place: async () => undefined,
    locate: async () => [
      edge(1, 0, { polyline: encodePolyline(way, 6), forward: true, ...over }),
      edge(2, 180, { polyline: encodePolyline(way, 6), forward: false, ...over }),
    ],
  });

  it("puts each direction on its own edge, slowed against the station's free-flow speed", async () => {
    const s = await tmsSnapshot(kolari, matcherWith({}), NOW);
    expect(s).toMatchObject({ itemCount: 2, matchedCount: 2 });
    // northbound 72 km/h of 94, southbound 81 of 93: only the first is slow
    expect([...s.edgeSpeeds]).toEqual([
      [1, { speedKph: 72, freeFlowKph: 94, origin: `digitraffic-tms:${KOLARI}:1` }],
    ]);
    const lines = new Map(s.flow.map((f) => [f.id, toPositions(f.coords)]));
    const north = lines.get(`digitraffic-tms:${KOLARI}:1`) as Position[];
    const south = lines.get(`digitraffic-tms:${KOLARI}:2`) as Position[];
    // drawn the way it drives, at most 1.5 km to each side
    expect((north.at(-1)?.[1] ?? 0) - (north[0]?.[1] ?? 0)).toBeCloseTo(3000 / 111_195, 3);
    expect((south.at(-1)?.[1] ?? 0) - (south[0]?.[1] ?? 0)).toBeCloseTo(-3000 / 111_195, 3);
  });

  it("measures against the limit when it is lower than the free-flow speed", async () => {
    const s = await tmsSnapshot(kolari, matcherWith({ speedLimitKph: 80 }), NOW);
    expect(s.edgeSpeeds.size).toBe(0);
    expect(s.flow.every((f) => f.freeFlowKph === 80 && f.level === "free")).toBe(true);
  });

  it("draws a long edge without slowing all of it", async () => {
    const s = await tmsSnapshot(kolari, matcherWith({ lengthM: 9000 }), NOW);
    expect(s.flow.length).toBe(2);
    expect(s.edgeSpeeds.size).toBe(0);
  });

  it("covers the road between two stations when it is certain, else their own edges", async () => {
    // on the E18 in Espoo, 1.8 km apart, slow in both directions at one of them
    const pair = stationDirections(
      parseTmsStations(stationsJson).filter((s) => s.id === 23103 || s.id === 23117),
      dataJson,
    );
    const edgeOf = (id: number): MatchedEdge => ({
      id,
      wayId: id,
      lengthM: 900,
      speedKph: 80,
      speedLimitKph: 80,
      roadClass: "motorway",
      beginShapeIndex: 0,
      endShapeIndex: 1,
    });
    const asked: Stretch[] = [];
    const matcher = {
      locate: async () => [],
      place: async (stretch: Stretch) => {
        asked.push(stretch);
        const id = asked.length * 10;
        return {
          edges: [edgeOf(id + 1), edgeOf(id + 2)],
          shape: [stretch.from, stretch.to],
          lengthM: 1800,
        };
      },
    };
    const s = await tmsSnapshot(pair, matcher, NOW);
    // one link per direction, each the way it drives, on the stations' road
    expect(asked.map((a) => a.road)).toEqual(["1", "1"]);
    expect(asked[1]).toMatchObject({ from: asked[0]?.to, to: asked[0]?.from });
    expect(s).toMatchObject({ matchedCount: 4, itemCount: 4 });
    // only the half next to the slow station is slow
    expect(s.edgeSpeeds.size).toBe(2);
    const unsure = await tmsSnapshot(pair, { ...matcher, place: async () => undefined }, NOW);
    expect(unsure).toMatchObject({ matchedCount: 0, flow: [] });
  });

  it("ignores old values", async () => {
    const s = await tmsSnapshot(kolari, matcherWith({}), NOW + 20 * 60_000);
    expect(s).toMatchObject({ itemCount: 0, flow: [] });
  });

  it("asks for the stations once a day, and keeps them when that fails", async () => {
    const { ctx, advance, logs } = pollContext("2026-12-23T12:14:00Z");
    const withLocate = {
      ...ctx,
      matcher: { locate: async () => [], place: async () => undefined },
    } as unknown as SourceContext;
    let broken = false;
    const urls = stubFetch((url) => {
      if (url.endsWith("/data")) return Response.json(dataJson);
      return broken ? new Response("", { status: 503 }) : Response.json(stationsJson);
    });
    const source = createDigitrafficTmsSource();
    const first = await source.poll(withLocate);
    expect(first.itemCount).toBeGreaterThan(5);
    advance(60_000);
    await source.poll(withLocate);
    expect(urls.filter((u) => u.endsWith("/stations")).length).toBe(1);
    broken = true;
    advance(24 * 3600_000);
    await source.poll(withLocate);
    expect(logs.join()).toContain("keeping the known stations");
  });
});
