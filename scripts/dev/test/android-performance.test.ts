import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const metrics = `loading.map loading.traffic loading.place loading.index pan.frame pan.settle
zoom.frame zoom.settle search.typed search.repeat search.offline routing.first routing.alternatives
navigation.frame navigation.fixes navigation.traffic diagnostic.pan-p95 diagnostic.zoom-p95
diagnostic.navigation-p95`.split(/\s+/);

function log(...times: number[]) {
  return [10_000, ...times]
    .flatMap((ms, round) => metrics.map((key) => `OwmBench: OWM_PERF ${round} ${key} ${ms}\n`))
    .join("");
}

function compare(...logs: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "owm-bench-"));
  try {
    const files = logs.map((contents, i) => {
      const path = join(dir, `${i}.log`);
      writeFileSync(path, contents);
      return path;
    });
    return spawnSync(
      process.execPath,
      ["apps/android/scripts/compare-performance.ts", "--rounds=2", ...files],
      {
        encoding: "utf8",
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("pools full rounds in both orders, ignores warm-up and weights each area equally", () => {
  const after = (a: number, b: number) =>
    log(a, b).replace(
      /(loading\.\w+|pan\.frame) (\d+)/g,
      (_, key, ms) => `${key} ${Number(ms) / 4}`,
    );
  const { status, stdout } = compare(log(9, 10), after(9, 10), log(12, 100), after(12, 100));
  expect(status).toBe(0);
  expect(stdout).toMatch(/loading.map\s+11.00\s+2.75/);
  // Loading takes a quarter as long. Pan takes half as long in the geometric mean.
  expect(stdout).toMatch(/Overall time\s+-29.3%/);
  // Two of the six waits (map and place) cost a quarter as much. Frame gaps are separate.
  expect(stdout).toMatch(/Sum of map-to-route waits\s+66.00\s+49.50\s+-25.0%/);
});

it("pairs index opening with the first search batch before taking the median", () => {
  const normal = log(10, 10);
  const slowOpen = normal.replace("1 loading.index 10", "1 loading.index 110");
  const slowSearch = normal.replace("2 search.offline 10", "2 search.offline 110");
  const { status, stdout } = compare(normal, slowOpen, normal, slowSearch);
  expect(status).toBe(0);
  // Totals are 120, 20, 20 and 120. Adding the two medians would give 20.
  expect(stdout).toMatch(/Offline open \+ queries\s+20.00\s+70.00\s+250.0%/);
});

it("can isolate a cache hit and rejects incomplete, duplicate or invalid samples", () => {
  const normal = log(20, 20);
  const cached = normal.replaceAll("search.repeat 20", "search.repeat 1");
  const { stdout } = compare(normal, cached);
  expect(stdout).toMatch(/Overall time\s+-15.3%/);
  expect(stdout).toMatch(/Overall if repeat search tied\s+-?0.0%/);
  for (const bad of [
    log(20),
    normal + normal,
    normal.replace("1 pan.frame", "1 other"),
    log(0, 20),
  ]) {
    expect(compare(normal, bad).status).toBe(1);
  }
});
