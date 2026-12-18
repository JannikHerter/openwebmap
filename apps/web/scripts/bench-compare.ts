/**
 * The verdict of an A/B bench (bench-verdict.ts): a Markdown table of every time metric, the
 * first URL against the second, and exit code 1 when a gated metric is clearly slower.
 *
 *   node scripts/bench-compare.ts <bench --out file.json> [--names=main,PR]
 *       [--stats=<bench-server stats.json>] [--summary=<file>]
 *     --summary   appends the Markdown there too (CI: $GITHUB_STEP_SUMMARY)
 *     --stats     notes requests the measured pass had to send to the upstream
 *
 *   node scripts/bench-compare.ts <file.json> <file.json> …
 *     several A/A runs (main against main): per metric the largest paired change of any of
 *     them, next to its limit; what the limits in bench-verdict.ts are chosen from
 */
import { appendFileSync, readFileSync } from "node:fs";
import { type BenchResults, compareAll, noiseTable, table } from "./bench-verdict.ts";

const args = new Map(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const [k, v] = a.slice(2).split("=");
      return [k as string, v ?? "1"];
    }),
);
const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const file = files[0];
if (!file) {
  console.error("usage: bench-compare.ts <results.json> [--names=a,b] [--stats=f] [--summary=f]");
  console.error("       bench-compare.ts <A/A results.json> <A/A results.json> …   the noise");
  process.exit(2);
}
if (files.length > 1) {
  console.log(
    noiseTable(files.map((f) => compareAll(JSON.parse(readFileSync(f, "utf8")) as BenchResults))),
  );
  process.exit(0);
}
const data = JSON.parse(readFileSync(file, "utf8")) as BenchResults & { setup?: string };
const [a = "A", b = "B"] = (args.get("names") ?? "main,PR").split(",");
const rows = compareAll(data);
const slower = rows.filter((r) => r.gated && r.verdict === "slower");

const lines = [
  `### Web speed: ${b} against ${a}`,
  "",
  slower.length
    ? `**${b} is slower** in ${slower.map((r) => `${r.scenario} ${r.metric}`).join(", ")}.`
    : `No gated metric is clearly slower in ${b}.`,
  "",
  `${data.runs} rounds, ${a} and ${b} in turns; ${data.setup ?? ""}. A metric is slower when the median of the paired differences is above both of its limits and ${b} was slower in enough rounds (sign test, p < 0.05). How the limits were chosen: docs/development.md#measuring-speed.`,
  "",
  table(rows, { a, b }),
];
const statsFile = args.get("stats");
if (statsFile) {
  const stats = JSON.parse(readFileSync(statsFile, "utf8")) as {
    upstream: string;
    builds: Array<{ requests: number; fromUpstream: number; upstreamErrors: number }>;
  };
  const cells = stats.builds.map(
    (s, i) =>
      `${i ? b : a}: ${s.requests} requests, ${s.fromUpstream} not in the warm-up's cache, ${s.upstreamErrors} failed upstream`,
  );
  lines.push(
    "",
    `Backend: ${stats.upstream}, replayed from the warm-up pass (${cells.join("; ")}). Requests not in the cache went to ${stats.upstream} and include its latency.`,
  );
}
const markdown = `${lines.join("\n")}\n`;
console.log(markdown);
const summary = args.get("summary");
if (summary) appendFileSync(summary, markdown);
process.exit(slower.length ? 1 : 0);
