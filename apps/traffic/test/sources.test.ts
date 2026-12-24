import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrafficEvent } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import type { MatchRequest } from "../src/matcher.ts";
import { toPositions } from "../src/polyline.ts";
import { germanTime, parseSchedule, scheduleActive } from "../src/schedule.ts";
import { type AutobahnItem, parseAutobahnItem } from "../src/sources/autobahn.ts";
import {
  isFresh,
  MAX_VALUE_AGE_MS,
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

  it.each([
    // the night has an hour less: 05:00 is CEST
    {
      night: "27.03.27",
      nextDay: "28.03.27",
      start: "2027-03-27T19:00Z",
      end: "2027-03-28T03:00Z",
    },
    // the night has an hour more: 05:00 is CET
    {
      night: "30.10.27",
      nextDay: "31.10.27",
      start: "2027-10-30T18:00Z",
      end: "2027-10-31T04:00Z",
    },
  ])("ends at the clock's 05:00 when the clocks change in the night of $night", (t) => {
    const [startsAt, endsAt] = [Date.parse(t.start), Date.parse(t.end)];
    const single = parseSchedule([`${t.night} von 20:00 bis 05:00 Uhr`]);
    expect(single.windows).toEqual([{ start: startsAt, end: endsAt }]);

    const nightly = `Jeden Tag zwischen dem ${t.night} und dem ${t.night} von 20:00 bis 05:00 Uhr`;
    expect(parseSchedule([nightly])).toMatchObject({ startsAt, endsAt });
    // a window on the day of the change itself, after it
    const sameDay = `Jeden Tag zwischen dem ${t.nextDay} und dem ${t.nextDay} von 05:00 bis 22:00 Uhr`;
    expect(parseSchedule([sameDay]).startsAt).toBe(endsAt);
  });

  it("does not take a window in the hour the clocks skip for an overnight one", () => {
    const s = parseSchedule(["28.03.27 von 02:00 bis 03:00 Uhr"]);
    expect(scheduleActive(s, Date.parse("2027-03-28T12:00:00Z"))).toBe(false);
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

  it("takes the road from the list it came from, not from a ramp item's title", () => {
    const item = { ...(sample.warning[0] as AutobahnItem), title: "BW-Prüfung (Anschlussstelle)" };
    const at = Date.parse("2026-11-19T13:00:00Z");
    expect(parseAutobahnItem(item, "warning", at, "A3")?.road).toBe("A3");
    expect(parseAutobahnItem(item, "warning", at)?.road).toBeUndefined();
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

  it("keeps fresh measurements and drops ones older than 15 minutes", async () => {
    const speed = (await records("ndw-trafficspeed.xml", "siteMeasurements")).map(
      parseSpeedMeasurement,
    )[0];
    const travel = (await records("ndw-traveltime.xml", "siteMeasurements")).map(
      parseTravelTime,
    )[0];
    for (const m of [speed, travel]) {
      if (!m) throw new Error("fixture has no measurement");
      const at = Date.parse(m.measuredAt);
      expect(isFresh(m.measuredAt, at + 2 * 60_000)).toBe(true); // the feed's usual lag
      expect(isFresh(m.measuredAt, at + MAX_VALUE_AGE_MS)).toBe(true);
      expect(isFresh(m.measuredAt, at + MAX_VALUE_AGE_MS + 1)).toBe(false);
      expect(isFresh(m.measuredAt, at + 3 * 3600_000)).toBe(false); // a jam from hours ago
      expect(isFresh(m.measuredAt, at - 60_000)).toBe(true); // our clock a minute behind
    }
    expect(isFresh("not a time", Date.now())).toBe(false);
  });
});

describe("NDW closures (DATEX II v3)", () => {
  it("parses closures, lane closures, validity, compliance and suspension", async () => {
    const { parseClosureRecord } = await import("../src/sources/ndw-closures.ts");
    const nodes = await records("ndw-closures.xml", "situationRecord");
    expect(nodes).toHaveLength(6);
    const at = (iso: string) => nodes.map((n) => parseClosureRecord(n, Date.parse(iso)));

    const [closure, lanes, junction, rerouting, advisory, suspended] = at("2026-11-20T12:00:00Z");
    if (!closure) throw new Error("closure record not parsed");
    expect(closure.event.kind).toBe("closure");
    expect(closure.event.blocking).toBe(true);
    // GML posList is "lat lon" — we store [lon, lat]
    const [lon, lat] = closure.event.geometry.coordinates[0] as [number, number];
    expect(lon).toBeCloseTo(6.879891, 5);
    expect(lat).toBeCloseTo(52.230438, 5);
    expect(lanes?.event.kind).toBe("roadworks");
    expect(lanes?.event.blocking).toBe(false);
    expect(junction?.event.kind).toBe("closure");
    // advisory rerouting (real record) is not a closure at all
    expect(rerouting).toBeUndefined();
    // advisory closure: shown, but never blocks or penalizes routing
    expect(advisory?.event.kind).toBe("closure");
    expect(advisory?.event.active).toBe(true);
    expect(advisory?.event.blocking).toBe(false);
    expect(advisory?.event.penalized).toBeUndefined();
    // codes, not Dutch texts: the app translates them
    expect(closure.event.measure).toBe("carriagewayClosures");
    expect(closure.event.cause).toBe("roadMaintenance");
    expect(closure.event.description).toEqual(["Gemeente Enschede"]);
    expect(junction?.event.rampOnly).toBe(true);
    expect(advisory?.event.advisory).toBe(true);
    expect(closure.event.advisory).toBeUndefined();
    // suspended measure: not active
    expect(suspended?.event.active).toBe(false);
    expect(suspended?.event.blocking).toBe(false);

    // after the overall end time nothing blocks
    const [later] = at("2026-12-01T12:00:00Z");
    expect(later?.event.active).toBe(false);
    expect(later?.event.blocking).toBe(false);
  });

  it("trusts national records, penalizes multi-year and long public-event municipal records", async () => {
    const { trustOf } = await import("../src/sources/ndw-closures.ts");
    const day = 86_400_000;
    const t0 = Date.parse("2026-11-20T00:00:00Z");
    // Rijkswaterstaat: hard, even open-ended (incident closures)
    expect(trustOf("NLRWS_0005421208_1", "NLRWS", "accident", t0, Number.NaN)).toBe("hard");
    expect(
      trustOf(
        "RWS01_M1",
        "MN-N [RWS Midden-Nederland District Noord]",
        "roadMaintenance",
        t0,
        t0 + 800 * day,
      ),
    ).toBe("hard");
    // municipality: a few weeks of roadworks is hard, years (or open-ended) is soft
    expect(trustOf("NDW18_a", "Gemeente Enschede", "roadMaintenance", t0, t0 + 30 * day)).toBe(
      "hard",
    );
    expect(trustOf("NDW18_b", "Gemeente Enschede", "roadMaintenance", t0, t0 + 800 * day)).toBe(
      "soft",
    );
    expect(trustOf("NDW18_c", "Gemeente X", "roadMaintenance", t0, Number.NaN)).toBe("soft");
    // e.g. "Raadhuisplein, publicEvent until 2040" — a recurring market, not a 24/7 closure
    expect(
      trustOf("NDW18_925ce939", "Gemeente Drimmelen", "publicEvent", t0, Date.parse("2040-12-26")),
    ).toBe("soft");
    expect(trustOf("NDW18_d", "Gemeente Y", "publicEvent", t0, t0 + 2 * day)).toBe("hard");
  });
});

describe("closureEdges (two-way streets)", () => {
  type Edge = import("../src/valhalla.ts").MatchedEdge;
  const edge = (id: number, wayId: number, use = "road"): Edge => ({
    id,
    wayId,
    lengthM: 100,
    speedKph: 50,
    use,
    beginShapeIndex: 0,
    endShapeIndex: 1,
  });
  const line: [number, number][] = [
    [5.0, 52.0],
    [5.0, 52.001],
    [5.0, 52.002],
  ];
  /** Fake matcher: answers depending on whether the trace runs north (forward) or south. */
  function fakeMatcher(forward: Edge[], reverse: Edge[] | undefined) {
    const calls: string[] = [];
    return {
      calls,
      async match(req: { coords: [number, number][] }) {
        const north = (req.coords[req.coords.length - 1]?.[1] ?? 0) > (req.coords[0]?.[1] ?? 0);
        calls.push(north ? "forward" : "reverse");
        const edges = north ? forward : reverse;
        return edges ? { edges, shape: req.coords, lengthM: 200 } : undefined;
      },
    };
  }
  async function closureFor(rampOnly = false, blocking = true) {
    const { closureEdges } = await import("../src/sources/ndw-closures.ts");
    const closure = {
      event: {
        id: "ndw-closures:test",
        source: "ndw-closures" as const,
        kind: "closure" as const,
        title: "t",
        description: [],
        active: true,
        blocking,
        ...(blocking ? {} : { penalized: true }),
        geometry: { type: "LineString" as const, coordinates: line },
        updatedAt: "",
      },
      lines: [line],
      rampOnly,
    };
    return { closure, closureEdges };
  }

  it("closes both directions of a two-way street (same OSM ways)", async () => {
    const { closure, closureEdges } = await closureFor();
    const m = fakeMatcher([edge(1, 100), edge(2, 101)], [edge(11, 101), edge(12, 100)]);
    const r = await closureEdges(closure, m);
    expect([...r.edges.keys()].sort((a, b) => a - b)).toEqual([1, 2, 11, 12]);
    expect([...r.edges.values()].every((s) => s.closed && s.speedKph === 0)).toBe(true);
    expect(m.calls).toEqual(["forward", "reverse"]);
    // and names the road of both, for the apps
    const road: [number, number][] = [line[0] as [number, number], line[1] as [number, number]];
    const south: [number, number][] = [line[2] as [number, number], line[1] as [number, number]];
    expect((closure.event as TrafficEvent).closedRoads).toEqual([
      encodePolyline(road, 6),
      encodePolyline(south, 6),
    ]);
  });

  it("keeps the other carriageway of a dual carriageway open (different OSM ways)", async () => {
    const { closure, closureEdges } = await closureFor();
    const r = await closureEdges(closure, fakeMatcher([edge(1, 100)], [edge(21, 200)]));
    expect([...r.edges.keys()]).toEqual([1]);
  });

  it("handles one-way streets (reverse trace doesn't match)", async () => {
    const { closure, closureEdges } = await closureFor();
    const r = await closureEdges(closure, fakeMatcher([edge(1, 100)], undefined));
    expect([...r.edges.keys()]).toEqual([1]);
    expect(r.applied).toBe(true);
  });

  it("closes only what lies on a line without a driving direction (maxSnapM)", async () => {
    const { closure, closureEdges } = await closureFor();
    const at = (lon: number, from: number, to: number): [number, number][] => [
      [lon, from],
      [lon, to],
    ];
    // north: 10 m of the main road at the start, the closed road, and a detour 70 m beside it
    const north = {
      edges: [
        { ...edge(1, 100), lengthM: 10, beginShapeIndex: 0, endShapeIndex: 1 },
        { ...edge(2, 101), beginShapeIndex: 2, endShapeIndex: 3 },
        { ...edge(3, 102), beginShapeIndex: 4, endShapeIndex: 5 },
        { ...edge(4, 103), beginShapeIndex: 6, endShapeIndex: 7 },
      ],
      shape: [
        ...at(5.0, 52.0, 52.0001),
        ...at(5.0, 52.0001, 52.001),
        ...at(5.001, 52.001, 52.0015),
        ...at(5.0, 52.0015, 52.002),
      ],
      lengthM: 220,
    };
    // south: the other carriageway, 30 m to the side
    const south = {
      edges: [{ ...edge(9, 200), lengthM: 220 }],
      shape: at(5.00045, 52.002, 52.0),
      lengthM: 220,
    };
    const matcher = {
      match: async (req: { coords: [number, number][] }) =>
        (req.coords.at(-1)?.[1] ?? 0) > (req.coords[0]?.[1] ?? 0) ? north : south,
    };
    const near = await closureEdges(closure, matcher, { maxSnapM: 12 });
    expect([...near.edges.keys()]).toEqual([2, 4]);
    // close enough, the way back is closed too, whatever OSM way it is
    const wide = await closureEdges(closure, matcher, { maxSnapM: 35 });
    expect([...wide.edges.keys()].sort()).toEqual([2, 4, 9]);
    // a closure of one direction leaves the way back alone
    const oneWay = await closureEdges(closure, matcher, { maxSnapM: 35, oneWay: true });
    expect([...oneWay.edges.keys()]).toEqual([2, 4]);
  });

  it("ramp-only records close only ramp edges and don't count as matched otherwise", async () => {
    const { closure, closureEdges } = await closureFor(true);
    const none = await closureEdges(closure, fakeMatcher([edge(1, 100)], undefined));
    expect(none.edges.size).toBe(0);
    expect(none.applied).toBe(false);
    expect(closure.event).not.toHaveProperty("closedRoads");
    const ramp = await closureEdges(
      closure,
      fakeMatcher([edge(1, 100), edge(2, 101, "ramp")], undefined),
    );
    expect([...ramp.edges.keys()]).toEqual([2]);
    expect(ramp.applied).toBe(true);
  });

  it("finds the road of a closure that is only scheduled", async () => {
    const { placeScheduled } = await import("../src/sources/ndw-closures.ts");
    const { closure } = await closureFor();
    const at = (more: Partial<TrafficEvent>) => ({
      ...closure,
      event: { ...(closure.event as TrafficEvent), ...more },
    });
    const planned = at({ active: false, blocking: false, routable: true });
    const shownOnly = at({ active: false, blocking: false });
    const m = fakeMatcher([edge(1, 100)], undefined);
    // the feeds that leave the lines not in force out of `lines`: all of them, and one of two
    const later = {
      ...at({ active: false, blocking: false, routable: true }),
      lines: [],
      allLines: [line],
    };
    const half = { ...at({ routable: true }), allLines: [line, line.toReversed()] };
    await placeScheduled([planned, shownOnly, later, half], m);
    expect(planned.event.closedRoads).toHaveLength(1);
    expect(shownOnly.event.closedRoads).toBeUndefined();
    expect(later.event.closedRoads).toHaveLength(1);
    // the other direction can't be placed: naming one would say that the other stays open
    expect(half.event.closedRoads).toBeUndefined();
    const both = fakeMatcher([edge(1, 100)], [edge(2, 200)]);
    await placeScheduled([half], both, () => ({ oneWay: true }));
    expect(half.event.closedRoads).toHaveLength(2);
    // Valhalla away: it goes without, the poll goes on
    const offline = at({ active: false, blocking: false, routable: true });
    await placeScheduled([offline], { match: () => Promise.reject(new Error("down")) });
    expect(offline.event.closedRoads).toBeUndefined();
  });

  it("soft (penalized) closures slow edges down instead of closing them", async () => {
    const { closure, closureEdges } = await closureFor(false, false);
    const { PENALTY_SPEED_KPH } = await import("../src/sources/ndw-closures.ts");
    const r = await closureEdges(closure, fakeMatcher([edge(1, 100)], undefined));
    expect(r.edges.get(1)).toMatchObject({ speedKph: PENALTY_SPEED_KPH });
    expect(r.edges.get(1)?.closed).toBeUndefined();
  });
});

describe("flow shapes across a gap", () => {
  it("splits a match whose edges don't meet into separate segments", async () => {
    const { connectedParts, splitFlow } = await import("../src/valhalla.ts");
    // two stretches 2.5 km apart (a site on both banks of the IJ)
    const shape: Array<[number, number]> = [
      [4.9, 52.38],
      [4.901, 52.38],
      [4.902, 52.38],
      [4.9, 52.4],
      [4.901, 52.4],
    ];
    const edge = (id: number, b: number, e: number) => ({
      id,
      wayId: id,
      lengthM: 70,
      speedKph: 50,
      beginShapeIndex: b,
      endShapeIndex: e,
    });
    const match = { edges: [edge(1, 0, 1), edge(2, 1, 2), edge(3, 3, 4)], shape, lengthM: 210 };
    const parts = connectedParts(match);
    expect(parts.map((p) => p.length)).toEqual([3, 2]);
    const segments = splitFlow(
      { id: "ndw-traveltime:x", geometry: { type: "LineString" as const, coordinates: shape } },
      parts,
    );
    expect(segments.map((s) => s.id)).toEqual(["ndw-traveltime:x~1", "ndw-traveltime:x~2"]);
    // one connected piece keeps its id
    expect(splitFlow({ id: "a", geometry: { coordinates: shape } }, [shape])[0]?.id).toBe("a");
  });
});

describe("Autobahn: the road of a closure", () => {
  it("is named for one in force and one only scheduled, which closes nothing yet", async () => {
    const { vi } = await import("vitest");
    const { createAutobahnSource } = await import("../src/sources/autobahn.ts");
    const sample = JSON.parse(readFileSync(fixture("autobahn-sample.json"), "utf8")) as Record<
      "closure",
      AutobahnItem[]
    >;
    vi.stubGlobal("fetch", async (url: string) =>
      Response.json(
        url.endsWith("/autobahn/")
          ? { roads: ["A1"] }
          : { items: url.includes("/closure") ? sample.closure : [] },
      ),
    );
    const edge = { id: 1, wayId: 1, lengthM: 100, speedKph: 50, use: "ramp" };
    const poll = (at: string) =>
      createAutobahnSource().poll({
        userAgent: "test",
        matcher: {
          match: async ({ coords }: MatchRequest) => ({
            edges: [{ ...edge, beginShapeIndex: 0, endShapeIndex: coords.length - 1 }],
            shape: coords,
            lengthM: 100,
          }),
        },
        log: () => {},
        now: () => Date.parse(at),
      } as never);
    try {
      const now = await poll("2026-11-21T12:00:00Z");
      const closed = now.events.filter((e) => e.blocking && e.geometry.type === "LineString");
      expect(closed.length).toBeGreaterThan(0);
      expect(closed.every((e) => e.closedRoads?.length === 1)).toBe(true);
      expect(now.edgeSpeeds.get(1)?.closed).toBe(true);

      const before = await poll("2026-11-19T13:00:00Z");
      const scheduled = before.events.filter((e) => !e.blocking && e.closedRoads);
      expect(scheduled.length).toBeGreaterThan(0);
      expect(scheduled.every((e) => e.routable && !e.active)).toBe(true);
      expect([before.matchedCount, before.unmatched.length]).toEqual([0, 0]);
      expect(before.edgeSpeeds.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Autobahn: a road whose request fails", () => {
  it("keeps the road's last closures instead of opening it", async () => {
    const { vi } = await import("vitest");
    const { createAutobahnSource } = await import("../src/sources/autobahn.ts");
    const sample = JSON.parse(readFileSync(fixture("autobahn-sample.json"), "utf8")) as Record<
      "warning" | "closure" | "roadworks",
      AutobahnItem[]
    >;
    let closureDown = false;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/autobahn/")) return Response.json({ roads: ["A1"] });
      if (url.includes("/closure")) {
        if (closureDown) return new Response("busy", { status: 503 });
        return Response.json({ closure: sample.closure });
      }
      return Response.json({ items: [] });
    });
    try {
      const source = createAutobahnSource();
      const ctx = {
        userAgent: "test",
        matcher: { match: async () => undefined },
        log: () => {},
        now: () => Date.parse("2026-11-19T13:00:00Z"),
      } as never;
      const first = await source.poll(ctx);
      const closures = first.events.filter((e) => e.kind === "closure").length;
      expect(closures).toBeGreaterThan(0);
      closureDown = true;
      const second = await source.poll(ctx);
      expect(second.events.filter((e) => e.kind === "closure").length).toBe(closures);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("NDW flow polls", () => {
  it("matches precise site locations and drops their speeds when the feeds go stale", async () => {
    const { vi } = await import("vitest");
    const { gzipSync } = await import("node:zlib");
    const { createNdwSpeedSource, createNdwTravelTimeSource } = await import(
      "../src/sources/ndw.ts"
    );
    const sites = (await records("ndw-sites.xml", "measurementSiteRecord")).map(parseSiteRecord);
    const point = sites.find((s) => s?.kind === "point");
    const itinerary = sites.find((s) => s?.kind === "itinerary");
    if (!point || !itinerary) throw new Error("missing NDW fixture sites");
    // The sample measurements refer to sites outside our trimmed table.
    const files: Record<string, string> = {
      "measurement_current.xml.gz": readFileSync(fixture("ndw-sites.xml"), "utf8"),
      "trafficspeed.xml.gz": readFileSync(fixture("ndw-trafficspeed.xml"), "utf8").replace(
        "PZH01_MST_0065_00",
        point.id,
      ),
      "traveltime.xml.gz": readFileSync(fixture("ndw-traveltime.xml"), "utf8").replace(
        "PUT03_GUH-Hoofdstraat-01-Li",
        itinerary.id,
      ),
    };
    vi.stubGlobal("fetch", async (url: string) => {
      const file = files[url.slice(url.lastIndexOf("/") + 1)];
      if (!file) throw new Error(url);
      return new Response(gzipSync(file));
    });
    const seen: MatchRequest[] = [];
    const shape: [number, number][] = [
      [4.477334, 52.031807],
      [4.478, 52.0319],
      [4.481, 52.03195],
      [4.487986, 52.031982],
    ];
    // The fixtures were measured at 14:31 (speeds) and 14:32 (travel times).
    let now = Date.parse("2026-11-19T14:33:00Z");
    const logs: string[] = [];
    const ctx = {
      userAgent: "test",
      matcher: {
        cached: (req: MatchRequest) => {
          seen.push(req);
          return {
            shape,
            edges: [100, 230, 400].map((lengthM, i) => ({
              id: i + 1,
              speedKph: i === 2 ? 110 : 85,
              lengthM,
              beginShapeIndex: i,
              endShapeIndex: i + 1,
            })),
          };
        },
      },
      log: (msg: string) => logs.push(msg),
      now: () => now,
    } as never;
    try {
      const loops = createNdwSpeedSource();
      const times = createNdwTravelTimeSource();
      const speed = await loops.poll(ctx);
      const travel = await times.poll(ctx);
      expect(speed.itemCount).toBe(1);
      expect(travel.itemCount).toBe(2);
      expect(seen).toHaveLength(2);
      const options = { searchRadiusM: 30, breakageDistanceM: 8000 };
      expect(seen[0]?.coords).toStrictEqual(point.line);
      expect(seen[0]?.options).toEqual(options);
      expect(seen[0]?.expectedLengthM).toBeUndefined();
      expect(seen[1]?.coords).toStrictEqual(itinerary.line);
      expect(seen[1]?.options).toEqual(options);
      expect(seen[1]?.expectedLengthM).toBe(itinerary.lengthM);
      // The loop is 523 m along the road. Only the last two edges fall within 400 m.
      expect(speed.flow.map((s) => toPositions(s.coords))).toEqual([shape.slice(1)]);
      expect([...speed.edgeSpeeds.keys()]).toEqual([2, 3]);
      expect(travel.flow.map((s) => toPositions(s.coords))).toEqual([shape]);
      expect([...travel.edgeSpeeds.keys()]).toEqual([1, 2, 3]);
      const ratio = 17.437681 / 24.645947;
      const origin = `ndw-traveltime:${itinerary.id}`;
      expect(travel.edgeSpeeds.get(1)).toEqual({ speedKph: 85 * ratio, freeFlowKph: 85, origin });
      expect(travel.edgeSpeeds.get(2)).toBe(travel.edgeSpeeds.get(1));
      expect(travel.edgeSpeeds.get(3)).toEqual({ speedKph: 110 * ratio, freeFlowKph: 110, origin });

      now = Date.parse("2026-11-19T14:47:01Z");
      for (const source of [loops, times]) {
        const stale = await source.poll(ctx);
        expect(stale.itemCount).toBe(0);
        expect(stale.flow).toEqual([]);
        expect(stale.edgeSpeeds.size).toBe(0);
      }
      expect(logs).toContain("ndw-speed: ignored 1 measurements older than 15 min");
      expect(seen).toHaveLength(2); // stale measurements never reached the matcher
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
