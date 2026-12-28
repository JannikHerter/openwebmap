import { webcrypto } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { Files } from "../src/sim/files.ts";
import { Kernel, type Owner } from "../src/sim/kernel.ts";

const HOUR = 3_600_000;

function owner(name = "somebody"): Owner & { alive: boolean; errors: unknown[] } {
  const errors: unknown[] = [];
  return { name, alive: true, errors, failed: (error) => errors.push(error) };
}

test("things happen by the clock, at the same time in the order they were asked for", async () => {
  const kernel = new Kernel({ seed: 1, start: 1000 });
  const me = owner();
  const seen: string[] = [];
  const see = (what: string) => () => seen.push(`${what} ${kernel.now}`);
  kernel.after(HOUR, me, "late", see("late"));
  kernel.after(5, me, "first", see("first"));
  kernel.after(5, me, "second", see("second"));
  kernel.after(6, me, "never", see("never")).cancelled = true;
  await kernel.run(HOUR);
  expect(seen).toEqual(["first 1005", "second 1005"]);
  expect(kernel.now).toBe(HOUR);
  await kernel.run(2 * HOUR);
  expect(seen.at(-1)).toBe(`late ${1000 + HOUR}`);
});

test("everything that follows in memory is over before the next event", async () => {
  const kernel = new Kernel({ seed: 1, start: 0 });
  const seen: string[] = [];
  kernel.after(1, owner(), "long", async () => {
    for (let i = 0; i < 100; i++) await null;
    seen.push("long is over");
  });
  kernel.after(1, owner(), "next", () => seen.push("next"));
  await kernel.run(10);
  expect(seen).toEqual(["long is over", "next"]);
});

test("the clock waits for a real thread", async () => {
  const kernel = new Kernel({ seed: 1, start: 0 });
  const times: number[] = [];
  kernel.after(1, owner(), "digest", async () => {
    await kernel.hold(webcrypto.subtle.digest("SHA-256", new Uint8Array(1_000_000)));
    times.push(kernel.now);
  });
  kernel.after(2, owner(), "later", () => times.push(kernel.now));
  await kernel.run(10);
  expect(times).toEqual([1, 2]);
});

test("nothing happens to the dead, and an error stays with whose it is", async () => {
  const kernel = new Kernel({ seed: 1, start: 0 });
  const [dead, clumsy] = [owner("dead"), owner("clumsy")];
  let ran = false;
  kernel.after(2, dead, "too late", () => {
    ran = true;
  });
  kernel.after(1, clumsy, "oops", () => {
    dead.alive = false;
    throw new Error("oops");
  });
  await kernel.run(10);
  expect(ran).toBe(false);
  expect(clumsy.errors).toHaveLength(1);
});

test("nothing is written outside, and the time zone of whoever runs it stays", async () => {
  const kernel = new Kernel({ seed: 1, start: 0 });
  const dir = mkdtempSync(join(tmpdir(), "bottle-files-"));
  const files = new Files(kernel, dir);
  expect(files.toWrite("/bottle/a/b")).toBe(join(dir, "a/b"));
  for (const path of ["/bottle-other/a", "/bottle/../etc/a", "/etc/a"])
    expect(() => files.toWrite(path), path).toThrow("EROFS");
  rmSync(dir, { recursive: true });
  const { TZ } = process.env;
  process.env.TZ = "Asia/Tokyo";
  let inside = "";
  kernel.after(1, owner(), "looks", () => {
    inside = String(process.env.TZ);
  });
  await kernel.run(10);
  const after = process.env.TZ;
  if (TZ === undefined) delete process.env.TZ;
  else process.env.TZ = TZ;
  expect([inside, after]).toEqual(["UTC", "Asia/Tokyo"]);
});

test("a stream of chance doesn't depend on how much others drew", () => {
  const [a, b] = [new Kernel({ seed: 7, start: 0 }), new Kernel({ seed: 7, start: 0 })];
  a.random.fork("weather").next();
  expect(a.random.fork("roads").next()).toBe(b.random.fork("roads").next());
  expect(new Kernel({ seed: 8, start: 0 }).random.fork("roads").next()).not.toBe(
    new Kernel({ seed: 7, start: 0 }).random.fork("roads").next(),
  );
});
