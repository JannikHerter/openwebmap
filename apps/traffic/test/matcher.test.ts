import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Position } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Matcher, PreparedMatch } from "../src/matcher.ts";
import { CoordPool } from "../src/polyline.ts";
import type { MatchResult, ValhallaClient } from "../src/valhalla.ts";

// ~1.1 km along a meridian
const coords: Position[] = [
  [6.9, 50.9],
  [6.9, 50.91],
];
const result = (lengthM: number): MatchResult => ({ edges: [], shape: coords, lengthM });

describe("Matcher", () => {
  let dir: string;
  let calls: number;
  let answer: () => Promise<MatchResult | undefined>;
  let matcher: Matcher;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "owm-matcher-"));
    calls = 0;
    answer = async () => result(1112);
    const valhalla = {
      match: async () => {
        calls++;
        return answer();
      },
    } as unknown as ValhallaClient;
    matcher = new Matcher(valhalla, join(dir, "cache.sqlite"));
  });
  afterEach(() => {
    matcher.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("matches each geometry once and answers repeats from the cache", async () => {
    expect((await matcher.match({ coords }))?.lengthM).toBe(1112);
    expect((await matcher.match({ coords }))?.lengthM).toBe(1112);
    expect(calls).toBe(1);
    expect(matcher.stats).toMatchObject({ matched: 1, cacheHits: 1 });
  });

  it("places a stretch once, keeps the answer over a restart and forgets it with the graph", async () => {
    const stretch = { from: coords[0] as Position, to: coords[1] as Position, road: "A-7" };
    const edge = { id: 7, wayId: 1, lengthM: 1112, speedKph: 90, beginShapeIndex: 0 };
    const traced = {
      ...result(1112),
      edges: [
        { ...edge, endShapeIndex: 1, names: ["A 7"], fromAlong: 0, toAlong: 1, twoWay: true },
      ],
    };
    let traces = 0;
    const valhalla = {
      trace: async () => {
        traces++;
        return traced;
      },
    } as unknown as ValhallaClient;
    const file = join(dir, "stretches.sqlite");
    const first = new Matcher(valhalla, file);
    first.setGraphVersion("one");
    expect((await first.place(stretch))?.edges.map((e) => e.id)).toEqual([7]);
    // a stretch that can't be placed is remembered too
    expect(await first.place({ ...stretch, road: "N-340" })).toBeUndefined();
    expect(await first.place({ ...stretch, road: "N-340" })).toBeUndefined();
    first.close();
    expect(traces).toBe(2);

    const again = new Matcher(valhalla, file);
    try {
      again.setGraphVersion("one");
      expect((await again.place(stretch))?.edges.map((e) => e.id)).toEqual([7]);
      expect(traces).toBe(2);
      again.setGraphVersion("two");
      await again.place(stretch);
      expect(traces).toBe(3);
    } finally {
      again.close();
    }
  });

  it("places a point once, and forgets it with the graph", async () => {
    let asked = 0;
    const valhalla = {
      locate: async () => {
        asked++;
        const edge = { id: 7, wayId: 1, distanceM: 1, percentAlong: 0.4567, bridge: false };
        const road = { names: [], heading: 1, lengthM: 1112, speedKph: 90, forward: true };
        return [{ ...edge, ...road, polyline: encodePolyline(coords, 6) }];
      },
    } as unknown as ValhallaClient;
    const points = new Matcher(valhalla, join(dir, "points.sqlite"));
    const point = { position: [6.9, 50.905] as Position, bearing: 0 };
    expect(points.cachedPoint(point)).toBeNull();
    const placed = await points.placePoint(point);
    expect(placed?.edges.map((e) => e.id)).toEqual([7]);
    expect(points.cachedPoint(point)).toEqual(placed);
    // the other direction is another place
    expect(points.cachedPoint({ ...point, bearing: 180 })).toBeNull();
    points.setGraphVersion("next build");
    expect(points.cachedPoint(point)).toBeNull();
    expect(asked).toBe(1);
    points.close();
  });

  it("uses the same key and only unpacks a prepared site for a miss", async () => {
    const pool = new CoordPool();
    const options = Object.freeze({ searchRadiusM: 30, breakageDistanceM: 8000 });
    const raw = { coords, options, expectedLengthM: 1100 };
    const site = new PreparedMatch(raw, pool);
    expect(site.key).toBe(Matcher.keyFor(raw));
    expect(site.coords).toStrictEqual(coords);
    expect(site.expectedLengthM).toBe(1100);
    expect(await matcher.match(raw)).toStrictEqual(result(1112));
    const get = vi.spyOn(site, "coords", "get");
    expect(matcher.cached(site)).toStrictEqual(result(1112));
    expect(get).not.toHaveBeenCalled();
    const again = new Matcher({} as ValhallaClient, join(dir, "cache.sqlite"));
    try {
      expect(again.cached(site)).toStrictEqual(result(1112));
      expect(get).not.toHaveBeenCalled();
    } finally {
      again.close();
      get.mockRestore();
    }
    // Graph changes invalidate both forms, including the result of a prepared request.
    matcher.setGraphVersion("next");
    expect(matcher.cached(site)).toBeNull();
    expect(await matcher.match(site)).toStrictEqual(result(1112));
    expect(matcher.cached(raw)).toStrictEqual(result(1112));
    expect(calls).toBe(2);
  });

  it("rejects a match much longer or shorter than the stretch, and remembers that", async () => {
    answer = async () => result(3000); // a detour, not the road the feed means
    expect(await matcher.match({ coords })).toBeUndefined();
    expect(await matcher.match({ coords })).toBeUndefined();
    expect(calls).toBe(1);
    expect(matcher.stats.rejected).toBe(1);
    // the feed's own length counts over the straight line
    answer = async () => result(2900);
    const curvy = { coords: [...coords, [6.9001, 50.91] as Position], expectedLengthM: 2800 };
    expect((await matcher.match(curvy))?.lengthM).toBe(2900);
  });

  it("rejects a match that jumps across somewhere the input doesn't go", async () => {
    // input along the south bank; the match leaves it and jumps 2.5 km across the water
    const bank: Position[] = [
      [4.88, 52.37],
      [4.9, 52.37],
      [4.92, 52.37],
    ];
    answer = async () => ({
      edges: [],
      shape: [
        [4.88, 52.37],
        [4.9, 52.37],
        [4.9, 52.3925],
        [4.92, 52.3925],
      ],
      lengthM: 2900,
    });
    expect(await matcher.match({ coords: bank, expectedLengthM: 2700 })).toBeUndefined();
    // a long straight stretch along the input is fine
    answer = async () => ({ edges: [], shape: bank, lengthM: 2700 });
    const straight = { coords: [bank[0], bank[2]] as Position[], expectedLengthM: 2700 };
    expect(await matcher.match(straight)).toBeDefined();
  });

  it("does not cache errors: Valhalla being down is retried next time", async () => {
    answer = async () => {
      throw new Error("ECONNREFUSED");
    };
    await expect(matcher.match({ coords })).rejects.toThrow();
    answer = async () => result(1112);
    expect((await matcher.match({ coords }))?.lengthM).toBe(1112);
    expect(calls).toBe(2);
  });

  it("forgets all matches when the routing graph changes", async () => {
    expect(matcher.setGraphVersion("build-1")).toBe(false); // first run: nothing to clear
    await matcher.match({ coords });
    expect(matcher.setGraphVersion("build-1")).toBe(false);
    expect(matcher.cached({ coords })).not.toBeNull();
    expect(matcher.setGraphVersion("build-2")).toBe(true);
    expect(matcher.cached({ coords })).toBeNull();
  });

  it("doesn't keep a match that was running while the graph changed", async () => {
    matcher.setGraphVersion("build-1");
    let finish: (r: MatchResult) => void = () => {};
    answer = () => new Promise<MatchResult>((resolve) => (finish = resolve));
    const pending = matcher.match({ coords });
    await new Promise((r) => setTimeout(r, 0));
    matcher.setGraphVersion("build-2");
    finish(result(1112));
    expect(await pending).toBeUndefined();
    expect(matcher.cached({ coords })).toBeNull();
  });

  it("answers repeats with fresh objects, also after a restart", async () => {
    const shaped = (): MatchResult => ({
      edges: [
        {
          id: 1,
          wayId: 2,
          lengthM: 1112,
          speedKph: 50,
          roadClass: "primary",
          beginShapeIndex: 0,
          endShapeIndex: 1,
        },
      ],
      shape: coords,
      lengthM: 1112,
    });
    answer = async () => shaped();
    await matcher.match({ coords });
    const a = matcher.cached({ coords });
    const b = matcher.cached({ coords });
    expect(a).toStrictEqual(shaped());
    expect(b).toStrictEqual(a);
    expect(b).not.toBe(a); // fresh objects: callers may change them
    // another process (a restart) reads the same from SQLite
    const again = new Matcher({} as ValhallaClient, join(dir, "cache.sqlite"));
    expect(again.cached({ coords })).toStrictEqual(shaped());
    again.close();
  });

  it("retries a failed match after a day", async () => {
    answer = async () => undefined;
    expect(await matcher.match({ coords })).toBeUndefined();
    expect(matcher.cached({ coords })).toBeUndefined();
    vi.useFakeTimers({ now: Date.now() + 25 * 3600_000, toFake: ["Date"] });
    try {
      expect(matcher.cached({ coords })).toBeNull();
      answer = async () => result(1112);
      expect((await matcher.match({ coords }))?.lengthM).toBe(1112);
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands out a copy of a result it couldn't pack, each time", async () => {
    // 9 decimals: not a Valhalla shape, kept as an object
    const odd = (): MatchResult => ({
      edges: [],
      shape: [
        [6.900000001, 50.9],
        [6.9, 50.910000001],
      ],
      lengthM: 1112,
    });
    answer = async () => odd();
    await matcher.match({ coords });
    const a = matcher.cached({ coords });
    expect(a).toStrictEqual(odd());
    a?.shape.push([0, 0]);
    expect(matcher.cached({ coords })).toStrictEqual(odd());
  });

  it("takes over the JSON of versions from before matches were packed", async () => {
    const other = { coords: [coords[0], [6.8, 50.9]] as Position[] };
    await matcher.match({ coords }); // left by a graph from before such a version ran again
    matcher.close();
    const file = join(dir, "cache.sqlite");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE matches (key TEXT PRIMARY KEY, result TEXT, created_at INTEGER)");
    const put = db.prepare("INSERT INTO matches VALUES (?, ?, ?)");
    put.run(Matcher.keyFor(other), JSON.stringify(result(1500)), 1);
    put.run("failed", null, 5);
    db.close();
    for (let start = 0; start < 2; start++) {
      matcher = new Matcher({} as ValhallaClient, file);
      expect(matcher.cached(other)).toStrictEqual(result(1500));
      expect(matcher.cached({ coords })).toBeNull();
      if (!start) matcher.close();
    }
  });

  it("keys a request by its coordinates and options", () => {
    const a = Matcher.keyFor({ coords });
    expect(Matcher.keyFor({ coords: [...coords] })).toBe(a);
    expect(Matcher.keyFor({ coords, options: { searchRadiusM: 30 } })).not.toBe(a);
  });

  it("runs at most `concurrency` matches at once", async () => {
    let running = 0;
    let peak = 0;
    answer = async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return result(1112);
    };
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        matcher.match({
          coords: [
            [6.9, 50.9 + i / 1000],
            [6.9, 50.91 + i / 1000],
          ],
        }),
      ),
    );
    expect(peak).toBeLessThanOrEqual(6);
    expect(calls).toBe(20);
  });
});
