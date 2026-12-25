import type { TransitItinerary } from "./motis.ts";

/**
 * "Every 10 min": how often a connection runs, from the connections of one plan. The same
 * connection is the same lines between the same stops; at least three departures whose gaps
 * agree (each within a quarter of the middle one, ±1 min) give its interval. Fewer, or
 * irregular ones (a train at :05, :12 and :50), give nothing. Timetabled times, so a delay
 * doesn't change the interval. Kotlin port: core/api/TransitFrequency.kt.
 */
export function frequencies(itineraries: readonly TransitItinerary[]): Map<string, number> {
  const groups = new Map<string, { id: string; departure: number }[]>();
  for (const it of itineraries) {
    if (it.sections || it.legs.some((l) => l.kind === "rental")) continue;
    const rides = it.legs.filter((l) => l.kind === "transit");
    const first = rides[0];
    if (!first) continue;
    const key = rides.map((l) => `${l.line ?? ""}|${l.from.name}|${l.to.name}`).join(">");
    const departure = first.start - (first.departureDelayMin ?? 0) * 60_000;
    const group = groups.get(key) ?? [];
    group.push({ id: it.id, departure });
    groups.set(key, group);
  }
  const out = new Map<string, number>();
  for (const group of groups.values()) {
    const times = [...new Set(group.map((g) => g.departure))].sort((a, b) => a - b);
    if (times.length < 3) continue;
    const gaps = times.slice(1).map((t, i) => (t - (times[i] as number)) / 60_000);
    const middle = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)] as number;
    const regular = gaps.every((g) => Math.abs(g - middle) <= middle / 4 + 1);
    if (!regular || middle < 2 || middle > 60) continue;
    for (const g of group) out.set(g.id, Math.round(middle));
  }
  return out;
}
