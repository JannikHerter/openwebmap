import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TtlCache } from "../src/cache.ts";

describe("TtlCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops each entry when its time is over, without being asked again", () => {
    const cache = new TtlCache<string>(8, 60_000);
    cache.set("a", "first");
    vi.advanceTimersByTime(40_000);
    cache.set("b", "second");
    expect(cache.get("a")).toBe("first");
    vi.advanceTimersByTime(20_001);
    expect(cache.size).toBe(1);
    expect(cache.get("b")).toBe("second");
    vi.advanceTimersByTime(40_000);
    expect(cache.size).toBe(0);
    // an empty cache keeps no timer, a new entry starts one again
    expect(vi.getTimerCount()).toBe(0);
    cache.set("c", "third");
    vi.advanceTimersByTime(60_001);
    expect(cache.size).toBe(0);
  });

  it("gives an entry set again its full time", () => {
    const cache = new TtlCache<string>(8, 60_000);
    cache.set("a", "old");
    vi.advanceTimersByTime(40_000);
    cache.set("a", "new");
    vi.advanceTimersByTime(40_000);
    expect(cache.get("a")).toBe("new");
    vi.advanceTimersByTime(20_001);
    expect(cache.size).toBe(0);
  });
});
