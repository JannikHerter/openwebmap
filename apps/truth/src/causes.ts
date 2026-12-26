import { type Check, median } from "./check.ts";

/** A group of checks that are wrong in the same direction by about the same amount. */
export interface Cause {
  /** The facts its checks share, e.g. { road: "primary", limit: 80 }. */
  where: Record<string, string | number>;
  checks: number;
  off: number;
  /** How many of them no larger cause explains already. */
  newlyOff: number;
  /** The error in the median: 0.43 = 43 % too long. */
  bias: number;
  /** Share of the whole error that would go if this group's common error did. */
  explains: number;
  examples: string[];
}

/** Facts about the measurement. They can't be why an answer is wrong. */
const NOT_A_CAUSE = new Set(["by"]);
const MIN_GROUP = 12;
/** What nearly all checks share (all were asked at nine) tells nothing about the wrong ones. */
const MAX_SHARE = 0.75;
const MIN_EXPLAINS = 0.02;

/**
 * Finds causes, not cases. Every fact and every pair of facts is a suspect. The one whose common
 * error explains most is taken, its error is subtracted, and the search starts again on what is left:
 * so a big cause isn't reported ten times under other names.
 */
export function findCauses(checks: Check[], engine: string, most = 8): Cause[] {
  const rows = checks
    .filter((c) => Number.isFinite(c.error[engine]))
    .map((c) => {
      const error = Math.log(1 + (c.error[engine] as number));
      return { c, error, left: error };
    });
  const total = rows.reduce((sum, r) => sum + Math.abs(r.left), 0);
  const groups = new Map<string, { where: Cause["where"]; rows: typeof rows }>();
  for (const row of rows) {
    const facts = Object.entries(row.c.features)
      .filter(([name]) => !NOT_A_CAUSE.has(name))
      .sort(([a], [b]) => (a < b ? -1 : 1));
    for (let i = 0; i < facts.length; i++)
      for (let j = i; j < facts.length; j++) {
        const where = Object.fromEntries([facts[i], facts[j]] as Array<[string, string | number]>);
        const key = JSON.stringify(where);
        const group = groups.get(key);
        if (group) group.rows.push(row);
        else groups.set(key, { where, rows: [row] });
      }
  }
  const candidates = [...groups.values()].filter(
    (g) => g.rows.length >= MIN_GROUP && g.rows.length <= MAX_SHARE * rows.length,
  );
  const causes: Cause[] = [];
  const explained = new Set<Check>();
  const found = new Set<unknown>();
  while (causes.length < most) {
    let best:
      | { group: (typeof candidates)[number]; bias: number; gain: number; score: number }
      | undefined;
    for (const group of candidates) {
      if (found.has(group)) continue;
      const bias = median(group.rows.map((r) => r.left));
      // right before a larger cause was taken out of it, and only wrong since: not a cause
      if (median(group.rows.map((r) => r.error)) / bias < 0.5) continue;
      const gain = group.rows.reduce((s, r) => s + Math.abs(r.left) - Math.abs(r.left - bias), 0);
      // the simpler description wins unless the pair explains clearly more
      const score = gain * (Object.keys(group.where).length > 1 ? 0.9 : 1);
      if (!best || score > best.score) best = { group, bias, gain, score };
    }
    if (!best || best.gain < MIN_EXPLAINS * total) break;
    const { group, bias, gain } = best;
    const off = group.rows.filter((r) => r.c.verdict[engine] === "off");
    causes.push({
      where: group.where,
      checks: group.rows.length,
      off: off.length,
      newlyOff: off.filter((r) => !explained.has(r.c)).length,
      bias: Math.exp(median(group.rows.map((r) => r.error))) - 1,
      explains: gain / total,
      examples: off
        .toSorted((a, b) => Math.abs(a.left - bias) - Math.abs(b.left - bias))
        .slice(0, 3)
        .map((r) => r.c.id),
    });
    found.add(group);
    for (const r of off) explained.add(r.c);
    for (const r of group.rows) r.left -= bias;
  }
  return causes;
}
