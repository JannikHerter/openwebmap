import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareRounds,
  formatMs,
  noiseTable,
  type Round,
  table,
} from "../../apps/android/scripts/host-bench-verdict.ts";

const BASE = [1.0, 1.1, 0.9, 1.05, 0.98, 1.02, 1.01, 0.99, 1.005, 0.995];
const gates = { "map.style": { rel: 0.1, abs: 0.05 } };

/** Runner.kt's --json line for each round: map.style at `times`, search.typing at 20 µs. */
function rounds(times: number[], extra?: string): Round[] {
  return times.map((t) => ({
    benchmarks: [
      { name: "map.style", medianMs: t, samplesMs: [t] },
      { name: "search.typing", medianMs: 0.02, samplesMs: [0.02] },
      ...(extra ? [{ name: extra, medianMs: 1, samplesMs: [1] }] : []),
    ],
  }));
}

describe("compareRounds", () => {
  it("calls a clear, consistent slowdown of a gated operation slower", () => {
    const { rows } = compareRounds(rounds(BASE), rounds(BASE.map((t) => t * 1.3)), gates);
    const style = rows.find((r) => r.scenario === "map.style");
    expect(style?.verdict).toBe("slower");
    expect(style?.slowerRounds).toBe(10);
    // not gated: shown, never slower
    expect(rows.find((r) => r.scenario === "search.typing")?.gated).toBe(false);
  });

  it("keeps a change below the limits the same", () => {
    const { rows } = compareRounds(rounds(BASE), rounds(BASE.map((t) => t * 1.05)), gates);
    expect(rows.find((r) => r.scenario === "map.style")?.verdict).toBe("same");
  });

  it("lists operations only one build has instead of comparing them", () => {
    const r = compareRounds(rounds(BASE, "map.old"), rounds(BASE, "search.new"), gates);
    expect(r.onlyA).toEqual(["map.old"]);
    expect(r.onlyB).toEqual(["search.new"]);
    expect(r.rows.map((x) => x.scenario)).toEqual(["map.style", "search.typing"]);
  });

  it("pairs rounds by position and skips a round without the operation", () => {
    const b = rounds(BASE.map((t) => t * 1.3));
    (b[0] as Round).benchmarks = (b[0] as Round).benchmarks.filter((x) => x.name !== "map.style");
    const style = compareRounds(rounds(BASE), b, gates).rows[0];
    expect(style?.n).toBe(9);
  });
});

describe("formatMs", () => {
  it("shows short times in µs", () => {
    expect(formatMs(0.0123)).toBe("12.3 µs");
    expect(formatMs(0.5)).toBe("500 µs");
    expect(formatMs(2.345)).toBe("2.35 ms");
    expect(formatMs(123.4)).toBe("123 ms");
    expect(formatMs(0.002, true)).toBe("+2.00 µs");
    expect(formatMs(Number.NaN)).toBe("–");
  });
});

describe("tables", () => {
  it("names the limits and marks the verdict", () => {
    const { rows } = compareRounds(rounds(BASE), rounds(BASE.map((t) => t * 1.3)), gates);
    const md = table(rows, { a: "main", b: "PR" }, gates);
    expect(md).toContain("| map.style (limit +10 %, +50.0 µs) | 1.00 ms | 1.30 ms |");
    expect(md).toContain("❌ slower");
    expect(md).toContain(
      "| search.typing | 20.0 µs | 20.0 µs | 0 ms (0.0 %) | 0/10 | (not gated) |",
    );
  });

  it("gives the largest A/A change per operation", () => {
    const runs = [1.02, 1.04].map(
      (f) => compareRounds(rounds(BASE), rounds(BASE.map((t) => t * f)), gates).rows,
    );
    const md = noiseTable(runs, gates);
    expect(md).toContain("| map.style | 1.00 ms | 4.0 %, 40.1 µs | 10/10 | +10 %, +50.0 µs | 0 |");
  });
});

describe("host-bench-compare.ts", () => {
  function compare(slowdown: number) {
    const dir = mkdtempSync(join(tmpdir(), "owm-host-bench-"));
    try {
      mkdirSync(join(dir, "rounds"));
      rounds(BASE).forEach((r, i) => {
        const n = String(i + 1).padStart(2, "0");
        writeFileSync(join(dir, "rounds", `${n}-a.json`), JSON.stringify(r));
        const b = r.benchmarks.map((x) => ({ ...x, medianMs: x.medianMs * slowdown }));
        writeFileSync(join(dir, "rounds", `${n}-b.json`), JSON.stringify({ benchmarks: b }));
      });
      writeFileSync(join(dir, "notes.md"), "A was built with its own harness.\n");
      return spawnSync(
        process.execPath,
        ["apps/android/scripts/host-bench-compare.ts", dir, "--names=main,PR"],
        { encoding: "utf8" },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("passes the same times, with the notes in the summary", () => {
    const r = compare(1);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("10 rounds, main and PR in turns");
    expect(r.stdout).toContain("A was built with its own harness.");
  });

  it("fails on an operation clearly slower than its real limit", () => {
    // map.style at 1 ms → 1.3 ms: beyond 5 % and 25 µs; search.typing's 20 µs → 26 µs
    // stays below its 8 µs
    const r = compare(1.3);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("**PR is slower** in map.style.");
  });
});
