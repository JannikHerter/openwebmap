import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeEdgeSpeeds } from "../src/live-traffic.ts";
import { decodePolyline, lineLengthM } from "../src/polyline.ts";
import { germanTime, parseSchedule, scheduleActive } from "../src/schedule.ts";
import { type AutobahnItem, parseAutobahnItem } from "../src/sources/autobahn.ts";
import {
  type NdwSite,
  parseSiteRecord,
  parseSpeedMeasurement,
  parseTravelTime,
} from "../src/sources/ndw.ts";
import { streamRecords, type XmlNode } from "../src/xml.ts";

const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);

async function records(file: string, name: string): Promise<XmlNode[]> {
  const out: XmlNode[] = [];
  async function* chunks() {
    // feed in small chunks to exercise the streaming parser
    const text = readFileSync(fixture(file), "utf8");
    for (let i = 0; i < text.length; i += 1000) yield text.slice(i, i + 1000);
  }
  await streamRecords(chunks(), name, (n) => out.push(n));
  return out;
}

describe("schedule parsing (Autobahn texts)", () => {
  it("converts German local time to UTC (CET and CEST)", () => {
    expect(new Date(germanTime(2026, 11, 19, 7, 0)).toISOString()).toBe("2026-11-19T06:00:00.000Z");
    expect(new Date(germanTime(2026, 7, 1, 7, 0)).toISOString()).toBe("2026-07-01T05:00:00.000Z");
  });

  it("handles single-day and overnight windows", () => {
    const s = parseSchedule(["24.11.26 von 20:00 bis 05:00 Uhr"]);
    expect(scheduleActive(s, Date.parse("2026-11-24T22:00:00Z"))).toBe(true);
    expect(scheduleActive(s, Date.parse("2026-11-25T03:30:00Z"))).toBe(true);
    expect(scheduleActive(s, Date.parse("2026-11-25T05:00:00Z"))).toBe(false);
    expect(scheduleActive(s, Date.parse("2026-11-24T12:00:00Z"))).toBe(false);
  });

  it("handles date ranges", () => {
    const s = parseSchedule(["19.11.26 20:00 bis zum 21.11.26 05:00 Uhr."]);
    expect(scheduleActive(s, Date.parse("2026-11-20T12:00:00Z"))).toBe(true);
    expect(scheduleActive(s, Date.parse("2026-11-21T06:00:00Z"))).toBe(false);
  });

  it("handles recurring weekday rules including overnight tails", () => {
    const s = parseSchedule([
      "Jeden Montag, Dienstag und Freitag zwischen dem 16.11.26 und dem 27.11.26 von 21:00 bis 05:00 Uhr.",
    ]);
    // Tue 2026-11-17 22:00 local = 21:00Z → active
    expect(scheduleActive(s, Date.parse("2026-11-17T21:00:00Z"))).toBe(true);
    // Wed 2026-11-18 03:00 local (tail of Tuesday night) → active
    expect(scheduleActive(s, Date.parse("2026-11-18T02:00:00Z"))).toBe(true);
    // Wed 2026-11-18 22:00 local → Wednesday not listed
    expect(scheduleActive(s, Date.parse("2026-11-18T21:00:00Z"))).toBe(false);
    // after the end date
    expect(scheduleActive(s, Date.parse("2026-11-30T21:00:00Z"))).toBe(false);
  });

  it("returns undefined without time information", () => {
    expect(scheduleActive(parseSchedule(["Länge: 1.7 km"]), Date.now())).toBeUndefined();
  });
});

describe("Autobahn parser", () => {
  const sample = JSON.parse(readFileSync(fixture("autobahn-sample.json"), "utf8")) as Record<
    "warning" | "closure" | "roadworks",
    AutobahnItem[]
  >;

  it("parses traffic warnings with speed and delay", () => {
    const item = sample.warning[0] as AutobahnItem;
    const event = parseAutobahnItem(item, "warning", Date.parse("2026-11-19T13:00:00Z"));
    expect(event).toBeDefined();
    expect(event?.source).toBe("autobahn");
    expect(event?.road).toBe("A1");
    expect(event?.active).toBe(true);
    expect(["jam", "slow-traffic", "accident", "hazard"]).toContain(event?.kind);
    expect(event?.geometry.type).toBe("LineString");
  });

  it("only blocks closures while their time window is active", () => {
    const item = sample.closure[0] as AutobahnItem;
    const during = parseAutobahnItem(item, "closure", Date.parse("2026-11-24T01:00:00Z"));
    const before = parseAutobahnItem(item, "closure", Date.parse("2026-11-19T12:00:00Z"));
    expect(during?.kind).toBe("closure");
    expect(during?.blocking).toBe(true);
    expect(before?.blocking).toBe(false);
  });

  it("never blocks routing for roadworks", () => {
    for (const item of sample.roadworks) {
      const e = parseAutobahnItem(item, "roadworks", Date.now());
      expect(e?.kind).toBe("roadworks");
      expect(e?.blocking).toBe(false);
    }
  });
});

describe("NDW parsers", () => {
  it("parses point and itinerary sites from the site table", async () => {
    const sites = (await records("ndw-sites.xml", "measurementSiteRecord"))
      .map(parseSiteRecord)
      .filter((s): s is NdwSite => s !== undefined);
    expect(sites.map((s) => s.kind).sort()).toEqual(["itinerary", "point"]);
    const point = sites.find((s) => s.kind === "point");
    expect(point?.line).toHaveLength(2);
    const itinerary = sites.find((s) => s.kind === "itinerary");
    expect(itinerary && itinerary.kind === "itinerary" && itinerary.lengthM).toBeGreaterThan(0);
    // coordinates are [lon, lat] in the Netherlands
    for (const s of sites) {
      for (const [lon, lat] of s.line) {
        expect(lon).toBeGreaterThan(3);
        expect(lon).toBeLessThan(8);
        expect(lat).toBeGreaterThan(50);
        expect(lat).toBeLessThan(54);
      }
    }
  });

  it("averages lane speeds and skips sites without data", async () => {
    const parsed = (await records("ndw-trafficspeed.xml", "siteMeasurements")).map(
      parseSpeedMeasurement,
    );
    expect(parsed[0]?.speedKph).toBeGreaterThan(0);
    expect(parsed[1]).toBeUndefined();
  });

  it("parses travel times with reference values", async () => {
    const parsed = (await records("ndw-traveltime.xml", "siteMeasurements")).map(parseTravelTime);
    expect(parsed[0]?.durationS).toBeGreaterThan(0);
    expect(parsed[0]?.referenceS).toBeGreaterThan(0);
  });
});

describe("helpers", () => {
  it("decodes polyline6", () => {
    // Encoded with precision 6: [(lat 38.5, lon -120.2), (40.7, -120.95), (43.252, -126.453)]
    const coords = decodePolyline("_izlhA~rlgdF_{geC~ywl@_kwzCn`{nI");
    expect(coords[0]?.[0]).toBeCloseTo(-120.2, 5);
    expect(coords[0]?.[1]).toBeCloseTo(38.5, 5);
    expect(coords[2]?.[0]).toBeCloseTo(-126.453, 5);
    expect(lineLengthM(coords)).toBeGreaterThan(500_000);
  });

  it("merges edge speeds: closures win, otherwise slowest", () => {
    const a = new Map([
      [1, { speedKph: 50, origin: "a" }],
      [2, { speedKph: 0, closed: true, origin: "a" }],
    ]);
    const b = new Map([
      [1, { speedKph: 20, origin: "b" }],
      [2, { speedKph: 10, origin: "b" }],
      [3, { speedKph: 30, origin: "b" }],
    ]);
    const merged = mergeEdgeSpeeds([a, b]);
    expect(merged.get(1)?.origin).toBe("b");
    expect(merged.get(2)?.closed).toBe(true);
    expect(merged.get(3)?.speedKph).toBe(30);
  });
});

describe("NDW closures (DATEX II v3)", () => {
  it("parses closures, lane closures and validity periods", async () => {
    const { parseClosureRecord } = await import("../src/sources/ndw-closures.ts");
    const nodes = await records("ndw-closures.xml", "situationRecord");
    expect(nodes).toHaveLength(4);
    const at = (iso: string) => nodes.map((n) => parseClosureRecord(n, Date.parse(iso)));

    const [closure, lanes, junction, rerouting] = at("2026-11-20T12:00:00Z");
    expect(closure?.event.kind).toBe("closure");
    expect(closure?.event.blocking).toBe(true);
    // GML posList is "lat lon" — we store [lon, lat]
    const [lon, lat] = closure?.event.geometry.coordinates[0] as [number, number];
    expect(lon).toBeCloseTo(6.879891, 5);
    expect(lat).toBeCloseTo(52.230438, 5);
    expect(lanes?.event.kind).toBe("roadworks");
    expect(lanes?.event.blocking).toBe(false);
    expect(junction?.event.kind).toBe("closure");
    expect(rerouting).toBeUndefined();

    // after the overall end time nothing blocks
    const [later] = at("2026-12-01T12:00:00Z");
    expect(later?.event.active).toBe(false);
    expect(later?.event.blocking).toBe(false);
  });
});
