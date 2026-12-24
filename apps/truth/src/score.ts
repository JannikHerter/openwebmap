import { type Check, median, quantile } from "./check.ts";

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
  /** Mean change of the error's size, and the range it lies in with 95 % probability. */
  change: number;
  from: number;
  to: number;
  result: "better" | "same" | "worse" | "too few";
}

const MIN_CHECKS = 20;

/**
 * May the new one replace the old one? Only if no group got worse beyond the noise: an average hides
 * the country that lost. Both answered the same questions, so the noise is that of the
 * differences.
 */
export function compare(
  checks: Check[],
  oldEngine: string,
  newEngine: string,
  key: (c: Check) => string,
): Comparison[] {
  return [...groupBy(checks, key)]
    .map(([group, cs]): Comparison => {
      const d = cs.map(
        (c) =>
          Math.abs(c.error[newEngine] ?? Number.NaN) - Math.abs(c.error[oldEngine] ?? Number.NaN),
      );
      const mean = d.reduce((s, x) => s + x, 0) / d.length;
      const variance = d.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, d.length - 1);
      const half = 1.96 * Math.sqrt(variance / d.length);
      const [from, to] = [mean - half, mean + half];
      return {
        group,
        checks: cs.length,
        old: score(cs, oldEngine),
        new: score(cs, newEngine),
        change: mean,
        from,
        to,
        result:
          cs.length < MIN_CHECKS ? "too few" : from > 0 ? "worse" : to < 0 ? "better" : "same",
      };
    })
    .sort((a, b) => b.checks - a.checks);
}

/** The checks that lost most: what an average doesn't show. */
export function worstLosses(checks: Check[], oldEngine: string, newEngine: string, n = 10) {
  const loss = (c: Check) => Math.abs(c.error[newEngine] ?? 0) - Math.abs(c.error[oldEngine] ?? 0);
  return checks
    .filter((c) => c.verdict[newEngine] === "off" && c.verdict[oldEngine] !== "off")
    .sort((a, b) => loss(b) - loss(a))
    .slice(0, n);
}
