/**
 * Is build B's core/ slower than A's on the host benchmarks? The rounds of
 * scripts/ci/android-bench-ab.sh: in each, both builds ran every operation in a JVM of their
 * own, one right after the other, and Runner.kt reported the median of 15 batches per operation.
 * The rounds are compared in pairs with the web job's verdict (apps/web/scripts/bench-verdict.ts:
 * a limit in percent and in ms, and the sign test), with the limits below.
 */
import {
  type Comparison,
  compare,
  type Limit,
  type Verdict,
} from "../../web/scripts/bench-verdict.ts";

/**
 * The operations that can fail the job, and their limits: about twice the largest paired change
 * in percent and 1.5 times the largest in time of 11 A/A jobs on CI (main against main, 10
 * rounds each, 2026-12-18), in the comments. A change must pass both. A new operation isn't
 * gated until it has a limit here. docs/android-performance.md#on-ci-the-android-perf-job
 */
export const GATES: Record<string, Limit> = {
  "map.style": { rel: 0.05, abs: 0.025 }, // A/A: 0.9 %, 15 µs
  "map.layers": { rel: 0.05, abs: 0.15 }, // 2.1 %, 96 µs
  "map.contours": { rel: 0.05, abs: 0.075 }, // 1.7 %, 48 µs
  "routing.alternatives": { rel: 0.05, abs: 0.2 }, // 1.9 %, 119 µs
  "navigation.drive": { rel: 0.05, abs: 0.012 }, // 1.7 %, 7.6 µs
  "navigation.traffic": { rel: 0.05, abs: 0.006 }, // 1.8 %, 3.5 µs
  "search.typing": { rel: 0.1, abs: 0.008 }, // 4.8 %, 5.5 µs
  "search.suggestions": { rel: 0.15, abs: 0.02 }, // 7.9 %, 14 µs
  "search.nearby": { rel: 0.05, abs: 0.001 }, // 1.1 %, 0.5 µs
  "search.offlineRank": { rel: 0.05, abs: 0.002 }, // 2.5 %, 1.3 µs
};

/** What Runner.kt prints with --json. */
export interface Round {
  benchmarks: Array<{ name: string; medianMs: number; samplesMs: number[] }>;
}

/** Each operation's median per round, -1 in a round without it; in the order they ran. */
export function series(rounds: Round[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  rounds.forEach((round, i) => {
    for (const { name, medianMs } of round.benchmarks) {
      if (!out.has(name)) out.set(name, Array(rounds.length).fill(-1));
      (out.get(name) as number[])[i] = medianMs;
    }
  });
  return out;
}

export interface Result {
  rows: Comparison[];
  /** operations only one build has (new or removed ones): not compared */
  onlyA: string[];
  onlyB: string[];
}

export function compareRounds(a: Round[], b: Round[], gates = GATES): Result {
  const sa = series(a);
  const sb = series(b);
  const rows: Comparison[] = [];
  for (const [name, timesA] of sa) {
    const timesB = sb.get(name);
    // (for undefined, compare() looks the limit up among the web's: none is named like these)
    if (timesB) rows.push(compare(name, "ms", timesA, timesB, gates[name]));
  }
  return {
    rows,
    onlyA: [...sa.keys()].filter((n) => !sb.has(n)),
    onlyB: [...sb.keys()].filter((n) => !sa.has(n)),
  };
}
/** Milliseconds as ms, or µs below 1 ms, with three significant digits or so. */
export function formatMs(v: number, sign = false): string {
  if (Number.isNaN(v)) return "–";
  const plus = sign && v > 0 ? "+" : "";
  const abs = Math.abs(v);
  const digits = (x: number) => (x >= 100 ? 0 : x >= 10 ? 1 : 2);
  if (abs === 0) return "0 ms";
  if (abs >= 1) return `${plus}${v.toFixed(digits(abs))} ms`;
  return `${plus}${(v * 1000).toFixed(digits(abs * 1000))} µs`;
}
const percent = (v: number) => `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)} %`;
const limitText = (l: Limit) => `+${Math.round(l.rel * 100)} %, +${formatMs(l.abs)}`;
const MARK: Record<Verdict, string> = {
  slower: "❌ slower",
  faster: "✅ faster",
  same: "same",
  "too few": "too few rounds",
};

/** A Markdown table: one row per operation, in the order they ran. */
export function table(rows: Comparison[], names = { a: "main", b: "PR" }, gates = GATES): string {
  const lines = [
    `| operation | ${names.a} | ${names.b} | change (paired median) | rounds slower | verdict |`,
    "| --- | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const r of rows) {
    const limit = gates[r.scenario];
    const verdict = r.gated || r.verdict === "too few" ? MARK[r.verdict] : "(not gated)";
    lines.push(
      `| ${r.scenario}${limit ? ` (limit ${limitText(limit)})` : ""} | ${formatMs(r.medianA)} | ${formatMs(r.medianB)} | ${formatMs(r.delta, true)} (${percent(r.rel)}) | ${r.slowerRounds}/${r.n} | ${verdict} |`,
    );
  }
  return lines.join("\n");
}

/**
 * Several A/A runs: per operation, the largest paired change of any run (in % and in time),
 * the largest share of slower rounds, and how many runs called it slower, next to its limit.
 */
export function noiseTable(runs: Comparison[][], gates = GATES): string {
  const byOp = new Map<string, Comparison[]>();
  for (const r of runs.flat()) byOp.set(r.scenario, [...(byOp.get(r.scenario) ?? []), r]);
  const lines = [
    `| operation | median | A/A max (${runs.length} runs) | most rounds slower | limit | runs called slower |`,
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const [op, list] of byOp) {
    const rel = Math.max(...list.map((r) => Math.abs(r.rel)));
    const delta = Math.max(...list.map((r) => Math.abs(r.delta)));
    const most = list.reduce((m, r) => (r.slowerRounds / r.n > m.slowerRounds / m.n ? r : m));
    const limit = gates[op];
    lines.push(
      `| ${op} | ${formatMs(list[0]?.medianA ?? Number.NaN)} | ${(rel * 100).toFixed(1)} %, ${formatMs(delta)} | ${most.slowerRounds}/${most.n} | ${limit ? limitText(limit) : "–"} | ${list.filter((r) => r.verdict === "slower").length} |`,
    );
  }
  return lines.join("\n");
}
