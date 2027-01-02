import { afterEach, describe, expect, it, vi } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  indexJunctions,
  type Junction,
  parseJunctionNumbers,
  resolveJunctions,
} from "./junctions.ts";

// two "12"s in different towns; the trip near Utrecht uses the near one
const junctions = indexJunctions([
  [5.1, 52.09, "12"],
  [6.5, 52.5, "12"],
  [5.12, 52.1, "45"],
  [5.15, 52.11, "07"],
  [4.0, 51.0, "07"],
]);

describe("parseJunctionNumbers", () => {
  it("reads numbers as people write them", () => {
    expect(parseJunctionNumbers("12 - 45, 07 > 33")).toEqual(["12", "45", "7", "33"]);
    // an Arabic or Persian keyboard
    expect(parseJunctionNumbers("12 ٤٥ 7 ۳۳")).toEqual(["12", "45", "7", "33"]);
    expect(parseJunctionNumbers("  ")).toEqual([]);
  });

  it("keeps every junction in a list copied from a message", () => {
    const numbers = ["52", "15", "63", "40"];
    expect(parseJunctionNumbers("52 → 15 → 63 → 40. ")).toEqual(numbers);
    expect(parseJunctionNumbers("52 15/63 40")).toEqual(numbers);
    expect(parseJunctionNumbers("52 ١٥، ۶۳ 40")).toEqual(numbers);
    expect(parseJunctionNumbers("01a – B2")).toEqual(["1A", "B2"]);
  });

  it("rejects the whole list if a stop cannot be read", () => {
    for (const text of ["52 15? 63 40", "52 15.63 40", "52 12345 40", "52 via bridge 40"]) {
      expect(parseJunctionNumbers(text)).toBeNull();
    }
  });
});

describe("resolveJunctions", () => {
  it("takes each junction nearest to the one before", () => {
    const r = resolveJunctions(junctions, ["12", "45", "7"], [5.09, 52.09]);
    expect(r).toEqual({
      ok: true,
      points: [
        [5.1, 52.09],
        [5.12, 52.1],
        [5.15, 52.11],
      ],
    });
  });

  it("says which number is missing where", () => {
    expect(resolveJunctions(junctions, ["12", "99"], [5.09, 52.09])).toEqual({
      ok: false,
      missing: "99",
      after: "12",
    });
    expect(resolveJunctions(junctions, ["45"], [8, 50])).toEqual({ ok: false, missing: "45" });
  });
});

describe("planJunctions", () => {
  const near: LngLat = [5.25, 52.25];
  const tile = "cycling-10-104";
  const path = `/tiles/junctions/${tile}.json`;
  const full = "/tiles/junctions-cycling.json";
  const active = () => false;
  const local = (junctions: Junction[], id = tile) =>
    Response.json({ tile: id, radiusM: 65_000, junctions });

  async function planner(...responses: Response[]) {
    vi.resetModules();
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
      expect(options.referrerPolicy).toBe("no-referrer");
      calls.push(url);
      return responses.shift() ?? new Response(null, { status: 404 });
    });
    const { planJunctions } = await import("./junctions.ts");
    return { planJunctions, calls };
  }

  afterEach(() => vi.unstubAllGlobals());

  it("shares one coarse request, keeps the first tie and resolves edits from the new start", async () => {
    const { planJunctions, calls } = await planner(
      local([
        [5.34375, 52.25, "007"],
        [5.15625, 52.25, "7"],
        [5.34375, 52.25, "7"],
      ]),
      local([], "cycling-11-104"),
      local([], "hiking-10-104"),
    );
    const first = planJunctions("cycling", ["7"], near, active);
    const moved = planJunctions("cycling", ["7"], [5.13789, 52.2444], active);
    expect(await first).toEqual({ ok: true, points: [[5.34375, 52.25]] });
    expect(await moved).toEqual({ ok: true, points: [[5.15625, 52.25]] });
    expect(await planJunctions("cycling", ["7", "99"], near, active)).toEqual({
      ok: false,
      missing: "99",
      after: "7",
    });
    // Cross a cell edge within the cached area. For a repeated number skip the current
    // junction and its identical duplicate, including on the last of 40 searches.
    const repeat = Array<string>(40).fill("7");
    const points = repeat.map((_, i) => [i % 2 === 0 ? 5.34375 : 5.15625, 52.25]);
    expect(await planJunctions("cycling", repeat, [5.5, 52.25], active)).toEqual({
      ok: true,
      points,
    });
    expect(await planJunctions("cycling", ["7"], [5.9, 52.25], active)).toEqual({
      ok: false,
      missing: "7",
    });
    expect(await planJunctions("hiking", ["7"], near, active)).toEqual({ ok: false, missing: "7" });
    expect(calls).toEqual([
      path,
      "/tiles/junctions/cycling-11-104.json",
      "/tiles/junctions/hiking-10-104.json",
    ]);
  });

  it("requires the whole first search circle before reporting a miss", async () => {
    const { planJunctions, calls } = await planner(
      Response.json({ tile, radiusM: 29_000, junctions: [] }),
      Response.json([[5.25, 52.518, "7"]]),
    );
    expect(await planJunctions("cycling", ["7"], near, active)).toEqual({
      ok: true,
      points: [[5.25, 52.518]],
    });
    expect(calls).toEqual([path, full]);
  });

  it("starts over when the last search can reach outside, even if a candidate is present", async () => {
    // At 52.82 the 15 km search reaches further north than the tile. The new build
    // also moved the first junction. No part of the old answer should survive.
    const rows: Junction[] = [
      [5.25, 52.71, "1"],
      [5.25, 52.82, "2"],
    ];
    const all: Junction[] = [
      [5.25, 52.7, "1"],
      [5.25, 52.82, "2"],
      [5.25, 52.84, "3"],
    ];
    for (const extra of [[], [[5.25, 52.72, "3"]]] as Junction[][]) {
      const { planJunctions, calls } = await planner(
        local([...rows, ...extra]),
        Response.json(all),
      );
      const start: LngLat = [5.25, 52.49];
      for (const numbers of [
        ["1", "2", "3"],
        ["1", "2", "4"],
      ]) {
        expect(await planJunctions("cycling", numbers, start, active)).toEqual(
          resolveJunctions(indexJunctions(all), numbers, start),
        );
      }
      expect(calls).toEqual([path, full]);
    }
  });

  it("falls back on an old server or unusable tile and retries a failed full download", async () => {
    const { planJunctions, calls } = await planner(
      new Response(null, { status: 404 }),
      new Response(null, { status: 503 }),
      Response.json({ tile, radiusM: 65_000, junctions: [[5.25, 52.25, "7"], []] }),
      Response.json([[5.27, 52.25, "7"]]),
    );
    await expect(planJunctions("cycling", ["7"], near, active)).rejects.toThrow("HTTP 503");
    expect(await planJunctions("cycling", ["7"], near, active)).toEqual({
      ok: true,
      points: [[5.27, 52.25]],
    });
    expect(calls).toEqual([path, full, path, full]);
  });

  it("does not start a full download for a cancelled plan", async () => {
    const { planJunctions, calls } = await planner();
    let cancelled = false;
    const old = planJunctions("cycling", ["7"], near, () => cancelled);
    cancelled = true;
    expect(await old).toBeUndefined();
    expect(calls).toEqual([path]);
  });
});
