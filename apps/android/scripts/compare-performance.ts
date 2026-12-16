/** Compare pairs of logs from connected-test.sh <serial> bench on the same device and data. */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const groups = {
  loading: ["map", "traffic", "place", "index"],
  pan: ["frame", "settle"],
  zoom: ["frame", "settle"],
  search: ["typed", "repeat", "offline"],
  routing: ["first", "alternatives"],
  navigation: ["frame", "fixes", "traffic"],
};
const diagnostics = ["pan-p95", "zoom-p95", "navigation-p95"];
const { values, positionals: files } = parseArgs({
  allowPositionals: true,
  options: { rounds: { type: "string" } },
});
if (files.length === 0 || files.length % 2 !== 0)
  throw new Error(
    "Usage: node compare-performance.ts [--rounds=9] before.log after.log [before2.log after2.log …]",
  );
let expected = values.rounds === undefined ? undefined : Number(values.rounds);
if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 1))
  throw new Error("--rounds must be a positive integer");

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
  expected ??= rounds.size;
  if (rounds.size !== expected)
    throw new Error(`${file}: expected ${expected} measured rounds, got ${rounds.size}`);
  console.log(`${file} (${rounds.size} measured rounds)`);
  return [...rounds.values()];
}

function medians(logs: Map<string, number>[][]) {
  const rounds = logs.flat();
  return (...keys: string[]) => {
    const sorted = rounds
      .map((round) =>
        keys.reduce((sum, key) => {
          const ms = round.get(key);
          if (ms === undefined) throw new Error(`Missing ${key} in a measured round`);
          return sum + ms;
        }, 0),
      )
      .sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const a = sorted[middle];
    const b = sorted[sorted.length - 1 - middle];
    if (a === undefined || b === undefined) throw new Error(`Missing ${keys.join(" + ")}`);
    return (a + b) / 2;
  };
}

function geometricMean(values: number[]) {
  return Math.exp(values.reduce((sum, n) => sum + Math.log(n), 0) / values.length);
}

const logs = files.map(timings);
const before = medians(logs.filter((_, i) => i % 2 === 0));
const after = medians(logs.filter((_, i) => i % 2 === 1));
const change = (ratio: number) => `${((ratio - 1) * 100).toFixed(1)}%`;
function compare(key: string, a = before(key), b = after(key)) {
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
const overall = geometricMean(ratios);
console.log("Overall time".padEnd(47), change(overall).padStart(9));
// A repeat can hit the in-memory cache. Also show the result if that action took
// exactly as long as before, without redistributing any of its weight.
const repeat = after("search.repeat") / before("search.repeat");
const weight = 1 / (ratios.length * groups.search.length);
console.log(
  "Overall if repeat search tied".padEnd(47),
  change(overall / repeat ** weight).padStart(9),
);
// An illustration in milliseconds. Use each action once and leave out the
// scripted animation time, frame gaps, repeat query and isolated CPU replays.
const waits = [
  "loading.map",
  "pan.settle",
  "zoom.settle",
  "search.typed",
  "loading.place",
  "routing.first",
];
const total = (median: (key: string) => number) => waits.reduce((sum, key) => sum + median(key), 0);
compare("Sum of map-to-route waits", total(before), total(after));
// Each search batch uses the index opened in that same round.
const offline = ["loading.index", "search.offline"];
compare("Offline open + queries", before(...offline), after(...offline));
console.log("Frame tails (not in score)");
for (const name of diagnostics) compare(`diagnostic.${name}`);
