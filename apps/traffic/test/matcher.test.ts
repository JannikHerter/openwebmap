import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Matcher } from "../src/matcher.ts";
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
