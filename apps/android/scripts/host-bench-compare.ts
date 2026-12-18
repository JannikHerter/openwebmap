/**
 * The verdict of an A/B run of the host benchmarks (scripts/ci/android-bench-ab.sh,
 * host-bench-verdict.ts): a Markdown table of every operation, A against B, and exit code 1
 * when a gated operation is clearly slower in B.
 *
 *   node apps/android/scripts/host-bench-compare.ts <out folder> [--names=main,PR] [--summary=<file>]
 *     --summary   appends the Markdown there too (CI: $GITHUB_STEP_SUMMARY)
 *
 *   node apps/android/scripts/host-bench-compare.ts <out folder> <out folder> …
 *     several A/A runs (main against main, e.g. the `android-perf-*` artifacts): per operation
 *     the largest paired change of any of them, next to its limit; what the limits in
 *     host-bench-verdict.ts are chosen from
 */
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compareRounds, noiseTable, type Round, table } from "./host-bench-verdict.ts";

const args = new Map(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const [k, v] = a.slice(2).split("=");
      return [k as string, v ?? "1"];
    }),
);
const dirs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!dirs.length) {
  console.error("usage: host-bench-compare.ts <out folder> [--names=a,b] [--summary=f]");
  console.error("       host-bench-compare.ts <A/A out folder> <A/A out folder> …   the noise");
  process.exit(2);
}

/** The rounds of build a or b: rounds/<NN>-<a|b>.json, in round order. */
function rounds(dir: string, build: "a" | "b"): Round[] {
  const folder = join(dir, "rounds");
  return readdirSync(folder)
    .filter((f) => f.endsWith(`-${build}.json`))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(folder, f), "utf8")) as Round);
}
const run = (dir: string) => compareRounds(rounds(dir, "a"), rounds(dir, "b"));

if (dirs.length > 1) {
  console.log(noiseTable(dirs.map((d) => run(d).rows)));
  process.exit(0);
}
const dir = dirs[0] as string;
const [a = "A", b = "B"] = (args.get("names") ?? "main,PR").split(",");
const { rows, onlyA, onlyB } = run(dir);
const n = rounds(dir, "a").length;
const slower = rows.filter((r) => r.gated && r.verdict === "slower");
const notes = existsSync(join(dir, "notes.md"))
  ? readFileSync(join(dir, "notes.md"), "utf8").trim()
  : "";

const lines = [
  `### Android speed (host benchmarks): ${b} against ${a}`,
  "",
  slower.length
    ? `**${b} is slower** in ${slower.map((r) => r.scenario).join(", ")}.`
    : `No gated operation is clearly slower in ${b}.`,
  "",
  `${n} rounds, ${a} and ${b} in turns, a JVM of their own each. A time is the median of 15 batches after 2 s of warm-up: core/ on the runner's JVM, not on a phone. An operation is slower when the median of the paired differences is above both of its limits and ${b} was slower in enough rounds (sign test, p < 0.05). How the limits were chosen: docs/android-performance.md#on-ci-the-android-perf-job.`,
];
if (notes) lines.push("", notes);
if (onlyB.length) lines.push("", `Only in ${b}, not compared: ${onlyB.join(", ")}.`);
if (onlyA.length) lines.push("", `Only in ${a}, not compared: ${onlyA.join(", ")}.`);
lines.push("", table(rows, { a, b }));
const markdown = `${lines.join("\n")}\n`;
console.log(markdown);
const summary = args.get("summary");
if (summary) appendFileSync(summary, markdown);
process.exit(slower.length ? 1 : 0);
