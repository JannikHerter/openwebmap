import { describe, expect, it, vi } from "vitest";
import { forEachConcurrent } from "../src/sources/types.ts";

describe("forEachConcurrent", () => {
  it("lets the event loop turn during a long loop, and keeps the order", async () => {
    const items = Array.from({ length: 200 }, (_, i) => i);
    const done: [number, number][] = [];
    let now = performance.now();
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    let turns = 0;
    const count = () => {
      turns++;
      timer = setImmediate(count);
    };
    let timer = setImmediate(count);
    try {
      await forEachConcurrent(items, 8, async (item, index) => {
        now += 1; // one millisecond of work, all of it in memory
        await undefined;
        done.push([index, item]);
      });
    } finally {
      clearImmediate(timer);
      clock.mockRestore();
    }
    expect(turns).toBeGreaterThan(1);
    expect(done).toEqual(items.map((item, index) => [index, item]));
  });
});
