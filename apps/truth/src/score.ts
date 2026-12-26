import { type Check, median, miss, quantile } from "./check.ts";

export interface Score {
  checks: number;
  /** Median error: above 0 we say too long. */
  bias: number;
  /** Median size of the error. */
  typical: number;
  /** Nine of ten are better than this. */
  p90: number;
  ok: number;
  off: number;
  unclear: number;
  /** Of those off: no answer at all. */
  none: number;
  /** Of those without an answer: too slow, twice. */
  timedOut: number;
}

export function score(checks: Check[], engine: string): Score {
  const errors = checks.map((c) => c.error[engine]).filter((e) => e !== undefined);
  const sizes = errors.map(Math.abs);
  const count = (v: string) => checks.filter((c) => c.verdict[engine] === v).length;
  return {
    checks: checks.length,
    bias: median(errors),
    typical: median(sizes),
    p90: quantile(sizes, 0.9),
    ok: count("ok"),
    off: count("off"),
    unclear: count("unclear"),
    none: checks.filter((c) => c.answers[engine] === null).length,
    timedOut: checks.filter((c) => c.timedOut?.includes(engine)).length,
  };
}

export function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

export interface Comparison {
  group: string;
  checks: number;
  old: Score;
  new: Score;
  /** Mean change of `miss`, and how far up and down it may really be (95 %). */
  change: Range;
  /** The same for the share of wrong answers. */
  offChange: Range;
  result: "better" | "same" | "worse" | "not decided";
}

export interface Range {
  mean: number;
  from: number;
  to: number;
}

/** "At least as good" allows this much: a miss 2 points larger, 5 wrong answers more in 100. */
const MARGIN = { miss: 0.02, off: 0.05 };
/** With fewer, even no new mistake at all doesn't show that there are less than 5 in 100. */
const MIN_CHECKS = 60;

/** How many standard errors are exceeded by chance with probability p (Abramowitz and Stegun 26.2.23). */
function deviations(p: number): number {
  const t = Math.sqrt(-2 * Math.log(p));
  return (
    t -
    (2.515517 + 0.802853 * t + 0.010328 * t * t) /
      (1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t ** 3)
  );
}

function range(d: number[], z: number): Range {
  const mean = d.reduce((s, x) => s + x, 0) / d.length;
  const variance = d.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, d.length - 1);
  const half = z * Math.sqrt(variance / d.length);
  return { mean, from: mean - half, to: mean + half };
}

/**
 * May the new one replace the old one? Only if every group is shown to be about as good or better: an
 * average hides the country that lost, and "no difference found" may only mean "too few asked".
 * Both answered the same questions, so the noise is that of the differences.
 *
 * `keys` go from fine to coarse. What is too few on its own is judged together with the others of
 * the next key, and if that is too few as well with all of the last one. A merged group can still
 * veto on its own, when it clearly got worse: the others don't make up for it.
 */
export function compare(
  checks: Check[],
  oldEngine: string,
  newEngine: string,
  ...keys: Array<(c: Check) => string>
): Comparison[] {
  const groups: Array<[string, Check[]]> = [];
  const merged: Array<[string, Check[]]> = [];
  let rest = checks;
  keys.forEach((key, i) => {
    const taken = new Set<Check>();
    for (const [g, cs] of groupBy(rest, key)) {
      const enough = cs.length >= MIN_CHECKS;
      if (enough) groups.push([i ? `${g}, others` : g, cs]);
      else if (i === keys.length - 1)
        groups.push([`${g}, all`, checks.filter((c) => key(c) === g)]);
      else merged.push([g, cs]);
      if (enough) for (const c of cs) taken.add(c);
    }
    rest = rest.filter((c) => !taken.has(c));
  });
  // one of many groups looks worse by chance sooner than one alone: "worse" has to be surer
  const sure = deviations(0.025 / Math.max(1, groups.length + merged.length));
  const isOff = (c: Check, engine: string) => Number(c.verdict[engine] === "off");
  // as if one more had changed each way: none of 60 doesn't mean never
  const offsOf = (cs: Check[]) => [
    ...cs.map((c) => isOff(c, newEngine) - isOff(c, oldEngine)),
    1,
    -1,
  ];
  const missesOf = (cs: Check[]) => cs.map((c) => miss(c, newEngine) - miss(c, oldEngine));
  const vetoes = merged.filter(
    ([, cs]) =>
      range(offsOf(cs), sure).from > 0 ||
      // a short stretch can take half as long again and not be "off"
      range([...missesOf(cs), 1, -1], sure).from > MARGIN.miss,
  );
  const vetoed = new Set(vetoes.map(([, cs]) => cs));
  return [...groups, ...vetoes]
    .map(([group, cs]): Comparison => {
      const d = missesOf(cs);
      const offs = offsOf(cs);
      const [change, offChange] = [range(d, 1.96), range(offs, 1.96)];
      const worse = range(d, sure).from > 0 || range(offs, sure).from > 0;
      const good = change.to < MARGIN.miss && offChange.to < MARGIN.off;
      return {
        group,
        checks: cs.length,
        old: score(cs, oldEngine),
        new: score(cs, newEngine),
        change,
        offChange,
        result: vetoed.has(cs)
          ? "worse"
          : cs.length < MIN_CHECKS
            ? "not decided"
            : good
              ? change.to < 0
                ? "better"
                : "same"
              : worse
                ? "worse"
                : "not decided",
      };
    })
    .sort((a, b) => b.checks - a.checks);
}

/** The answer for all groups together. */
export function mayReplace(comparison: Comparison[]): "yes" | "no" | "not decided" {
  if (comparison.some((c) => c.result === "worse")) return "no";
  if (!comparison.length || comparison.some((c) => c.result === "not decided"))
    return "not decided";
  return "yes";
}

/** The checks that lost most: what an average doesn't show. */
export function worstLosses(checks: Check[], oldEngine: string, newEngine: string, n = 10) {
  const loss = (c: Check) => miss(c, newEngine) - miss(c, oldEngine);
  return checks
    .filter((c) => loss(c) > MARGIN.miss)
    .sort((a, b) => loss(b) - loss(a))
    .slice(0, n);
}
