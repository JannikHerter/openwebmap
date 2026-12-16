/** Compare two logs from connected-test.sh <serial> bench on the same device and data. */
import { readFileSync } from "node:fs";

const groups = {
  loading: ["map", "traffic", "place", "index"],
  pan: ["frame", "settle"],
  zoom: ["frame", "settle"],
  search: ["typed", "repeat", "offline"],
  routing: ["first", "alternatives"],
  navigation: ["frame", "fixes", "traffic"],
};
const diagnostics = ["pan-p95", "zoom-p95", "navigation-p95"];
const [base, candidate] = process.argv.slice(2);
if (!base || !candidate) throw new Error("Usage: node compare-performance.ts before.log after.log");

function timings(file: string) {
  const rounds = new Map<number, Map<string, number>>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const row = line.match(/OWM_PERF (\d+) ([\w.-]+) (\S+)/);
    if (!row?.[2] || row[1] === "0") continue; // exclude warm-up
    const id = Number(row[1]);
    const metric = row[2];
    const ms = Number(row[3]);
    const values = rounds.get(id) ?? new Map<string, number>();
    if (!Number.isFinite(ms) || ms <= 0 || values.has(metric))
      throw new Error(`${file}: invalid or duplicate ${metric} in round ${id}`);
    values.set(metric, ms);
    rounds.set(id, values);
  }
  if (rounds.size === 0 || !rounds.has(1) || Math.max(...rounds.keys()) !== rounds.size)
    throw new Error(`${file}: missing rounds`);
  console.log(`${file} (${rounds.size} measured rounds)`);
  return (key: string) => {
    const sorted = Array.from(rounds.values(), (round) => {
      const ms = round.get(key);
      if (ms === undefined) throw new Error(`${file}: missing ${key}`);
      return ms;
    }).sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const a = sorted[middle];
    const b = sorted[sorted.length - 1 - middle];
    if (a === undefined || b === undefined) throw new Error(`${file}: missing ${key}`);
    return (a + b) / 2;
  };
}

function geometricMean(values: number[]) {
  return Math.exp(values.reduce((sum, n) => sum + Math.log(n), 0) / values.length);
}

const before = timings(base);
const after = timings(candidate);
const change = (ratio: number) => `${((ratio - 1) * 100).toFixed(1)}%`;
function compare(key: string) {
  const a = before(key);
  const b = after(key);
  console.log(
    key.padEnd(27),
    a.toFixed(2).padStart(9),
    b.toFixed(2).padStart(9),
    change(b / a).padStart(9),
  );
  return b / a;
}

console.log("Median milliseconds             Before     After    Change");
const ratios = Object.entries(groups).map(([group, metrics]) => {
  const ratio = geometricMean(metrics.map((metric) => compare(`${group}.${metric}`)));
  console.log(group.padEnd(47), change(ratio).padStart(9));
  return ratio;
});
console.log("Overall time".padEnd(47), change(geometricMean(ratios)).padStart(9));
console.log("Frame tails (not in score)");
for (const name of diagnostics) compare(`diagnostic.${name}`);
