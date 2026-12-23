import { describe, expect, it } from "vitest";
import { mapConcurrent } from "../src/sources/types.ts";

describe("mapConcurrent", () => {
  it("lets the event loop turn during a long loop, and keeps the order", async () => {
    const items = Array.from({ length: 200 }, (_, i) => i);
    const done: number[] = [];
    let turns = 0;
    const count = () => {
      turns++;
      timer = setImmediate(count);
    };
    let timer = setImmediate(count);
    const results = await mapConcurrent(items, 8, async (i) => {
      const until = performance.now() + 1; // work, all of it in memory
      while (performance.now() < until);
      await undefined;
      done.push(i);
      return -i;
    });
    clearImmediate(timer);
    expect(turns).toBeGreaterThan(1);
    expect(done).toEqual(items);
    expect(results).toEqual(items.map((i) => -i));
  });
});
