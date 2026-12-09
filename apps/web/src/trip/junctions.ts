import { distanceM, type LngLat } from "../lib/geo.ts";

/**
 * Planning a bike or walking trip by the numbers of a node network (fietsknooppunten,
 * wandelknooppunten, Knotenpunkte): "12 45 7" → the junctions with those numbers, each the one
 * nearest to the junction before. Numbers repeat across a country, so the first one is the
 * one nearest to where the trip starts.
 */

export type JunctionNetwork = "cycling" | "hiking";
export type Junction = [lon: number, lat: number, ref: string];

const loading = new Map<JunctionNetwork, Promise<Junction[]>>();

/**
 * The region's junctions of one network (built by scripts/data/build-overlays.sh from OSM
 * `rcn_ref` / `rwn_ref`; 300–500 kB compressed), loaded the first time they're needed.
 */
export function loadJunctions(network: JunctionNetwork): Promise<Junction[]> {
  let v = loading.get(network);
  if (!v) {
    v = fetch(`/tiles/junctions-${network}.json`).then(async (res) => {
      if (!res.ok) throw new Error(`junctions: HTTP ${res.status}`);
      return (await res.json()) as Junction[];
    });
    v.catch(() => loading.delete(network)); // try again next time
    loading.set(network, v);
  }
  return v;
}

/** At most this many junctions in one trip (a long day's ride). */
export const MAX_JUNCTIONS = 40;
/** The first junction: within this of the start. */
const FIRST_MAX_M = 30_000;
/** Junctions of a network are a few km apart; one further away is another place's. */
const HOP_MAX_M = 15_000;

/**
 * "12 - 45, 7 > 033" → ["12", "45", "7", "33"] (signposts and maps write "05" or "5"). Arabic
 * and Persian digits (an Arabic keyboard: "٤٥") count as the digits they are.
 */
export function parseJunctionNumbers(text: string): string[] {
  return text
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 0xf))
    .split(/[\s,;>→–-]+/)
    .map((n) => n.trim())
    .filter((n) => /^[0-9A-Za-z]{1,4}$/.test(n))
    .map(normalizeRef)
    .slice(0, MAX_JUNCTIONS + 1);
}

const normalizeRef = (ref: string) => ref.replace(/^0+(?=.)/, "").toUpperCase();

export type ResolveResult =
  | { ok: true; points: LngLat[] }
  | { ok: false; missing: string; after?: string };

/** Each number's junction, nearest to the one before (the first nearest to `near`). */
export function resolveJunctions(
  junctions: Junction[],
  numbers: string[],
  near: LngLat,
): ResolveResult {
  const byRef = new Map<string, LngLat[]>();
  for (const [lon, lat, ref] of junctions) {
    const key = normalizeRef(ref);
    const list = byRef.get(key) ?? [];
    list.push([lon, lat]);
    byRef.set(key, list);
  }
  const points: LngLat[] = [];
  let from = near;
  for (const [i, n] of numbers.entries()) {
    const max = i === 0 ? FIRST_MAX_M : HOP_MAX_M;
    let best: { p: LngLat; d: number } | undefined;
    for (const p of byRef.get(n) ?? []) {
      const d = distanceM(from, p);
      // not the junction we are at (a number repeated by mistake)
      if (i > 0 && d < 1) continue;
      if (d <= max && (!best || d < best.d)) best = { p, d };
    }
    if (!best) {
      const after = i > 0 ? numbers[i - 1] : undefined;
      return after ? { ok: false, missing: n, after } : { ok: false, missing: n };
    }
    points.push(best.p);
    from = best.p;
  }
  return { ok: true, points };
}
