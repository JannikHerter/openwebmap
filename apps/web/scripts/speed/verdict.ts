/**
 * Is build B slower than build A? Simulated times and counted work repeat within a few percent
 * (docs/development.md#is-my-build-slower), so one round of each is enough to see that nothing
 * changed. A change has to show in two of them.
 */
import type { Sample } from "./simulate.ts";

/** How far a metric may be off before it counts as changed: beyond both. */
interface Limit {
  rel: number;
  abs: number;
}

type Percent = [phone: number, desktop: number];
/**
 * What a visitor waits for, and the work their device does for it: these decide. In percent,
 * about 1.6 times the largest difference between two runs of the same build
 * (docs/development.md#is-my-build-slower). What isn't here is only told, to explain a change.
 */
const DECIDING: Record<string, Record<string, Percent>> = {
  load: {
    "search box": [1, 4.5],
    "app started": [1, 4.5],
    "map drawn": [3.5, 8],
    main: [6, 7],
    workers: [3, 5],
  },
  reload: {
    "search box": [8, 8],
    "app started": [8, 8],
    "map drawn": [4, 6],
    main: [5, 6],
    workers: [3, 3],
  },
  jump: { "map drawn": [8, 12], main: [20, 32], workers: [5, 7] },
  zoom: { "map drawn": [16, 8], main: [27, 27] },
  pan: { "map drawn": [16, 13], main: [40, 50] },
  typing: { suggestion: [1, 1], main: [5, 6] },
  result: { card: [10, 12], "map there": [10, 9], main: [16, 25] },
  click: { card: [40, 20], main: [35, 28] },
};
/** For the scenarios of --scenario, whose noise nobody has measured. */
const OTHER: { time: Percent; work: Record<string, Percent> } = {
  time: [10, 10],
  work: { main: [25, 25], workers: [30, 30] },
};
/** Smaller changes don't matter, whatever their percentage: ms, millions of instructions. */
const SMALLEST = { time: 5, work: 12 };

/** Only told. */
const COUNTS: Record<string, Limit> = {
  longest: { rel: 0.3, abs: 25 },
  requests: { rel: 0.02, abs: 0.5 },
  KB: { rel: 0.01, abs: 2 },
  layouts: { rel: 0.15, abs: 2.5 },
  styles: { rel: 0.15, abs: 2.5 },
  draws: { rel: 0.25, abs: 50 },
  vertices: { rel: 0.25, abs: 50_000 },
  uploadedKB: { rel: 0.03, abs: 20 },
};
const UNITS: Record<string, string> = {
  main: "M instr.",
  workers: "M instr.",
  KB: "kB",
  longest: "ms",
};

export type Verdict = "slower" | "faster" | "same" | "unclear";
export interface Row {
  scenario: string;
  metric: string;
  unit: string;
  a: number;
  b: number;
  delta: number;
  verdict: Verdict;
  decides: boolean;
}
/** `own`: scenarios of the caller, whatever they are called. */
interface Setup {
  mobile: boolean;
  own?: boolean;
}
/** A round of one build: its scenarios. */
export type Round = Record<string, Sample>;

/** Between this and 1 limit, another round has to tell. */
const NEAR = 0.6;

const middle = (values: number[]) => {
  const sorted = values.toSorted((x, y) => x - y);
  const at = (sorted.length - 1) / 2;
  return ((sorted[Math.floor(at)] as number) + (sorted[Math.ceil(at)] as number)) / 2;
};

function judge(pairs: Array<[number, number]>, limit: Limit): Verdict {
  // how far each round is off, in limits: from 1 it counts, below NEAR it is noise
  const changes = pairs.map(([a, b]) => (b - a) / Math.max(limit.rel * a, limit.abs));
  const slower = changes.filter((c) => c >= 1).length;
  const faster = changes.filter((c) => c <= -1).length;
  if (slower >= 2 && !faster) return "slower";
  if (faster >= 2 && !slower) return "faster";
  const calm = changes.filter((c) => Math.abs(c) <= NEAR).length;
  if (calm > slower + faster) return "same";
  // rounds that contradict each other around nothing
  return pairs.length >= 3 && Math.abs(middle(changes)) <= NEAR ? "same" : "unclear";
}

const metrics = (sample: Sample): Record<string, number> => ({
  ...sample.work,
  requests: sample.requests.length,
  KB: sample.requests.reduce((sum, [, bytes]) => sum + bytes, 0) / 1024,
});

export function compare(a: Round[], b: Round[], { mobile, own = false }: Setup): Row[] {
  const rows: Row[] = [];
  const rounds = Math.min(a.length, b.length);
  for (const scenario of Object.keys(a[0] ?? {})) {
    const row = (
      metric: string,
      unit: string,
      limit: Limit,
      decides: boolean,
      value: (sample: Sample) => number | undefined,
    ) => {
      const pairs: Array<[number, number]> = [];
      for (let i = 0; i < rounds; i++) {
        const [x, y] = [a[i]?.[scenario], b[i]?.[scenario]].map((s) => s && value(s));
        if (x !== undefined && y !== undefined) pairs.push([x, y]);
        else if (a[i]?.[scenario] && b[i]?.[scenario] && x !== y)
          throw new Error(
            `"${scenario} ${metric}" was only there in ${y === undefined ? "A" : "B"}`,
          );
      }
      if (!pairs.length) return;
      rows.push({
        scenario,
        metric,
        unit,
        a: middle(pairs.map(([x]) => x)),
        b: middle(pairs.map(([, y]) => y)),
        delta: middle(pairs.map(([x, y]) => y - x)),
        verdict: judge(pairs, limit),
        decides,
      });
    };
    const known = own ? undefined : DECIDING[scenario];
    const limit = (percent: Percent, abs: number) => ({ rel: percent[mobile ? 0 : 1] / 100, abs });
    const times = [a, b].flatMap((all) => Object.keys(all[0]?.[scenario]?.times ?? {}));
    for (const name of new Set(times))
      row(
        name,
        "ms",
        limit(known?.[name] ?? OTHER.time, SMALLEST.time),
        true,
        (s) => s.times[name],
      );
    for (const [name, other] of Object.entries(OTHER.work)) {
      const percent = known ? known[name] : other;
      row(
        name,
        UNITS[name] ?? "",
        limit(percent ?? other, SMALLEST.work),
        !!percent,
        (s) => s.work[name],
      );
    }
    for (const [name, limit] of Object.entries(COUNTS))
      row(name, UNITS[name] ?? "", limit, false, (s) => metrics(s)[name]);
  }
  return rows;
}

/** In these, two runs of the same build ask for exactly the same. */
const STEADY = /^(load|reload|jump|typing|click)$/;
/** The builds load different things here, not by chance. */
const loadsDiffer = (r: Row) =>
  STEADY.test(r.scenario) && /^(requests|KB)$/.test(r.metric) && r.verdict !== "same";
/** Something to explain: more than the noise of what is only told. */
export const notable = (r: Row) => (r.decides && r.verdict !== "same") || loadsDiffer(r);

/**
 * The scenarios another round could change the answer of. Also those in which the builds load
 * different things: what that is worth depends on the place, so one city isn't enough.
 */
export function undecided(rows: Row[], rounds: number): Set<string> {
  return new Set(
    rows
      .filter((r) => (r.decides && r.verdict === "unclear") || (rounds === 1 && loadsDiffer(r)))
      .map((r) => r.scenario),
  );
}
