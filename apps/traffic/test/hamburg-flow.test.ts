import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatchRequest } from "../src/matcher.ts";
import {
  createHamburgFlowSource,
  currentSegments,
  type HamburgSegment,
  hamburgClass,
  hamburgEdgeSpeed,
  hamburgSnapshot,
  parseVerkehrslage,
  segmentKey,
  verkehrslageUrl,
} from "../src/sources/hamburg-flow.ts";
import type { MatchedEdge, MatchResult } from "../src/valhalla.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const fixture = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "hamburg-verkehrslage.json"), "utf8"),
);

const edge = (id: number, speedKph: number, speedLimitKph?: number): MatchedEdge => ({
  id,
  wayId: id,
  lengthM: 100,
  speedKph,
  ...(speedLimitKph ? { speedLimitKph } : {}),
  roadClass: "primary",
  beginShapeIndex: 0,
  endShapeIndex: 1,
});

const segment = (
  line: Position[],
  state: HamburgSegment["state"],
  at = "2026-12-06T08:55:00.000Z",
) => {
  const key = segmentKey(line);
  return { key, id: `hamburg-flow:${key}`, line, state, measuredAt: at };
};

describe("Verkehrslage Hamburg", () => {
  it("parses the WFS GeoJSON: classes, UTC times, lines in driving direction", () => {
    const { segments, skipped } = parseVerkehrslage(fixture);
    // 9 features, two of them sharing an id (the feed's ids aren't unique): all kept
    expect(skipped).toBe(0);
    expect(segments).toHaveLength(9);
    expect(new Set(segments.map((s) => s.id)).size).toBe(9);
    expect(segments.map((s) => s.state)).toEqual([
      "fliessend",
      "fliessend",
      "dicht",
      "dicht",
      "zäh",
      "zäh",
      "fliessend",
      "fliessend",
      "fliessend",
    ]);
    const [a7] = segments;
    expect(a7?.measuredAt).toBe("2026-12-06T08:55:00.000Z");
    // the line as the feed has it (WFS order = driving direction), not turned round
    expect(a7?.line[0]).toEqual([9.925471, 54.081555]);
  });

  it("skips features without class, time or a line in the region, and duplicate lines", () => {
    const line = [
      [10.0, 53.5],
      [10.001, 53.5],
    ];
    const f = (props: Record<string, unknown>, coordinates: unknown = line) => ({
      type: "Feature",
      geometry: { type: "LineString", coordinates },
      properties: { zustandsklasse: "dicht", zeitstempel_utc: "2026-12-06T08:55:00", ...props },
    });
    const { segments, skipped } = parseVerkehrslage({
      features: [
        f({}),
        f({}), // same line again
        f({ zustandsklasse: "unbekannt" }),
        f({ zeitstempel_utc: "" }),
        f({}, [[10.0, 53.5]]),
        // axes swapped (lat, lon): outside the region
        f({}, [
          [53.5, 10.0],
          [53.5, 10.001],
        ]),
      ],
    });
    expect(segments).toHaveLength(1);
    expect(skipped).toBe(4);
    expect(parseVerkehrslage(null)).toEqual({ segments: [], skipped: 0 });
  });

  it("knows the four documented classes", () => {
    expect(hamburgClass("fliessend")).toBe("fliessend");
    expect(hamburgClass("Dicht")).toBe("dicht");
    expect(hamburgClass("zäh")).toBe("zäh");
    expect(hamburgClass("gestaut")).toBe("gestaut");
    expect(hamburgClass("unbekannt")).toBeUndefined();
    expect(hamburgClass(3)).toBeUndefined();
  });

  it("asks only for the segments that aren't free-flowing between full downloads", () => {
    const jams = new URL(verkehrslageUrl(true));
    expect(jams.searchParams.get("FILTER")).toContain("PropertyIsNotEqualTo");
    expect(jams.searchParams.get("FILTER")).toContain("<fes:Literal>fliessend</fes:Literal>");
    expect(jams.searchParams.get("srsName")).toBe("EPSG:4326");
    expect(new URL(verkehrslageUrl(false)).searchParams.has("FILTER")).toBe(false);
  });

  it("merges the last full set with a newer jam list", () => {
    const a = segment(
      [
        [10, 53.5],
        [10.01, 53.5],
      ],
      "fliessend",
    );
    const b = segment(
      [
        [10, 53.6],
        [10.01, 53.6],
      ],
      "zäh",
    );
    const c = segment(
      [
        [10, 53.7],
        [10.01, 53.7],
      ],
      "fliessend",
    );
    const later = "2026-12-06T09:05:00.000Z";
    const aJam = { ...a, state: "dicht" as const, measuredAt: later };
    const newJam = segment(
      [
        [10, 53.8],
        [10.01, 53.8],
      ],
      "gestaut",
      later,
    );
    const merged = currentSegments([a, b, c], [aJam, newJam]);
    // a: jammed now; b: no longer on the jam list → free again; c: unchanged; new one added
    expect(merged.map((s) => [s.key, s.state])).toEqual([
      [a.key, "dicht"],
      [b.key, "fliessend"],
      [c.key, "fliessend"],
      [newJam.key, "gestaut"],
    ]);
    expect(merged[0]?.measuredAt).toBe(later);
    expect(currentSegments([a, b])).toEqual([a, b]);
  });

  it("slows motorways for 'dicht' but not town streets Valhalla already expects slow", () => {
    // motorway, limit 120, Valhalla 110: 55% of 120 = 66 km/h
    expect(hamburgEdgeSpeed("dicht", edge(1, 110, 120), "o")).toEqual({
      speedKph: 66,
      freeFlowKph: 110,
      origin: "o",
    });
    // 50 km/h street Valhalla drives at 30: town traffic, leave it
    expect(hamburgEdgeSpeed("dicht", edge(2, 30, 50), "o")).toBeUndefined();
    // also without a limit in OSM (the reference would be Valhalla's own 25 km/h)
    expect(hamburgEdgeSpeed("dicht", edge(5, 25), "o")).toBeUndefined();
    // a rural road with limit 100 that Valhalla drives at 80: 55 km/h
    expect(hamburgEdgeSpeed("dicht", edge(6, 80, 100), "o")?.speedKph).toBeCloseTo(55);
    // the same street "zäh": 30% of 50 = 15 km/h
    expect(hamburgEdgeSpeed("zäh", edge(2, 30, 50), "o")?.speedKph).toBe(15);
    // no limit (unlimited motorway): Valhalla's speed is the reference
    expect(hamburgEdgeSpeed("gestaut", edge(3, 120), "o")?.speedKph).toBe(12);
    // never below 3 km/h, never for free-flowing roads
    expect(hamburgEdgeSpeed("gestaut", edge(4, 20, 20), "o")?.speedKph).toBe(3);
    expect(hamburgEdgeSpeed("fliessend", edge(1, 110, 120), "o")).toBeUndefined();
  });

  it("matches segments into flow and edge speeds, within the match budget", async () => {
    const { segments } = parseVerkehrslage(fixture);
    const asked: MatchRequest[] = [];
    const shapeOf = (req: MatchRequest) => req.coords;
    const matcher = {
      cached: (req: MatchRequest): MatchResult | undefined | null =>
        // the first segment is cached as "no match", the others not cached yet
        req.coords === segments[0]?.line ? undefined : null,
      match: async (req: MatchRequest): Promise<MatchResult | undefined> => {
        asked.push(req);
        const shape = shapeOf(req);
        return {
          edges: [{ ...edge(asked.length, 30, 50), endShapeIndex: shape.length - 1 }],
          shape,
          lengthM: req.expectedLengthM ?? 0,
        };
      },
    };
    const now = Date.parse("2026-12-06T09:00:00Z");
    const snapshot = await hamburgSnapshot(segments, matcher, now, { remaining: 6 });
    expect(snapshot.itemCount).toBe(9);
    // 1 cached as no match (free-flowing: not "unmatched"), 6 matched, 2 left for next poll
    expect(asked).toHaveLength(6);
    expect(snapshot.matchedCount).toBe(6);
    expect(snapshot.pending).toBe(2);
    expect(snapshot.unmatched).toEqual([]);
    // jams first: after a start the budget reaches all of them before free-flowing roads
    const stateOf = new Map(segments.map((s) => [s.line, s.state]));
    const states = asked.map((r) => stateOf.get(r.coords));
    expect(states.slice(0, 4)).not.toContain("fliessend");
    expect(states.slice(4)).toEqual(["fliessend", "fliessend"]);
    const levels = snapshot.flow.map((f) => f.level).sort();
    expect(levels).toEqual(["free", "moderate", "moderate", "slow", "slow"].concat("free").sort());
    // "zäh" on a 50 km/h street Valhalla drives at 30 → 15 km/h; "dicht" there → untouched
    expect([...snapshot.edgeSpeeds.values()].map((s) => s.speedKph)).toEqual([15, 15]);
    const slow = snapshot.flow.find((f) => f.level === "slow");
    expect(slow?.speedKph).toBe(15);
    expect(slow?.freeFlowKph).toBe(50);
    expect(slow?.source).toBe("hamburg-flow");
  });

  it("ignores slow segments the feed stopped updating, keeps the slowest of overlapping ones", async () => {
    const line: Position[] = [
      [10, 53.5],
      [10.001, 53.5],
    ];
    const matcher = {
      cached: () => null,
      match: async (req: MatchRequest): Promise<MatchResult> => ({
        edges: [edge(1, 50, 50)],
        shape: req.coords,
        lengthM: 70,
      }),
    };
    const now = Date.parse("2026-12-06T09:00:00Z");
    const old = await hamburgSnapshot(
      [segment(line, "gestaut", "2026-12-06T08:30:00.000Z")],
      matcher,
      now,
    );
    expect(old.itemCount).toBe(0);
    expect(old.edgeSpeeds.size).toBe(0);
    // two segments over the same edge: "gestaut" (5 km/h) wins over "zäh" (15) in any order
    const both = await hamburgSnapshot(
      [segment(line, "gestaut"), { ...segment(line, "zäh"), id: "hamburg-flow:other" }],
      matcher,
      now,
    );
    expect(both.edgeSpeeds.get(1)?.speedKph).toBe(5);
  });
});

describe("Verkehrslage Hamburg: polling", () => {
  afterEach(() => vi.unstubAllGlobals());

  type Feature = { properties: { zustandsklasse: string; zeitstempel_utc: string } };
  const features = fixture.features as Feature[];
  const isJamList = (url: string) => new URL(url).searchParams.has("FILTER");
  const fullSize = parseVerkehrslage(fixture).segments.length;
  const jamSize = parseVerkehrslage({
    features: features.filter((f) => f.properties.zustandsklasse !== "fliessend"),
  }).segments.length;

  /**
   * The WFS: the full set answers with `full.answer` (`all`, an error or an empty collection),
   * the jam list with `jams.answer` (the slow segments of `all`, or none); timed at the poll.
   */
  function wfs(now: () => number, all = features) {
    const full = { answer: "ok" as "ok" | "error" | "empty" };
    const jams = { answer: "ok" as "ok" | "empty" };
    const urls = stubFetch((url) => {
      const jamList = isJamList(url);
      if (!jamList && full.answer === "error") return new Response("busy", { status: 503 });
      const at = new Date(now()).toISOString().slice(0, 19); // UTC without a zone, as the feed
      const slow = all.filter((f) => f.properties.zustandsklasse !== "fliessend");
      const picked = jamList
        ? jams.answer === "empty"
          ? []
          : slow
        : full.answer === "empty"
          ? []
          : all;
      return Response.json({
        type: "FeatureCollection",
        features: picked.map((f) => ({
          ...f,
          properties: { ...f.properties, zeitstempel_utc: at },
        })),
      });
    });
    /** The requests since the last call: "full" or "jams" each. */
    const requests = () => urls.splice(0).map((u) => (isJamList(u) ? "jams" : "full"));
    return { full, jams, requests };
  }

  it("keeps the last full set when a full download fails and tries again after 30 minutes", async () => {
    expect(jamSize).toBeLessThan(fullSize);
    const clock = pollContext("2026-12-06T09:00:00Z");
    const { full, requests } = wfs(clock.now);
    const source = createHamburgFlowSource();

    // a fresh full set needs no jam list
    expect((await source.poll(clock.ctx)).itemCount).toBe(fullSize);
    expect(requests()).toEqual(["full"]);
    clock.advance(5 * 60_000);
    expect((await source.poll(clock.ctx)).itemCount).toBe(fullSize);
    expect(requests()).toEqual(["jams"]);

    // the full set is due and fails: the last one with the new jam list
    full.answer = "error";
    clock.advance(25 * 60_000);
    expect((await source.poll(clock.ctx)).itemCount).toBe(fullSize);
    expect(requests()).toEqual(["full", "jams"]);
    expect(clock.logs.at(-1)).toMatch(/full download failed, keeping the last one: .*503/);

    // the 22 MB download isn't tried on every poll, only 30 minutes after the failure
    clock.advance(29 * 60_000);
    await source.poll(clock.ctx);
    expect(requests()).toEqual(["jams"]);

    // an empty answer (a service hiccup) doesn't wipe the network either
    full.answer = "empty";
    clock.advance(60_000);
    expect((await source.poll(clock.ctx)).itemCount).toBe(fullSize);
    expect(requests()).toEqual(["full", "jams"]);
    expect(clock.logs.at(-1)).toMatch(/no segments/);

    full.answer = "ok";
    clock.advance(29 * 60_000);
    await source.poll(clock.ctx);
    expect(requests()).toEqual(["jams"]);
    clock.advance(60_000);
    await source.poll(clock.ctx);
    expect(requests()).toEqual(["full"]);
  });

  it("fails while it never had a full set, and asks for it again on the next poll", async () => {
    const clock = pollContext("2026-12-06T09:00:00Z");
    const { full, requests } = wfs(clock.now);
    full.answer = "error";
    const source = createHamburgFlowSource();
    await expect(source.poll(clock.ctx)).rejects.toThrow(/Verkehrslage Hamburg: .*503/);
    clock.advance(5 * 60_000);
    full.answer = "ok";
    expect((await source.poll(clock.ctx)).itemCount).toBe(fullSize);
    expect(requests()).toEqual(["full", "full"]);
  });
  it("fails on an empty jam list after a full set with 100+ jams, not after a quiet one", async () => {
    // 120 jams: the fixture's first slow segment, shifted east 120 times
    const slow = features.find((f) => f.properties.zustandsklasse !== "fliessend") as Feature & {
      geometry: { coordinates: Position[] };
    };
    const busy = Array.from({ length: 120 }, (_, i) => ({
      ...slow,
      geometry: {
        ...slow.geometry,
        coordinates: slow.geometry.coordinates.map(([lon, lat]) => [lon + i * 0.01, lat]),
      },
    }));
    const clock = pollContext("2026-12-06T09:00:00Z");
    const { jams, requests } = wfs(clock.now, busy);
    const source = createHamburgFlowSource();
    expect((await source.poll(clock.ctx)).itemCount).toBe(120);
    clock.advance(5 * 60_000);
    jams.answer = "empty";
    await expect(source.poll(clock.ctx)).rejects.toThrow(
      /empty jam list, the last full set had 120/,
    );
    // the full set isn't lost: the next jam list works again, without a full download
    clock.advance(5 * 60_000);
    jams.answer = "ok";
    expect((await source.poll(clock.ctx)).itemCount).toBe(120);
    expect(requests()).toEqual(["full", "jams", "jams"]);

    // the fixture has only a few jams: an empty list is plausible (night), all free-flowing
    const quiet = pollContext("2026-12-06T09:00:00Z");
    const feed = wfs(quiet.now);
    const other = createHamburgFlowSource();
    await other.poll(quiet.ctx);
    quiet.advance(5 * 60_000);
    feed.jams.answer = "empty";
    const night = await other.poll(quiet.ctx);
    expect(night.itemCount).toBe(fullSize);
    expect(night.unmatched).toEqual([]); // the jams are gone: nothing slow left to match
  });
});
