import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TrafficEvent } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import type { MatchRequest } from "../src/matcher.ts";
import { germanTime, parseSchedule, scheduleActive } from "../src/schedule.ts";
import { type AutobahnItem, parseAutobahnItem } from "../src/sources/autobahn.ts";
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

  it("says when a closure is mostly one of a slip road, which few feeds do", async () => {
    const rampOnly = async (...edges: Edge[]) => {
      const { closure, closureEdges } = await closureFor();
      await closureEdges(closure, fakeMatcher(edges, undefined));
      return (closure.event as TrafficEvent).rampOnly;
    };
    const short = { ...edge(1, 100), lengthM: 10 };
    // drawn from the road it leaves; and a closed motorway with a bit of its slip road
    expect(await rampOnly(short, edge(2, 101, "ramp"))).toBe(true);
    expect(await rampOnly({ ...short, use: "ramp" }, edge(2, 101))).toBeUndefined();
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
      // (the matcher's only edge is one of a slip road)
      expect(closed.every((e) => e.closedRoads?.length === 1 && e.rampOnly)).toBe(true);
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

describe("Autobahn: a closed slip road that comes as a plain closure", () => {
  it("leaves the motorway open that its line also runs along", async () => {
    const { vi } = await import("vitest");
    const { createAutobahnSource } = await import("../src/sources/autobahn.ts");
    const sample = JSON.parse(readFileSync(fixture("autobahn-sample.json"), "utf8"));
    vi.stubGlobal("fetch", async (url: string) =>
      Response.json(
        url.endsWith("/autobahn/")
          ? { roads: ["A1"] }
          : { items: url.includes("/closure") ? sample.closure : [] },
      ),
    );
    // every line runs along a ramp, then the road: edges "<longitude> ramp" and "<longitude> road"
    const match = async ({ coords }: MatchRequest) => ({
      edges: ["ramp", "road"].map((use, i) => ({
        ...{ id: `${coords[0]?.[0]} ${use}`, wayId: 1, lengthM: 50, speedKph: 50, use },
        ...{ beginShapeIndex: i, endShapeIndex: i + 1 },
      })),
      shape: coords,
      lengthM: 100,
    });
    try {
      const { edgeSpeeds } = await createAutobahnSource().poll({
        userAgent: "test",
        matcher: { match },
        log: () => {},
        now: () => Date.parse("2026-11-21T12:00:00Z"),
      } as never);
      // 7.6: a closed carriageway, 7.4: "Von Auffahrt auf die A1: … nach A1: …"
      expect([...edgeSpeeds.keys()].map(String).sort()).toEqual([
        "7.4 ramp",
        "7.6 ramp",
        "7.6 road",
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Autobahn: a closure and jams on the same stretch", () => {
  const item = (identifier: string, lon: number, more: Partial<AutobahnItem>): AutobahnItem => ({
    identifier,
    display_type: "WARNING",
    geometry: {
      type: "LineString",
      coordinates: [
        [lon, 51],
        [lon, 51.01],
      ],
    },
    ...more,
  });
  const jam = (id: string, lon: number, averageSpeed: string) =>
    item(id, lon, { abnormalTrafficType: "QUEUING_TRAFFIC", averageSpeed });
  const closure = item("closure", 7, { display_type: "CLOSURE" });
  const jam68 = jam("jam68", 8, "68");
  const jam40 = jam("jam40", 9, "40");

  /** The speed of the edge they share when their matches are answered in this order. */
  async function speedAfter(answered: AutobahnItem[]) {
    const { vi } = await import("vitest");
    const { createAutobahnSource } = await import("../src/sources/autobahn.ts");
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/autobahn/")) return Response.json({ roads: ["A1"] });
      const type = url.endsWith("/warning") ? "WARNING" : url.endsWith("/closure") && "CLOSURE";
      return Response.json({ items: answered.filter((i) => i.display_type === type) });
    });
    const matches = new Map<number | undefined, () => void>();
    let asked = () => {};
    const allAsked = new Promise<void>((resolve) => {
      asked = resolve;
    });
    try {
      const poll = createAutobahnSource().poll({
        userAgent: "test",
        matcher: {
          match: ({ coords }: MatchRequest) =>
            new Promise((resolve) => {
              const edge = { id: 1, wayId: 1, lengthM: 1000, speedKph: 110, use: "road" };
              matches.set(coords[0]?.[0], () =>
                resolve({
                  edges: [{ ...edge, beginShapeIndex: 0, endShapeIndex: 1 }],
                  shape: coords,
                  lengthM: 1000,
                }),
              );
              if (matches.size === answered.length) asked();
            }),
        },
        log: () => {},
        now: () => Date.parse("2026-12-28T16:36:00Z"),
      } as never);
      await Promise.race([allAsked, poll]);
      for (const i of answered) matches.get(i.geometry?.coordinates[0]?.[0])?.();
      const { edgeSpeeds, matchedCount } = await poll;
      expect(matchedCount).toBe(answered.length);
      return edgeSpeeds.get(1);
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it("draws a jam as the road it is on, so it shows as long as that road", async () => {
    const { vi } = await import("vitest");
    const { createAutobahnSource } = await import("../src/sources/autobahn.ts");
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/autobahn/")) return Response.json({ roads: ["A1"] });
      return Response.json({ items: url.endsWith("/warning") ? [jam68] : [] });
    });
    try {
      const { flow } = await createAutobahnSource().poll({
        userAgent: "test",
        matcher: {
          match: async ({ coords }: MatchRequest) => {
            const edge = { id: 1, wayId: 1, lengthM: 1000, speedKph: 110, use: "road" };
            const span = { beginShapeIndex: 0, endShapeIndex: 1 };
            return {
              edges: [{ ...edge, ...span, roadClass: "motorway" }],
              shape: coords,
              lengthM: 1000,
            };
          },
        },
        log: () => {},
        now: () => Date.parse("2026-12-28T16:36:00Z"),
      } as never);
      expect(flow.map((f) => f.roadClass)).toEqual(["motorway"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("stays closed, whichever match is answered last", async () => {
    const closed = { speedKph: 0, closed: true, origin: "autobahn:closure" };
    expect(await speedAfter([jam68, closure])).toEqual(closed);
    expect(await speedAfter([closure, jam68])).toEqual(closed);
  });

  it("has the speed of the slower jam, whichever match is answered last", async () => {
    expect(await speedAfter([jam68, jam40])).toMatchObject({ speedKph: 40 });
    expect(await speedAfter([jam40, jam68])).toMatchObject({ speedKph: 40 });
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
