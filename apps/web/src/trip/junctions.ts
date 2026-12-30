import { distanceM, type LngLat } from "../lib/geo.ts";
import { inCountries } from "../lib/region.ts";

/**
 * Planning a bike or walking trip by the numbers of a node network (fietsknooppunten,
 * wandelknooppunten, Knotenpunkte): "12 45 7" → the junctions with those numbers, each the one
 * nearest to the junction before. Numbers repeat across a country, so the first one is the
 * one nearest to where the trip starts.
 */

export type JunctionNetwork = "cycling" | "hiking";
export type Junction = [lon: number, lat: number, ref: string];

/** At most this many junctions in one trip (a long day's ride). */
export const MAX_JUNCTIONS = 40;
/** The first junction: within this of the start. */
const FIRST_MAX_M = 30_000;
/** Junctions of a network are a few km apart; one further away is another place's. */
const HOP_MAX_M = 15_000;

const validRef = /^[0-9A-Za-z]{1,4}$/;

/**
 * "12 - 45, 7 > 033" → ["12", "45", "7", "33"] (signposts and maps write "05" or "5"). Arabic
 * and Persian digits (an Arabic keyboard: "٤٥") count as the digits they are.
 * Allow a final full stop in a message. Return null on an unreadable ref: skipping it
 * would silently change the route or even its destination.
 */
export function parseJunctionNumbers(text: string): string[] | null {
  const refs = text
    .trimEnd()
    .replace(/\.$/, "")
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 0xf))
    .split(/[\s,;،؛/>→–—-]+/)
    .filter(Boolean)
    .slice(0, MAX_JUNCTIONS + 1);
  return refs.every((ref) => validRef.test(ref)) ? refs.map(normalizeRef) : null;
}

const normalizeRef = (ref: string) => ref.replace(/^0+(?=.)/, "").toUpperCase();

export type ResolveResult =
  | { ok: true; points: LngLat[] }
  | { ok: false; missing: string; after?: string };

export function indexJunctions(junctions: Junction[]) {
  const byRef = new Map<string, LngLat[]>();
  for (const [lon, lat, ref] of junctions) {
    const key = normalizeRef(ref);
    const list = byRef.get(key) ?? [];
    list.push([lon, lat]);
    byRef.set(key, list);
  }
  return byRef;
}

interface Coverage {
  center: LngLat;
  radiusM: number;
}

/** Each number's nearest junction. undefined means this file cannot decide, even a miss. */
export function resolveJunctions(
  byRef: Map<string, LngLat[]>,
  numbers: string[],
  near: LngLat,
  coverage?: Coverage,
): ResolveResult | undefined {
  const points: LngLat[] = [];
  let from = near;
  for (const [i, n] of numbers.entries()) {
    const max = i === 0 ? FIRST_MAX_M : HOP_MAX_M;
    // Triangle inequality: every candidate is within this distance of the file's center.
    // Leave a metre for rounding, without changing either inclusive search radius.
    if (coverage && distanceM(coverage.center, from) + max + 1 > coverage.radiusM) return undefined;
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

interface NetworkFile {
  byRef: Map<string, LngLat[]>;
  coverage?: Coverage;
}

interface Tile {
  id: string;
  center: LngLat;
}

// Keep the last cell of each network, or its full file once needed. Edits share the
// download and the index, but choose the nearest junctions anew from the current start.
interface Download {
  id?: string;
  file: Promise<NetworkFile>;
  ready?: NetworkFile;
}

const loading = new Map<JunctionNetwork, Download>();

function isJunction(p: Junction) {
  return (
    Array.isArray(p) &&
    Number.isFinite(p[0]) &&
    Math.abs(p[0]) <= 180 &&
    Number.isFinite(p[1]) &&
    Math.abs(p[1]) <= 90 &&
    typeof p[2] === "string" &&
    validRef.test(p[2])
  );
}

async function readFile(network: JunctionNetwork, tile?: Tile): Promise<NetworkFile> {
  const path = tile ? `/tiles/junctions/${tile.id}.json` : `/tiles/junctions-${network}.json`;
  const res = await fetch(path, { referrerPolicy: "no-referrer" });
  if (!res.ok) throw new Error(`junctions: HTTP ${res.status}`);
  const data = await res.json();
  if (!tile) return { byRef: indexJunctions(data) };
  // An old gateway can answer even a missing file with 200. Never use a partial index.
  if (
    res.status !== 200 ||
    data?.tile !== tile.id ||
    !Number.isFinite(data.radiusM) ||
    !Array.isArray(data.junctions) ||
    !data.junctions.every(isJunction)
  )
    throw new Error("invalid junction tile");
  return {
    byRef: indexJunctions(data.junctions),
    coverage: { center: tile.center, radiusM: data.radiusM },
  };
}

function load(network: JunctionNetwork, tile?: Tile) {
  const cached = loading.get(network);
  if (cached && cached.id === tile?.id) return cached.file;
  const entry: Download = { id: tile?.id, file: readFile(network, tile) };
  loading.set(network, entry);
  entry.file.then(
    (file) => {
      entry.ready = file;
    },
    () => {
      if (loading.get(network) === entry) loading.delete(network);
    },
  );
  return entry.file;
}

/** Only the half-degree cell of the start goes in the URL (scripts/data/junction-tiles.ts). */
export async function planJunctions(
  network: JunctionNetwork,
  numbers: string[],
  near: LngLat,
  stale: () => boolean,
): Promise<ResolveResult | undefined> {
  const cached = loading.get(network);
  if ((!cached || cached.id) && inCountries(near)) {
    const x = Math.floor(near[0] * 2);
    const y = Math.floor(near[1] * 2);
    const id = `${network}-${x}-${y}`;
    // The first junction can become the new start, just across a cell boundary.
    if (cached?.ready && cached.id !== id) {
      const result = resolveJunctions(cached.ready.byRef, numbers, near, cached.ready.coverage);
      if (result) return result;
    }
    const local = await load(network, {
      id,
      center: [(x + 0.5) / 2, (y + 0.5) / 2],
    }).catch(() => undefined);
    if (stale()) return undefined;
    if (local) {
      const result = resolveJunctions(local.byRef, numbers, near, local.coverage);
      if (result) return result;
    }
  }
  // Missing file (old server) or too far from the start. Recompute the whole trip
  // from one snapshot, since the two files can be from different builds.
  const full = await load(network);
  return resolveJunctions(full.byRef, numbers, near);
}
