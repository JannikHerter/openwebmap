import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lambert72ToWgs84 } from "@openwebmap/shared/lambert72";
import { describe, expect, it } from "vitest";
import { type Crs, parseDatex3Record, parsePosList } from "../src/datex3.ts";
import { classifyCita } from "../src/sources/cita.ts";
import { jamEdges } from "../src/sources/situations.ts";
import { classifyVerkeerscentrum } from "../src/sources/verkeerscentrum.ts";
import type { MatchedEdge } from "../src/valhalla.ts";
import { streamRecords, type XmlNode } from "../src/xml.ts";

const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);
const NOW = Date.parse("2026-11-20T12:00:00Z");

async function parsed(file: string, crs: Crs, now = NOW) {
  const nodes: XmlNode[] = [];
  async function* text() {
    yield readFileSync(fixture(file), "utf8");
  }
  await streamRecords(text(), "situationRecord", (n) => nodes.push(n));
  return nodes.map((n) => parseDatex3Record(n, { now, defaultCrs: crs }));
}

describe("Lambert 72 (EPSG:31370) → WGS84", () => {
  // Reference values: PROJ 9 `cs2cs EPSG:31370 EPSG:4326` on points of the live Flanders feed
  const reference: Array<[x: number, y: number, lon: number, lat: number]> = [
    [172911.64, 176383.02, 4.6944349, 50.8973375],
    [155912.55, 175440.53, 4.4527833, 50.8892882],
    [69954.516, 210266.22, 3.2235899, 51.1968235],
    [157716.9, 164926.36, 4.4782054, 50.7947496],
    [192353.66, 205012.86, 4.9741094, 51.1535897],
    [105158.46, 200667.25, 3.728382, 51.1143495],
  ];
  it.each(reference)("(%d, %d) matches PROJ to < 0.1 m", (x, y, lon, lat) => {
    const [gotLon, gotLat] = lambert72ToWgs84(x, y);
    // 1e-6° ≈ 0.1 m
    expect(Math.abs(gotLon - lon)).toBeLessThan(1e-6);
    expect(Math.abs(gotLat - lat)).toBeLessThan(1e-6);
  });

  it("reads posLists in both axis orders", () => {
    expect(parsePosList("49.5 6.1 49.6 6.2", "EPSG:4326")).toEqual([
      [6.1, 49.5],
      [6.2, 49.6],
    ]);
    const [p] = parsePosList("172911.64 176383.02", "EPSG:31370");
    expect(p?.[0]).toBeCloseTo(4.6944349, 6);
  });
});

describe("DATEX II v3 situation records", () => {
  it("reads CITA records: road, destination, lanes, comments (phone numbers removed)", async () => {
    const records = await parsed("cita-situations.xml", "EPSG:4326");
    expect(records).toHaveLength(8);
    const comment = records.find((r) => r?.id === "238465-2");
    expect(comment?.roadName).toBe("A4");
    expect(comment?.destination).toBe("Autoroute d'Esch, vers Hollerich");
    expect(comment?.endsAt).toBe("2026-12-15T16:00:00+01:00");
    expect(comment?.comments[0]).toContain("Kablen");
    expect(comment?.comments[0]).not.toMatch(/GSM|621298631/);
    expect(comment?.carriageways).toEqual(["mainCarriageway"]);
    const obstruction = records.find((r) => r?.id === "225945-1");
    expect(obstruction?.constriction).toBe("lanesBlocked");
    expect(obstruction?.operationalLanes).toBe(1);
    // GML posList "lat lon" → [lon, lat]
    expect(obstruction?.lines[0]?.[0]).toEqual([6.336943, 49.48385]);
  });

  it("reads Flanders records in Lambert 72, incl. points in <latitude>/<longitude>", async () => {
    const records = await parsed("verkeerscentrum-situations.xml", "EPSG:31370");
    const jam = records.find((r) => r?.type === "AbnormalTraffic");
    expect(jam?.subtype).toBe("queuingTraffic");
    expect(jam?.queueLengthM).toBe(1822);
    const [lon, lat] = jam?.lines[0]?.[0] ?? [0, 0];
    expect(lon).toBeGreaterThan(2.5);
    expect(lon).toBeLessThan(6.5);
    expect(lat).toBeGreaterThan(49.4);
    expect(lat).toBeLessThan(51.6);
    const accident = records.find((r) => r?.type === "Accident");
    expect(accident?.lines).toEqual([]);
    expect(accident?.point?.[1]).toBeCloseTo(51.2401, 3);
    // "active" but the overall end time has passed → not in force
    const stale = records.find((r) => r?.id === "90000008-A-RNL");
    expect(stale?.validityStatus).toBe("active");
    expect(stale?.active).toBe(false);
  });
});

describe("CITA classification", () => {
  it("shows works and faults without touching routing", async () => {
    const records = await parsed("cita-situations.xml", "EPSG:4326");
    const items = records.map((r) => r && classifyCita(r, NOW));
    const works = items.find((i) => i?.event.id === "cita:238774-1");
    expect(works?.event.kind).toBe("roadworks");
    expect(works?.event.title).toBe("A6 – Travaux d'entretien");
    expect(works?.event.direction).toBe("Autoroute d'Arlon, vers Arlon");
    expect(works?.closure).toBeUndefined();
    expect(items.find((i) => i?.event.id === "cita:238487-1")?.event.kind).toBe("hazard");
  });
  it("dates each report by the publisher's version time, not by our poll", async () => {
    const records = await parsed("cita-situations.xml", "EPSG:4326");
    const times = records.map((r) => r && classifyCita(r, NOW)?.event.updatedAt);
    expect(times.filter(Boolean).every((t) => Date.parse(t as string) < NOW)).toBe(true);
    expect(new Set(times).size).toBeGreaterThan(3);
  });

  it("displays a years-old 'no operational lane' record as a closure but doesn't block", async () => {
    const records = await parsed("cita-situations.xml", "EPSG:4326");
    const record = records.find((r) => r?.id === "222918-2");
    if (!record) throw new Error("fixture record missing");
    const old = classifyCita(record, NOW);
    expect(old?.event.kind).toBe("closure");
    expect(old?.event.blocking).toBe(false);
    expect(old?.closure).toBeUndefined();
    // nor is it one for trips planned ahead
    expect(old?.event.routable).toBeUndefined();
    // the same record, freshly reported → hard closure
    const fresh = classifyCita({ ...record, startsAt: "2026-11-20T09:00:00+01:00" }, NOW);
    expect(fresh?.event.blocking).toBe(true);
    expect(fresh?.closure).toBe("hard");
    expect(fresh?.event.routable).toBe(true);
    // the apps' voice must not call a closed slip road a closed road
    expect(fresh?.event.rampOnly).toBeUndefined();
    const slipRoad = { ...record, carriageways: ["exitSlipRoad"] };
    expect(classifyCita(slipRoad, NOW)?.event.rampOnly).toBe(true);
    // not yet started → not blocking
    expect(classifyCita({ ...record, active: false }, NOW)?.closure).toBeUndefined();
  });
});

describe("Verkeerscentrum classification", () => {
  it("penalises short roadClosed records only (all records are advisory)", async () => {
    const records = await parsed("verkeerscentrum-situations.xml", "EPSG:31370");
    const record = records.find((r) => r?.subtype === "roadClosed");
    if (!record) throw new Error("fixture record missing");
    // ~4 months: big works, display only
    const long = classifyVerkeerscentrum(record, NOW);
    expect(long?.event.kind).toBe("closure");
    expect(long?.closure).toBeUndefined();
    const short = classifyVerkeerscentrum({ ...record, endsAt: "2026-12-18T23:55:00+01:00" }, NOW);
    expect(short?.closure).toBe("soft");
    // per direction: a two-way N road keeps its other direction open
    expect(short?.oneWay).toBe(true);
    // the feed draws lines against traffic; matched in driving direction
    const reversed = [...(record.lines[0] ?? [])].reverse();
    expect(short?.lines[0]).toEqual(reversed);
    expect(short?.lines[0]?.[0]).not.toEqual(record.lines[0]?.[0]);
    // the clients' on-route check needs the driving direction too
    expect(short?.event.geometry).toEqual({ type: "LineString", coordinates: reversed });
    expect(short?.event.blocking).toBe(false);
    expect(short?.event.penalized).toBe(true);
  });

  it("turns queues into slow edges, points into point events, skips empty stubs", async () => {
    const records = await parsed("verkeerscentrum-situations.xml", "EPSG:31370");
    const items = records.map((r) => r && classifyVerkeerscentrum(r, NOW));
    const jam = items.find((i) => i?.event.kind === "jam");
    expect(jam?.jamKph).toBe(20);
    expect(jam?.event.title).toBe("File");
    expect(jam?.event.description).toEqual(["Lengte: 1.8 km"]);
    const accident = items.find((i) => i?.event.kind === "accident");
    expect(accident?.event.geometry.type).toBe("Point");
    expect(accident?.lines).toEqual([]);
    // ReroutingManagement stubs without location
    expect(items.filter((i) => i === undefined)).toHaveLength(3);
  });

  it("names temporary traffic lights", async () => {
    const records = await parsed("verkeerscentrum-situations.xml", "EPSG:31370");
    const record = records.find((r) => r?.subtype === "roadClosed");
    if (!record) throw new Error("fixture record missing");
    const lights = {
      ...record,
      type: "GeneralNetworkManagement",
      subtype: "temporaryTrafficLights",
    };
    expect(classifyVerkeerscentrum(lights, NOW)?.event.title).toBe("Tijdelijke verkeerslichten");
  });

  it("caps the assumed queue speed at the road's own speed", async () => {
    const edge = (id: number, speedKph: number): MatchedEdge => ({
      id,
      wayId: id,
      lengthM: 100,
      speedKph,
      beginShapeIndex: 0,
      endShapeIndex: 1,
    });
    const item = {
      event: {
        id: "verkeerscentrum:x",
        source: "verkeerscentrum" as const,
        kind: "jam" as const,
        title: "File",
        description: [],
        active: true,
        blocking: false,
        geometry: { type: "Point" as const, coordinates: [4, 51] as [number, number] },
        updatedAt: "",
      },
      lines: [
        [
          [4, 51],
          [4, 51.01],
        ] as [number, number][],
      ],
      jamKph: 20,
      rampOnly: false,
    };
    const matcher = {
      match: async () => ({ edges: [edge(1, 100), edge(2, 12)], shape: [], lengthM: 200 }),
    };
    const edges = await jamEdges(item, matcher);
    expect(edges.get(1)?.speedKph).toBe(20);
    expect(edges.get(2)?.speedKph).toBe(12);
  });
});
