import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDigitrafficSource,
  type DigitrafficFeature,
  digitrafficSnapshot,
  parseDigitraffic,
  phaseLines,
  pointEdges,
  withinHours,
} from "../src/sources/digitraffic.ts";
import type { SourceContext } from "../src/sources/types.ts";
import type { LocatedEdge } from "../src/valhalla.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const load = (name: string): DigitrafficFeature[] =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8")).features;
const messages = load("digitraffic-messages.json");
const roadworks = load("digitraffic-roadworks.json");
const byId = (id: string) => {
  const f = [...messages, ...roadworks].find((x) => x.properties.situationId === id);
  if (!f) throw new Error(`no ${id} in the fixtures`);
  return structuredClone(f);
};
const BRIDGE = "GUID50473659";
const ACCIDENT = "GUID50475131";
const FERRY = "GUID50475132";
const E18_NIGHTS = "GUID50466953";
const PORI = "GUID50469839";

/** Wednesday 23 December 2026, 14:14 in Finland. */
const NOW = Date.parse("2026-12-23T12:14:00Z");
const announcement = (f: DigitrafficFeature) => {
  const a = f.properties.announcements?.[0];
  if (!a) throw new Error("no announcement");
  return a;
};

const located = (id: number, over: Partial<LocatedEdge> = {}): LocatedEdge => ({
  id,
  wayId: 1,
  distanceM: 2,
  percentAlong: 0.5,
  forward: true,
  bridge: false,
  names: ["12", "Lahdenväylä"],
  ...over,
});

afterEach(() => vi.unstubAllGlobals());

describe("Digitraffic announcements", () => {
  it("closes a road whose announcement says it is closed, both ways and near its line", () => {
    const [item, ...rest] = parseDigitraffic(byId(BRIDGE), NOW);
    expect(rest).toEqual([]);
    expect(item?.event).toMatchObject({
      id: `digitraffic:${BRIDGE}`,
      kind: "closure",
      road: "2250",
      title: "Tie 2250, Pöytyä",
      measure: "roadClosed",
      active: true,
      blocking: true,
      routable: true,
    });
    expect(item).toMatchObject({ closure: "hard", oneWay: false, maxSnapM: 12 });
    expect(item?.lines.length).toBe(1);
  });

  it("doesn't close on an unconfirmed report, and drops ended and withdrawn ones", () => {
    const f = byId(BRIDGE);
    f.properties.trafficAnnouncementType = "UNCONFIRMED_OBSERVATION";
    expect(parseDigitraffic(f, NOW)[0]?.closure).toBeUndefined();
    f.properties.trafficAnnouncementType = "ENDED";
    expect(parseDigitraffic(f, NOW)).toEqual([]);
    f.properties.trafficAnnouncementType = "RETRACTED";
    expect(parseDigitraffic(f, NOW)).toEqual([]);
    const over = byId(BRIDGE);
    expect(parseDigitraffic(over, Date.parse("2027-01-05T00:00:00Z"))).toEqual([]);
  });

  it("shows a closure that starts later without closing the road", () => {
    const [item] = parseDigitraffic(byId(BRIDGE), Date.parse("2026-11-10T00:00:00Z"));
    expect(item?.event).toMatchObject({ active: false, blocking: false, routable: true });
    expect(item?.lines).toEqual([]);
  });

  it("closes one direction the way it drives", () => {
    const line: Position[] = [
      [25, 60],
      [25, 60.01],
    ];
    const f = byId(BRIDGE);
    f.geometry = { type: "LineString", coordinates: line };
    const location = announcement(f).locationDetails?.roadAddressLocation;
    if (!location) throw new Error("no road address");
    location.primaryPoint = { roadAddress: { road: 2250, roadSection: 1, distance: 100 } };
    location.secondaryPoint = { roadAddress: { road: 2250, roadSection: 1, distance: 1200 } };
    location.direction = "POS";
    expect(parseDigitraffic(f, NOW)[0]).toMatchObject({ oneWay: true, lines: [line] });
    location.direction = "NEG";
    expect(parseDigitraffic(f, NOW)[0]).toMatchObject({
      oneWay: true,
      lines: [line.toReversed()],
      // trips planned ahead read the direction from here
      event: { geometry: { coordinates: line.toReversed() } },
    });
    // without a way to tell the line's direction nothing is closed
    location.secondaryPoint = location.primaryPoint;
    expect(parseDigitraffic(f, NOW)[0]?.lines).toEqual([]);
  });
});

describe("Digitraffic ferry suspensions", () => {
  // The announcement is on the pier. The ferry has the same name as the road and no number.
  const crossing: Position[] = [
    [28.386074, 61.608986],
    [28.385399, 61.60437],
  ];
  const ferry = {
    use: "ferry",
    wayId: 2,
    names: ["Kietävälänvirta"],
    distanceM: 17,
    polyline: encodePolyline(crossing, 6),
  };
  const pair = [located(3, ferry), located(4, { ...ferry, forward: false })];
  const road = { use: "road", names: ["15176", "Kietävälänvirta"], distanceM: 0.3 };
  const pier = [located(1, road), located(2, { ...road, forward: false })];
  const context = (edges: LocatedEdge[]) => {
    const { ctx } = pollContext("2026-12-23T12:14:00Z");
    ctx.matcher.locate = async () => edges;
    return ctx;
  };

  it("closes only the crossing, both ways, until the active feed drops the report", async () => {
    const source = createDigitrafficSource();
    const ctx = context([...pier, ...pair]);
    const reports = [byId(FERRY)];
    stubFetch((url) => Response.json({ features: url.includes("ROAD_WORK") ? [] : reports }));
    const active = await source.poll(ctx);
    expect(active.events[0]).toMatchObject({
      kind: "closure",
      blocking: true,
      ferry: true,
      closedRoads: [ferry.polyline, encodePolyline(crossing.toReversed(), 6)],
    });
    expect(active.events[0]?.routable).toBeUndefined();
    expect([...active.edgeSpeeds.keys()]).toEqual([3, 4]);
    for (const speed of active.edgeSpeeds.values())
      expect(speed).toMatchObject({ closed: true, speedKph: 0 });
    reports.pop();
    expect((await source.poll(ctx)).edgeSpeeds.size).toBe(0);
  });

  it("requires one unambiguous two-way ferry even when the approach has the road number", async () => {
    for (const candidates of [
      [],
      [located(3, ferry)],
      [located(3, ferry), located(4, { ...ferry, wayId: 3, forward: false })],
      [...pair, located(5, { ...ferry, wayId: 3 })],
      pair.map((e) => ({ ...e, distanceM: 30 })),
      pair.map((e) => ({ ...e, use: "road" })),
    ]) {
      const result = await digitrafficSnapshot(
        parseDigitraffic(byId(FERRY), NOW),
        context([...pier, ...candidates]),
      );
      expect(result.edgeSpeeds.size).toBe(0);
      expect(result.unmatched).toEqual([`digitraffic:${FERRY}`]);
    }
  });

  it("only acts during a confirmed suspension, including one with a known end", () => {
    const f = byId(FERRY);
    const a = announcement(f);
    a.features = [{ name: "Lauttaliikenne on keskeytetty" }];
    a.timeAndDuration = { startTime: "2026-12-23T12:14:00Z", endTime: "2026-12-23T12:15:00Z" };
    expect(parseDigitraffic(f, NOW - 1)[0]?.at).toBeUndefined();
    expect(parseDigitraffic(f, NOW)[0]?.at).toMatchObject({ ferry: true });
    expect(parseDigitraffic(f, NOW + 60_000)).toEqual([]);
    f.properties.trafficAnnouncementType = "UNCONFIRMED_OBSERVATION";
    expect(parseDigitraffic(f, NOW)[0]?.at).toBeUndefined();
    f.properties.trafficAnnouncementType = "GENERAL";
    a.features = [{ name: "Lauttaliikenne jatkuu" }];
    expect(parseDigitraffic(f, NOW)[0]?.at).toBeUndefined();
  });
});

describe("Digitraffic roadworks", () => {
  const closures = (id: string, now: number) =>
    parseDigitraffic(byId(id), now).filter((i) => i.event.kind === "closure");

  it("closes the E18 only in the nights the phase works", () => {
    // Wednesday 14:14: both night phases are open
    const byDay = closures(E18_NIGHTS, NOW);
    expect(byDay.length).toBe(2);
    for (const i of byDay) {
      expect(i.closure).toBeUndefined();
      expect(i.event).toMatchObject({ active: false, blocking: false });
      // a trip planned for the day must not avoid it
      expect(i.event.routable).toBeUndefined();
    }
    // Tuesday 23:30 in Finland, and Wednesday 05:30, still Tuesday's night
    for (const night of ["2026-12-22T21:30:00Z", "2026-12-23T03:30:00Z"])
      expect(closures(E18_NIGHTS, Date.parse(night)).map((i) => i.closure)).toEqual([
        "hard",
        "hard",
      ]);
  });

  it("closes a phase's direction when the phase gives its ends the other way round", () => {
    const f = byId(PORI);
    const a = announcement(f);
    const at = (distance: number) => ({ roadAddress: { road: 9, roadSection: 1, distance } });
    const stretch = (from: number, to: number) => ({
      roadAddressLocation: {
        primaryPoint: at(from),
        secondaryPoint: at(to),
        direction: "POS",
      },
    });
    f.geometry = {
      type: "LineString",
      coordinates: [
        [25, 60],
        [25, 60.01],
      ],
    };
    a.locationDetails = stretch(1000, 2000);
    for (const [from, to] of [
      [1200, 1800],
      [1800, 1200],
    ] as const) {
      for (const p of a.roadWorkPhases ?? []) p.locationDetails = stretch(from, to);
      const line = parseDigitraffic(f, NOW)[0]?.lines[0];
      expect(line?.[0]?.[1]).toBeCloseTo(60.002, 5);
      expect(line?.at(-1)?.[1]).toBeCloseTo(60.008, 5);
    }
  });

  it("doesn't place a phase that lies outside the roadwork's line", () => {
    const [phase] = closures(PORI, NOW);
    expect(phase).toMatchObject({ closure: "hard", lines: [] });
  });

  it("avoids a road closed in the daytime outside the hours: it may still be dug up", () => {
    const evening = closures(PORI, Date.parse("2026-12-23T18:00:00Z"));
    expect(evening[0]).toMatchObject({ closure: "soft" });
    expect(evening[0]?.event).toMatchObject({ blocking: false, penalized: true });
  });

  it("reports the works next to their closures", () => {
    const works = parseDigitraffic(byId(E18_NIGHTS), NOW).filter(
      (i) => i.event.kind === "roadworks",
    );
    expect(works.length).toBe(1);
    expect(works[0]?.event.measure).toBe("ConstructionWorks");
  });
});

describe("phaseLines", () => {
  const at = (from: number, to: number, roadSection = 1) => ({
    roadAddressLocation: {
      primaryPoint: { roadAddress: { road: 9, roadSection, distance: from } },
      secondaryPoint: { roadAddress: { road: 9, roadSection, distance: to } },
    },
  });
  const line: Position[] = [
    [25, 60],
    [25, 60.01],
  ];

  it("cuts by the metres of the road address, in either order", () => {
    const [cut] = phaseLines([line], at(1000, 2000), at(1250, 1500));
    expect(cut?.[0]?.[1]).toBeCloseTo(60.0025, 5);
    expect(cut?.at(-1)?.[1]).toBeCloseTo(60.005, 5);
    // a road described against the address: the line starts at 2000
    const [back] = phaseLines([line], at(2000, 1000), at(1500, 1250));
    expect(back?.[0]?.[1]).toBeCloseTo(60.005, 5);
    expect(back?.at(-1)?.[1]).toBeCloseTo(60.0075, 5);
  });

  it("gives nothing for a stretch elsewhere", () => {
    expect(phaseLines([line], at(1000, 2000), at(2500, 3000))).toEqual([]);
    expect(phaseLines([line], at(1000, 2000), at(1250, 1500, 2))).toEqual([]);
    // streets have an empty address, whichever street it is
    const street = { roadAddressLocation: { primaryPoint: { roadAddress: {} } } };
    expect(phaseLines([line], street, structuredClone(street))).toEqual([]);
  });

  it("gives nothing when the lines are pieces of road one after the other", () => {
    const next: Position[] = [
      [25, 60.02],
      [25, 60.03],
    ];
    expect(phaseLines([line, next], at(1000, 2000), at(1250, 1500))).toEqual([]);
  });
});

describe("withinHours", () => {
  it("reads the hours in Finnish time, across midnight and across the day", () => {
    const night = [{ weekday: "TUESDAY", startTime: "22:00:00", endTime: "06:00:00" }];
    expect(withinHours(night, Date.parse("2026-12-22T19:59:00Z"))).toBe(false);
    expect(withinHours(night, Date.parse("2026-12-22T20:00:00Z"))).toBe(true);
    expect(withinHours(night, Date.parse("2026-12-23T03:59:00Z"))).toBe(true);
    expect(withinHours(night, Date.parse("2026-12-23T04:00:00Z"))).toBe(false);
    expect(withinHours(night, Date.parse("2026-12-23T20:30:00Z"))).toBe(false);
  });
});

describe("closures at a point", () => {
  const at = { point: [25.66, 60.98] as Position, road: "12" };
  const matcher = (edges: LocatedEdge[]) => ({ locate: async () => edges });

  it("closes both directions of the road with the report's number", async () => {
    const edges = [located(1), located(2, { forward: false })];
    expect(await pointEdges(at, matcher(edges))).toEqual([1, 2]);
  });

  it("closes nothing on another road, further away or on a carriageway of its own", async () => {
    const pair = (over: Partial<LocatedEdge>) => [
      located(1, over),
      located(2, { ...over, forward: false }),
    ];
    expect(await pointEdges(at, matcher(pair({ names: ["Mukkulankatu"] })))).toEqual([]);
    expect(await pointEdges(at, matcher(pair({ distanceM: 16 })))).toEqual([]);
    expect(await pointEdges(at, matcher([located(1), located(9, { wayId: 2 })]))).toEqual([]);
  });

  it("closes an accident's road at its point, or counts it as not placed", async () => {
    const items = parseDigitraffic(byId(ACCIDENT), NOW);
    expect(items[0]).toMatchObject({ at: { road: "12" }, event: { cause: "accident" } });
    // no end time: trips planned for another day don't avoid it
    expect(items[0]?.event.routable).toBeUndefined();
    const { ctx } = pollContext("2026-12-23T12:14:00Z");
    const withEdges = (edges: LocatedEdge[]) =>
      ({
        ...ctx,
        matcher: { ...ctx.matcher, locate: async () => edges },
      }) as unknown as SourceContext;
    const placed = await digitrafficSnapshot(
      items,
      withEdges([located(1), located(2, { forward: false })]),
    );
    expect([...placed.edgeSpeeds.keys()]).toEqual([1, 2]);
    expect(placed.edgeSpeeds.get(1)).toMatchObject({ closed: true, speedKph: 0 });
    expect(placed).toMatchObject({ matchedCount: 1, unmatched: [] });
    const lost = await digitrafficSnapshot(items, withEdges([]));
    expect(lost.edgeSpeeds.size).toBe(0);
    expect(lost.unmatched).toEqual([`digitraffic:${ACCIDENT}`]);
  });
});

describe("Digitraffic polls", () => {
  it("asks for the announcements every time and the roadworks every 15 minutes", async () => {
    const { ctx, advance } = pollContext("2026-12-23T12:14:00Z");
    const matcher = { ...ctx.matcher, locate: async () => [] };
    const urls = stubFetch((url) =>
      Response.json({ features: url.includes("ROAD_WORK") ? roadworks : messages }),
    );
    const source = createDigitrafficSource();
    const all = await source.poll({ ...ctx, matcher } as unknown as SourceContext);
    expect(urls.filter((u) => u.includes("ROAD_WORK")).length).toBe(1);
    advance(180_000);
    const again = await source.poll({ ...ctx, matcher } as unknown as SourceContext);
    expect(urls.length).toBe(3);
    expect(again.itemCount).toBe(all.itemCount);
    advance(15 * 60_000);
    await source.poll({ ...ctx, matcher } as unknown as SourceContext);
    expect(urls.filter((u) => u.includes("ROAD_WORK")).length).toBe(2);
  });
});
