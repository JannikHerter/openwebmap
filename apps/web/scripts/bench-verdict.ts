/**
 * Is build B slower than build A? From `bench --out` samples taken in turns: the n-th sample
 * of each build is from the same round (same city, same query, one right after the other), so
 * the rounds are compared in pairs, and a runner that is slow for a while slows both alike.
 *
 * A metric is "slower" only when all three hold:
 * - the median of the paired differences is above its limit in percent of A's median (`rel`),
 * - and above its limit in ms (`abs`): a few ms on a short time are no regression,
 * - and B was slower in so many rounds that chance would do that less than 5 % of the time
 *   (one-sided sign test): one outlier round can't decide it.
 * The limits come from runs of main against main on CI (docs/development.md#measuring-speed).
 */

export interface Limit {
  /** share of A's median, 0.1 = 10 % */
  rel: number;
  /** ms */
  abs: number;
}

/**
 * The metrics that can fail the job, and their limits: above the largest paired change of 12
 * A/A jobs on CI (main against main, 10 rounds each, 2026-12-18), in the comments, in % and
 * in ms; a change must pass both. The others are only shown: frame times and input delays
 * (software rendering, steps of 16.7 ms), and times that are a few ms against a local backend.
 */
export const GATES: Record<string, Limit> = {
  "load-cold fcp": { rel: 0.1, abs: 25 }, // A/A: 6.2 %, 8 ms
  "load-cold searchBox": { rel: 0.1, abs: 25 }, // 3.3 %, 7 ms
  "load-cold mapDrawn": { rel: 0.1, abs: 150 }, // 5.2 %, 98 ms
  "load-cold longTaskMs": { rel: 0.15, abs: 200 }, // 8.0 %, 155 ms
  "load-warm fcp": { rel: 0.1, abs: 25 }, // 11.1 %, 12 ms
  "load-warm searchBox": { rel: 0.1, abs: 25 }, // 2.8 %, 4 ms
  "load-warm mapDrawn": { rel: 0.1, abs: 150 }, // 2.1 %, 33 ms
  "load-warm longTaskMs": { rel: 0.1, abs: 200 }, // 3.6 %, 64 ms
  "jump toSharpMs": { rel: 0.2, abs: 300 }, // 14.1 %, 263 ms
  "search firstSuggestMs": { rel: 0.15, abs: 30 }, // 7.7 %, 13 ms
  "search cardMs": { rel: 0.25, abs: 30 }, // 1.7 %, 0 ms
  "search mapThereMs": { rel: 0.1, abs: 150 }, // 2.8 %, 56 ms
  "click placeCardMs": { rel: 0.25, abs: 30 }, // 34.3 %, 7 ms
};

/** Not times: counts and sizes (budgets of their own), and network times of a local replay. */
const NOT_TIMES = new Set([
  "jsKB",
  "requests",
  "tilesBeforeDrawn",
  "tiles",
  "tileKB",
  "tileMs",
  "zoomTo",
  "routeCalls",
  "httpErrors",
]);
export const isTime = (metric: string) => !NOT_TIMES.has(metric);

export type Verdict = "slower" | "faster" | "same" | "too few";

export interface Comparison {
  scenario: string;
  metric: string;
  /** rounds with a time from both */
  n: number;
  medianA: number;
  medianB: number;
  /** median of B − A over the rounds, ms */
  delta: number;
  /** delta / medianA */
  rel: number;
  /** rounds in which B took longer */
  slowerRounds: number;
  /** chance of that many slower rounds (or more) if both were equally fast */
  p: number;
  gated: boolean;
  verdict: Verdict;
}

export const median = (values: number[]): number => {
  const sorted = values.toSorted((a, b) => a - b);
  if (!sorted.length) return Number.NaN;
  const mid = sorted.length / 2;
  return sorted.length % 2
    ? (sorted[Math.floor(mid)] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

/** P(X ≥ k) for X ~ Binomial(n, ½). */
export function signTest(k: number, n: number): number {
  let p = 0;
  let c = 1; // n choose i
  for (let i = 0; i <= n; i++) {
    if (i >= k) p += c;
    c = (c * (n - i)) / (i + 1);
  }
  return p / 2 ** n;
}

/** Fewer rounds than this with a time from both: no verdict. */
export const MIN_ROUNDS = 5;
const SIGNIFICANT = 0.05;

export function compare(
  scenario: string,
  metric: string,
  a: number[],
  b: number[],
  limit: Limit | undefined = GATES[`${scenario} ${metric}`],
): Comparison {
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i] as number;
    const y = b[i] as number;
    // -1: no time in that round (bench's timeouts, a click with no place in view)
    if (x >= 0 && y >= 0) pairs.push([x, y]);
  }
  const n = pairs.length;
  const medianA = median(pairs.map(([x]) => x));
  const medianB = median(pairs.map(([, y]) => y));
  const delta = median(pairs.map(([x, y]) => y - x));
  const rel = medianA > 0 ? delta / medianA : 0;
  const slowerRounds = pairs.filter(([x, y]) => y > x).length;
  const fasterRounds = pairs.filter(([x, y]) => y < x).length;
  const p = signTest(slowerRounds, n);
  const beyond = (d: number, r: number) => !!limit && d > limit.abs && r > limit.rel;
  let verdict: Verdict = "same";
  if (n < MIN_ROUNDS) verdict = "too few";
  else if (beyond(delta, rel) && p < SIGNIFICANT) verdict = "slower";
  else if (beyond(-delta, -rel) && signTest(fasterRounds, n) < SIGNIFICANT) verdict = "faster";
  return {
    scenario,
    metric,
    n,
    medianA,
    medianB,
    delta,
    rel,
    slowerRounds,
    p,
    gated: !!limit,
    verdict,
  };
}

export interface BenchResults {
  targets: string[];
  runs: number;
  results: Record<string, Record<string, Array<Record<string, number>>>>;
}

/** Every time metric of every scenario both targets ran, B against A. */
export function compareAll(data: BenchResults, a = 0, b = 1): Comparison[] {
  const ta = data.targets[a] as string;
  const tb = data.targets[b] as string;
  const out: Comparison[] = [];
  for (const [scenario, samplesA] of Object.entries(data.results[ta] ?? {})) {
    const samplesB = data.results[tb]?.[scenario];
    if (!samplesB) continue;
    for (const metric of Object.keys(samplesA[0] ?? {}).filter(isTime))
      out.push(
        compare(
          scenario,
          metric,
          samplesA.map((s) => s[metric] ?? -1),
          samplesB.map((s) => s[metric] ?? -1),
        ),
      );
  }
  return out;
}

/**
 * Several A/A runs: per metric, the largest paired change of any run (in % and in ms) and how
 * many runs called it slower, next to its limit.
 */
export function noiseTable(runs: Comparison[][]): string {
  const byMetric = new Map<string, Comparison[]>();
  for (const r of runs.flat()) {
    const key = `${r.scenario} ${r.metric}`;
    byMetric.set(key, [...(byMetric.get(key) ?? []), r]);
  }
  const lines = [
    `| metric | A/A max (${runs.length} runs) | limit | runs called slower |`,
    "| --- | ---: | ---: | ---: |",
  ];
  for (const [key, list] of byMetric) {
    const rel = Math.max(...list.map((r) => Math.abs(r.rel)));
    const delta = Math.max(...list.map((r) => Math.abs(r.delta)));
    const limit = GATES[key];
    lines.push(
      `| ${key} | ${(rel * 100).toFixed(1)} %, ${Math.round(delta)} ms | ${limit ? `${limit.rel * 100} % and ${limit.abs} ms` : "–"} | ${list.filter((r) => r.verdict === "slower").length} |`,
    );
  }
  return lines.join("\n");
}

const ms = (v: number) => (Number.isNaN(v) ? "–" : `${Math.round(v)}`);
const signed = (v: number) => (v > 0 ? `+${Math.round(v)}` : `${Math.round(v)}`);
const percent = (v: number) => `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)} %`;
const MARK: Record<Verdict, string> = {
  slower: "❌ slower",
  faster: "✅ faster",
  same: "same",
  "too few": "too few rounds",
};

/** A Markdown table: one row per metric, the gated ones first. */
export function table(rows: Comparison[], names = { a: "main", b: "PR" }): string {
  const lines = [
    `| scenario | metric | ${names.a} ms | ${names.b} ms | change (paired median) | rounds slower | verdict |`,
    "| --- | --- | ---: | ---: | ---: | ---: | --- |",
  ];
  const sorted = [...rows.filter((r) => r.gated), ...rows.filter((r) => !r.gated)];
  for (const r of sorted) {
    const limit = GATES[`${r.scenario} ${r.metric}`];
    const verdict = r.gated
      ? MARK[r.verdict]
      : `${r.verdict === "too few" ? MARK[r.verdict] : "(not gated)"}`;
    lines.push(
      `| ${r.scenario} | ${r.metric}${limit ? ` (limit +${limit.rel * 100} %, +${limit.abs} ms)` : ""} | ${ms(r.medianA)} | ${ms(r.medianB)} | ${signed(r.delta)} (${percent(r.rel)}) | ${r.slowerRounds}/${r.n} | ${verdict} |`,
    );
  }
  return lines.join("\n");
}
