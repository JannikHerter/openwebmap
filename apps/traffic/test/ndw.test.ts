import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Position } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatchRequest } from "../src/matcher.ts";
import { lineLengthM, toPositions } from "../src/polyline.ts";
import { edgeOfPoint, type RoadPoint } from "../src/road-point.ts";
import {
  createNdwSpeedSource,
  createNdwTravelTimeSource,
  isFresh,
  MAX_VALUE_AGE_MS,
  parseDetectorSite,
  parseSpeedMeasurement,
  parseTravelTime,
  parseTravelTimeSite,
} from "../src/sources/ndw.ts";
import type { LocatedEdge, MatchResult } from "../src/valhalla.ts";
import { descendants, streamRecords, type XmlNode } from "../src/xml.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);

async function records(file: string, name: string): Promise<XmlNode[]> {
  const out: XmlNode[] = [];
  await streamRecords(createReadStream(fixture(file)), name, (n) => out.push(n));
  return out;
}

const defined = <T>(v: T | undefined): v is T => v !== undefined;

/** Two lanes measured, values for one: cars 81, vans 243 (!), trucks 74, all together 91.57. */
const RWS = "RWS01_MONICA_00D01B08D823A0200009";
const PROVINCE = "PFR07_656L_N351_O";
const HARD_SHOULDER = "RWS01_MONIBAS_0020vwc0796ra";
const NO_VEHICLES = "RWS01_MONIBAS_0010vwa0248ra";

async function detectorSites() {
  const sites = (await records("ndw-speed-sites.xml", "measurementSite")).map(parseDetectorSite);
  return new Map(sites.filter(defined).map((s) => [s.id, s]));
}

afterEach(() => vi.unstubAllGlobals());

describe("NDW detectors (DATEX II v3)", () => {
  it("reads a site's point, direction and the values that count all vehicles of a lane", async () => {
    const sites = await detectorSites();
    // the fifth, RWS01_MONICA_00D1B201140FD0050005, has no direction: it can't be placed
    expect([...sites.keys()]).toEqual([RWS, PROVINCE, HARD_SHOULDER, NO_VEHICLES]);
    expect(sites.get(RWS)).toEqual({
      id: RWS,
      position: [5.1006637, 51.978985],
      bearing: 225,
      lanes: [{ speed: "8", flow: "4" }],
      slipRoad: false,
    });
    // lane 1 and the hard shoulder, which has no number
    expect(sites.get(HARD_SHOULDER)?.lanes).toEqual([
      { speed: "2", flow: "1" },
      { speed: "4", flow: "3" },
    ]);
  });

  it("takes the speed of all vehicles, not the mean over the vehicle lengths", async () => {
    const sites = await detectorSites();
    const parsed = (await records("ndw-speed.xml", "siteMeasurements")).map((n) =>
      parseSpeedMeasurement(n, (id) => sites.get(id)?.lanes),
    );
    const measuredAt = "2026-12-24T08:45:00Z";
    expect(parsed.filter(defined)).toEqual([
      { siteId: RWS, speedKph: expect.closeTo(91.57, 6), vehicles: 14, measuredAt },
      { siteId: PROVINCE, speedKph: 91, vehicles: 2, measuredAt: expect.any(String) },
      { siteId: HARD_SHOULDER, speedKph: 76, vehicles: 1, measuredAt },
    ]);
  });

  it("weights the lanes with their vehicles", async () => {
    const node = (await records("ndw-speed.xml", "siteMeasurements"))[0] as XmlNode;
    // as if the cars' and the trucks' values were two lanes: 11 at 81 km/h, 2 at 74
    const m = parseSpeedMeasurement(node, () => [
      { speed: "5", flow: "1" },
      { speed: "7", flow: "3" },
    ]);
    expect(m?.vehicles).toBe(13);
    expect(m?.speedKph).toBeCloseTo((11 * 81 + 2 * 74) / 13, 6);
  });
});

describe("NDW travel times (DATEX II v3)", () => {
  it("reads the whole line and its length", async () => {
    const sites = (await records("ndw-traveltime-sites.xml", "measurementSite"))
      .map(parseTravelTimeSite)
      .filter(defined);
    expect(sites).toHaveLength(4);
    const site = sites.find((s) => s.id === "ABM01_1084_1086");
    expect(site?.lengthM).toBe(237.707);
    // the feed writes "lat lon"
    expect(site?.line).toHaveLength(5);
    expect(site?.line[0]).toEqual([4.849505, 52.351594]);
    // the feed's own length follows the road, the line can be a little coarser or longer
    for (const s of sites) {
      expect(lineLengthM(s.line) / s.lengthM).toBeGreaterThan(0.8);
      expect(lineLengthM(s.line) / s.lengthM).toBeLessThan(1.2);
    }
  });

  it("leaves out travel times over whole motorways", async () => {
    const [node] = await records("ndw-traveltime-sites.xml", "measurementSite");
    const length = descendants(node, "lengthAffected")[0] as XmlNode;
    length.text = "19000";
    expect(parseTravelTimeSite(node as XmlNode)?.lengthM).toBe(19_000);
    length.text = "35000";
    expect(parseTravelTimeSite(node as XmlNode)).toBeUndefined();
  });

  it("reads the time, the normal time and the quality, and skips sites without a time", async () => {
    const parsed = (await records("ndw-traveltime.xml", "siteMeasurements")).map(parseTravelTime);
    expect(parsed.filter(defined)).toHaveLength(2);
    expect(parsed.find((m) => m?.siteId === "ABM01_1084_1086")).toEqual({
      siteId: "ABM01_1084_1086",
      durationS: 36.643078,
      referenceS: 34.17289,
      quality: 32.449955,
      measuredAt: "2026-12-24T08:46:00Z",
    });
  });
});

it("keeps fresh measurements and drops ones older than 15 minutes", () => {
  const measuredAt = "2026-12-24T08:46:00Z";
  const at = Date.parse(measuredAt);
  expect(isFresh(measuredAt, at + 2 * 60_000)).toBe(true); // the feed's usual lag
  expect(isFresh(measuredAt, at + MAX_VALUE_AGE_MS)).toBe(true);
  expect(isFresh(measuredAt, at + MAX_VALUE_AGE_MS + 1)).toBe(false);
  expect(isFresh(measuredAt, at - 60_000)).toBe(true); // our clock a minute behind
  expect(isFresh("not a time", Date.now())).toBe(false);
});

describe("placing a point with a driving direction", () => {
  // a way of ~1.1 km to the north
  const way: Position[] = [
    [5, 52],
    [5, 52.01],
  ];
  const edge = (id: number, heading: number, distanceM: number): LocatedEdge => ({
    id,
    wayId: 1,
    distanceM,
    percentAlong: 0.5,
    forward: heading < 180,
    bridge: false,
    names: [],
    heading,
    use: "road",
    lengthM: 1112,
    speedKph: 90,
    speedLimitKph: 100,
    roadClass: "motorway",
    polyline: encodePolyline(way, 6),
  });
  const point = (bearing: number): RoadPoint => ({ position: [5, 52.005], bearing });

  it("takes the edge that drives the same way, not the nearest one", () => {
    const near = [edge(1, 181, 0.5), edge(2, 359, 4)];
    expect(edgeOfPoint(point(2), near)?.edges.map((e) => e.id)).toEqual([2]);
    expect(edgeOfPoint(point(180), near)?.edges.map((e) => e.id)).toEqual([1]);
    expect(edgeOfPoint(point(90), near)).toBeUndefined();
    expect(edgeOfPoint(point(0), [edge(2, 0, 16)])).toBeUndefined();
  });

  it("draws the road up to 400 m around the point, in driving direction", () => {
    const north = edgeOfPoint(point(0), [edge(2, 0, 1)])?.shape ?? [];
    expect(lineLengthM(north)).toBeGreaterThan(795);
    expect(lineLengthM(north)).toBeLessThan(805);
    const south = edgeOfPoint(point(180), [edge(1, 180, 1)])?.shape ?? [];
    expect((south[0] as Position)[1]).toBeGreaterThan((south[1] as Position)[1]);
  });
});

describe("NDW flow polls", () => {
  const CONFIG_SPEED = "snelheden_en_intensiteiten_configuratie_meetlocaties.xml.gz";
  const files: Record<string, string> = {
    [CONFIG_SPEED]: "ndw-speed-sites.xml",
    "snelheden_en_intensiteiten_meetgegevens.xml.gz": "ndw-speed.xml",
    "reistijden_configuratie_meetlocaties.xml.gz": "ndw-traveltime-sites.xml",
    "reistijden_meetgegevens.xml.gz": "ndw-traveltime.xml",
  };
  const fileOf = (url: string) => url.slice(url.lastIndexOf("/") + 1);
  const answer = (url: string) =>
    new Response(gzipSync(readFileSync(fixture(files[fileOf(url)] ?? url))));
  const START = "2026-12-24T08:48:00Z";
  const shape: Position[] = [
    [5, 52],
    [5.001, 52],
    [5.002, 52],
    [5.003, 52],
  ];
  const match = (edges: Array<[id: number, lengthM: number, speedKph: number]>): MatchResult => ({
    shape,
    lengthM: 0,
    edges: edges.map(([id, lengthM, speedKph], i) => ({
      id,
      wayId: 1,
      lengthM,
      speedKph,
      beginShapeIndex: i,
      endShapeIndex: i + 1,
    })),
  });

  /** Polls the detectors with a match per site, `edges` long. */
  async function pollSpeeds(matchOf: (site: RoadPoint & { id: string }) => MatchResult) {
    stubFetch(answer);
    const { ctx } = pollContext(START);
    Object.assign(ctx.matcher, { cachedPoint: matchOf });
    return createNdwSpeedSource().poll(ctx);
  }

  it("draws every detector under its site id, and routes only with enough vehicles", async () => {
    const ids = new Map([
      [RWS, 1],
      [PROVINCE, 2],
      [HARD_SHOULDER, 3],
    ]);
    const s = await pollSpeeds((site) => match([[ids.get(site.id) ?? 9, 500, 120]]));
    expect(s.itemCount).toBe(3);
    expect(s.matchedCount).toBe(3);
    expect(s.flow.map((f) => [f.id, f.speedKph, f.freeFlowKph])).toEqual([
      [`ndw-speed:${RWS}`, 92, 120],
      [`ndw-speed:${PROVINCE}`, 91, 120],
      [`ndw-speed:${HARD_SHOULDER}`, 76, 120],
    ]);
    // 14 vehicles; the others are one or two, maybe a truck
    const origin = `ndw-speed:${RWS}`;
    expect([...s.edgeSpeeds]).toEqual([
      [1, { speedKph: expect.closeTo(91.57, 6), freeFlowKph: 120, origin }],
    ]);
  });

  /** The first site twice more, in a jam: 14 vehicles each at 91.57, 10 (A) and 30 km/h (B). */
  const withJam =
    (carriagewayOfA = "connectingCarriageway") =>
    (url: string) => {
      const xml = readFileSync(fixture(files[fileOf(url)] ?? url), "utf8");
      const record = /(<roa:(measurementSite|siteMeasurements)(?: [^>]*)?>.*?<\/roa:\2>)/s;
      const [, one = ""] = record.exec(xml) ?? [];
      const jam = (id: string, kph: string) => one.replace(RWS, id).replace("91.57", kph);
      const a = jam("A", "10").replace("connectingCarriageway", carriagewayOfA);
      return new Response(gzipSync(xml.replace(one, one + a + jam("B", "30"))));
    };

  it("doesn't slow a motorway for the queue at its exit", async () => {
    stubFetch(withJam("exitSlipRoad"));
    const { ctx } = pollContext(START);
    const on = (use: string) => {
      const m = match([[1, 500, 120]]);
      for (const e of m.edges) e.use = use;
      Object.assign(ctx.matcher, { cachedPoint: () => m });
    };
    const source = createNdwSpeedSource();
    on("road");
    const motorway = await source.poll(ctx);
    expect(motorway.flow.some((f) => f.id === "ndw-speed:A")).toBe(true);
    expect(motorway.edgeSpeeds.get(1)?.speedKph).toBeCloseTo(2 / (1 / 91.57 + 1 / 30), 6);
    on("ramp");
    const ramp = (await source.poll(ctx)).edgeSpeeds.get(1);
    expect(ramp?.speedKph).toBeCloseTo(3 / (1 / 91.57 + 1 / 10 + 1 / 30), 6);
  });

  it("gives an edge the mean pace of its detectors", async () => {
    stubFetch(withJam());
    const { ctx } = pollContext(START);
    let lengthM = 4000;
    Object.assign(ctx.matcher, { cachedPoint: () => match([[1, lengthM, 120]]) });
    const source = createNdwSpeedSource();
    const speeds = (await source.poll(ctx)).edgeSpeeds;
    expect(speeds.get(1)?.speedKph).toBeCloseTo(3 / (1 / 91.57 + 1 / 10 + 1 / 30), 6);
    expect(speeds.get(1)?.origin).toBe("ndw-speed:A");
    // three detectors say too little about 10 km of road
    lengthM = 10_000;
    expect((await source.poll(ctx)).edgeSpeeds.size).toBe(0);
  });

  it("lets a slow stretch take the time measured", async () => {
    stubFetch(answer);
    const { ctx } = pollContext(START);
    const seen: MatchRequest[] = [];
    let edges: Parameters<typeof match>[0] = [
      [1, 100, 85],
      [2, 230, 85],
      [3, 400, 110],
    ];
    Object.assign(ctx.matcher, {
      cached: (req: MatchRequest) => {
        seen.push(req);
        return match(edges);
      },
    });
    const travel = await createNdwTravelTimeSource().poll(ctx);
    const sites = (await records("ndw-traveltime-sites.xml", "measurementSite"))
      .map(parseTravelTimeSite)
      .filter(defined);
    const slow = (await records("ndw-traveltime.xml", "siteMeasurements"))
      .map(parseTravelTime)
      .find((m) => m?.referenceS && m.referenceS / m.durationS < 0.85);
    if (!slow?.referenceS) throw new Error("the fixture has no slow travel time");
    const site = sites.find((s) => s.id === slow.siteId);

    expect(travel.itemCount).toBe(2);
    expect(seen).toHaveLength(2);
    const req = seen.find((r) => r.coords[0]?.[0] === site?.line[0]?.[0]);
    expect(req?.coords).toStrictEqual(site?.line);
    expect(req?.options).toEqual({ searchRadiusM: 30, breakageDistanceM: 8000 });
    expect(travel.flow.map((f) => toPositions(f.coords))).toEqual([shape, shape]);

    const origin = `ndw-traveltime:${slow.siteId}`;
    expect(travel.flow.map((f) => f.id)).toContain(origin);
    const speeds = travel.edgeSpeeds;
    expect(speeds.get(1)).toMatchObject({ freeFlowKph: 85, origin });
    expect(speeds.get(2)).toBe(speeds.get(1));
    expect(speeds.get(3)).toMatchObject({ freeFlowKph: 110, origin });
    // together the edges have the speed measured, each in proportion to its own
    const pace = edges.reduce((sum, [id, m]) => sum + m / (speeds.get(id)?.speedKph ?? 0), 0);
    const measuredKph = ((site?.lengthM ?? 0) / slow.durationS) * 3.6;
    expect(730 / pace).toBeCloseTo(measuredKph, 6);
    expect((speeds.get(3)?.speedKph ?? 0) / (speeds.get(1)?.speedKph ?? 1)).toBeCloseTo(
      110 / 85,
      6,
    );

    // a stretch we plan slower than that already, delay included, stays as it is
    edges = [[1, 730, measuredKph - 1]];
    expect((await createNdwTravelTimeSource().poll(ctx)).edgeSpeeds.size).toBe(0);

    // the stretch that covers most of an edge decides about it, whichever comes first
    for (const [slowM, otherM] of [
      [100, 600],
      [600, 100],
    ] as const) {
      const isSlow = (req: MatchRequest) => req.coords[0]?.[0] === site?.line[0]?.[0];
      const cached = (req: MatchRequest) => match([[1, isSlow(req) ? slowM : otherM, 85]]);
      Object.assign(ctx.matcher, { cached });
      const { edgeSpeeds } = await createNdwTravelTimeSource().poll(ctx);
      expect(edgeSpeeds.size).toBe(slowM > otherM ? 1 : 0);
    }
  });

  it("drops the speeds when a feed goes stale", async () => {
    stubFetch(answer);
    const { ctx, logs, advance } = pollContext(START);
    Object.assign(ctx.matcher, { cachedPoint: () => undefined });
    for (const source of [createNdwSpeedSource(), createNdwTravelTimeSource()]) {
      expect((await source.poll(ctx)).itemCount).toBeGreaterThan(0);
      advance(16 * 60_000);
      expect((await source.poll(ctx)).itemCount).toBe(0);
      advance(-16 * 60_000);
    }
    expect(logs).toContain("ndw-speed: ignored 3 measurements older than 15 min");
  });

  it("keeps yesterday's sites when NDW doesn't send new ones", async () => {
    let configUp = true;
    const urls = stubFetch((url) =>
      fileOf(url) === CONFIG_SPEED && !configUp ? new Response("", { status: 503 }) : answer(url),
    );
    const { ctx, logs, advance } = pollContext(START);
    Object.assign(ctx.matcher, { cachedPoint: () => undefined });
    const source = createNdwSpeedSource();
    await source.poll(ctx);
    configUp = false;
    advance(25 * 3600_000);
    await source.poll(ctx);
    expect(urls.filter((u) => fileOf(u) === CONFIG_SPEED)).toHaveLength(2);
    expect(logs.some((l) => l.startsWith("ndw: keeping the known sites"))).toBe(true);
  });

  it("asks Valhalla for a limited number of new places per poll", async () => {
    stubFetch(answer);
    const { ctx } = pollContext(START);
    const asked: string[] = [];
    Object.assign(ctx.matcher, {
      cachedPoint: () => null,
      placePoint: async (site: { id: string }) => {
        asked.push(site.id);
        if (site.id === PROVINCE) throw new Error("Valhalla is down");
        return match([[1, 500, 80]]);
      },
    });
    const s = await createNdwSpeedSource().poll(ctx);
    expect(asked).toHaveLength(3);
    expect(s.matchedCount).toBe(2);
  });
});
