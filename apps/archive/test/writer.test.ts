import { appendFile, readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { archive, MIN, T0 } from "./fakes.ts";

describe("StreamWriter", () => {
  it("appends to one file per day, and opens a new one after midnight", async () => {
    const a = await archive();
    const w = a.writer("flow/x");
    expect(w.begins(T0)).toBe(true);
    await w.append([{ n: 1 }], T0);
    expect(w.begins(T0 + 5 * MIN)).toBe(false);
    await w.append([{ n: 2 }, { n: 3 }], T0 + 5 * MIN);
    const tomorrow = T0 + 16 * 60 * MIN;
    expect(w.begins(tomorrow)).toBe(true);
    await w.append([{ n: 4 }], tomorrow);
    expect(await a.read("flow/x")).toEqual([[{ n: 1 }, { n: 2 }, { n: 3 }], [{ n: 4 }]]);
    expect((await a.files("flow/x")).map((f) => f.slice(a.dir.length))).toEqual([
      "/flow/x/2026-12/2026-12-24T080000Z.ndjson.zst",
      "/flow/x/2026-12/2026-12-25T000000Z.ndjson.zst",
    ]);
  });

  it("starts a file of its own after a restart, also in the same second", async () => {
    const a = await archive();
    await a.writer("flow/x").append([{ n: 1 }], T0);
    const again = a.writer("flow/x");
    expect(again.begins(T0)).toBe(true);
    await again.append([{ n: 2 }], T0);
    expect(await a.read("flow/x")).toEqual([[{ n: 1 }], [{ n: 2 }]]);
  });

  it("reads everything before a frame that a crash cut off", async () => {
    const a = await archive();
    const w = a.writer("flow/x");
    await w.append([{ n: 1 }], T0);
    const [file = ""] = await a.files("flow/x");
    const whole = (await readFile(file)).length;
    // (long, and hard to pack: only then does the reader come to its end in several steps)
    const text = Array.from({ length: 60_000 }, (_, i) => (i * 7919) % 10_007).join();
    await w.append([{ n: 2, text }], T0 + MIN);
    const both = await readFile(file);
    for (const cut of [whole + 3, whole + 12, both.length - 5]) {
      await writeFile(file, both.subarray(0, cut));
      expect(await a.read("flow/x")).toEqual([[{ n: 1 }]]);
    }
  });

  it("reports a damaged frame instead of ending quietly", async () => {
    const a = await archive();
    const w = a.writer("flow/x");
    await w.append([{ text: "abcdefghijklmnopqrstuvwxyz" }], T0);
    const [file = ""] = await a.files("flow/x");
    const bytes = await readFile(file);
    bytes[bytes.length - 8] = (bytes[bytes.length - 8] as number) ^ 0xff;
    await writeFile(file, bytes);
    await appendFile(file, "");
    await expect(a.read("flow/x")).rejects.toThrow();
  });
});

describe("Budget", () => {
  it("stops at the archive's limit, deletes nothing, and goes on once there is room", async () => {
    let free = 1000;
    const a = await archive({ minFreeBytes: 900, free: async () => free });
    const w = a.writer("flow/x");
    expect(await w.append([{ n: 1 }], T0)).toBe(true);
    free = 901;
    expect(await w.append([{ n: 2 }], T0 + MIN)).toBe(false);
    expect(a.budget.problem).toMatch(/free on the disk/);
    // what refers to the line that wasn't written can't be read: a new file
    expect(w.begins(T0 + 2 * MIN)).toBe(true);
    free = 1000;
    expect(await w.append([{ n: 3 }], T0 + 2 * MIN)).toBe(true);
    expect(a.budget.problem).toBeUndefined();
    expect(await a.read("flow/x")).toEqual([[{ n: 1 }], [{ n: 3 }]]);
  });

  it("counts what two streams write at once, and says when something was written", async () => {
    const a = await archive({ maxBytes: 100 });
    const both = await Promise.all([a.budget.take(60), a.budget.take(60)]);
    expect(both).toEqual([true, false]);
    expect([a.budget.bytes, a.budget.wroteAt]).toEqual([60, 0]);
    const b = await archive();
    await b.writer("flow/x").append([{ n: 1 }], T0);
    expect(b.budget.wroteAt).toBe(T0);
  });

  it("counts what is there from before", async () => {
    const first = await archive();
    await first.writer("flow/x").append([{ n: 1 }], T0);
    const again = await archive({ dir: first.dir, maxBytes: first.budget.bytes + 5 });
    expect(again.budget.bytes).toBe(first.budget.bytes);
    expect(await again.writer("flow/x").append([{ n: 2 }], T0 + MIN)).toBe(false);
    expect(again.budget.problem).toMatch(/limit/);
  });
});
