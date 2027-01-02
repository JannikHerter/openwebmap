import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEBOUNCE_MS,
  MAX_WAIT_MS,
  scheduleSearch,
  searchDelay,
  stillMatching,
} from "./asYouType.ts";
import type { Place } from "./photon.ts";

const place = (name: string, address?: string, tags?: Record<string, string>): Place => ({
  id: name,
  name,
  lngLat: [0, 0],
  ...(address ? { address } : {}),
  ...(tags ? { tags } : {}),
});

describe("searchDelay", () => {
  it("searches at once for the first query", () => {
    expect(searchDelay(1000, undefined, false)).toBe(0);
  });

  it("waits a moment after a key, but searches at least every MAX_WAIT_MS while typing", () => {
    // a key right after a search: the debounce
    expect(searchDelay(1000, 1000, false)).toBe(DEBOUNCE_MS);
    // keys every 110 ms: the next search goes out MAX_WAIT_MS after the last one
    expect(searchDelay(1110, 1000, false)).toBe(DEBOUNCE_MS);
    expect(searchDelay(1220, 1000, true)).toBe(MAX_WAIT_MS - 220);
    expect(searchDelay(1000 + MAX_WAIT_MS + 50, 1000, true)).toBe(0);
  });

  it("searches on the key at a slower pace, but keeps batching through an uneven burst", () => {
    expect(searchDelay(1200, 1000, false)).toBe(0);
    expect(searchDelay(1400, 1200, false)).toBe(0);
    expect(searchDelay(1200, 1000, true)).toBe(MAX_WAIT_MS - 200);
  });
});

describe("scheduleSearch", () => {
  afterEach(() => vi.useRealTimers());

  it("sends immediately without a timer on the first key or a cache hit", () => {
    vi.useFakeTimers();
    const search = vi.fn();
    const queued = scheduleSearch(search, 0);
    expect(search).toHaveBeenCalledOnce();
    queued.sendNow();
    expect(search).toHaveBeenCalledOnce();
  });

  it("sends exactly once on Enter, replacing the waiting search when typing on", () => {
    vi.useFakeTimers();
    const search = vi.fn();
    const replaced = scheduleSearch(() => search("Berl"), DEBOUNCE_MS);
    replaced.cancel();
    const queued = scheduleSearch(() => search("Berlin"), DEBOUNCE_MS);
    expect(search).not.toHaveBeenCalled();
    queued.sendNow();
    expect(search).toHaveBeenCalledWith("Berlin");
    queued.sendNow();
    vi.advanceTimersByTime(MAX_WAIT_MS);
    expect(search).toHaveBeenCalledOnce();
  });
});

describe("stillMatching", () => {
  const cologne = [
    place("Cologne Cathedral", "Domkloster 4, 50667 Cologne", { name: "Kölner Dom" }),
    place("Kölner Domshop", "Domkloster, Cologne"),
    place("Kölner Zoo", "Riehler Straße 173, Cologne"),
    place("Köln Hauptbahnhof", "Trankgasse, Cologne"),
  ];

  it("shows the results of the query being typed on, narrowed to what still fits", () => {
    expect(stillMatching(cologne, "Kölner D", "Kölner Do").map((p) => p.name)).toEqual([
      "Cologne Cathedral",
      "Kölner Domshop",
    ]);
  });

  it("matches without accents and case", () => {
    expect(stillMatching(cologne, "kolner", "KOLNER ZO").map((p) => p.name)).toEqual([
      "Kölner Zoo",
    ]);
  });

  it("reads the abbreviations the search expands", () => {
    expect(stillMatching(cologne, "Köln", "Köln Hbf").map((p) => p.name)).toEqual([
      "Köln Hauptbahnhof",
    ]);
    const hbf = { ...place("Dresden Hbf"), category: "railway=station" };
    for (const typed of ["Dresden Hauptb", "Dresden Hb", "Dresden Hbf"])
      expect(stillMatching([hbf], "Dresden H", typed)).toEqual([hbf]);
  });

  it("shows nothing of a query the typed text doesn't continue", () => {
    expect(stillMatching(cologne, "Kölner Dom", "Kölner D")).toEqual([]);
    expect(stillMatching(cologne, "Köln", "Bonn")).toEqual([]);
    expect(stillMatching(cologne, "", "Köln")).toEqual([]);
  });

  it("all of them for their own query, whatever the case", () => {
    expect(stillMatching(cologne, "Kölner D", "kölner d")).toHaveLength(4);
  });
});
