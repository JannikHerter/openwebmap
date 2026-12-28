/*
 * Sun and shade on a street, without a server: for every ~10 m the tiles say which of about a
 * thousand kinds of houses and hills stand around it (`c`), and which kind of the same with trees
 * (`t`). `/tiles/sky.json` says how high each kind reaches in 16 directions, and where the sun
 * stands is arithmetic (docs/data-sources/street-sky.md).
 */

import type { LngLat } from "../lib/geo.ts";

export const SKY_PATH = "/tiles/sky.json";
/** The tiles' only zoom: further out, a street is too thin to tell its two sides apart. */
export const SKY_ZOOM = 14;

export const DIRECTIONS = 16;

/** Height above the horizon in degrees: `DIRECTIONS` numbers, clockwise from north, per kind. */
export type Kinds = Float32Array;

export interface SkyTable {
  /** Houses, walls, hills. */
  solid: Kinds;
  /** The same with trees: at least as high. */
  trees: Kinds;
  /**
   * The archive these kinds were made with. Every build has its own: its tiles only name kinds by
   * number, so another build's would draw sun and shade at random.
   */
  tiles: string;
  /** West, south, east, north of the area with data. */
  bounds: readonly [number, number, number, number];
  /** Whose height models they are, with their licences: `creditAt` says which one a place's is. */
  credit: string;
  /** The same one by one, each with the zoom 9 tiles ("x/y") it has streets in. */
  credits: readonly { text: string; tiles: ReadonlySet<string> }[];
}

const CREDIT_ZOOM = 9;

/** One table of the file: two directions share a byte, the first one in its upper half. */
function parseKinds(packed: unknown, levels: number[]): Kinds | undefined {
  if (typeof packed !== "string") return undefined;
  let bytes: string;
  try {
    bytes = atob(packed);
  } catch {
    return undefined;
  }
  if (!bytes.length || (bytes.length * 2) % DIRECTIONS) return undefined;
  return Float32Array.from({ length: bytes.length * 2 }, (_, i) => {
    const byte = bytes.charCodeAt(i >> 1);
    return levels[i % 2 ? byte & 15 : byte >> 4] as number;
  });
}

/** Without `credits`, or with one that makes no sense, the file's whole `credit` is shown. */
function parseCredits(json: unknown): SkyTable["credits"] {
  if (!Array.isArray(json)) return [];
  const credits = json.map((entry: { text?: unknown; tiles?: unknown } | null) =>
    typeof entry?.text === "string" && Array.isArray(entry.tiles)
      ? { text: entry.text, tiles: new Set(entry.tiles.map(String)) }
      : undefined,
  );
  return credits.every((c) => c !== undefined) ? credits : [];
}

/** The file's content, if it makes sense: a file of a later format is no data, not wrong data. */
export function parseSky(json: unknown): SkyTable | undefined {
  if (typeof json !== "object" || json === null) return undefined;
  const { version, levels, tiles, bounds, credit, ...tables } = json as Record<string, unknown>;
  if (version !== 1 || typeof credit !== "string") return undefined;
  if (typeof tiles !== "string" || !/^sky-[0-9a-z]+\.pmtiles$/.test(tiles)) return undefined;
  if (!Array.isArray(levels) || levels.length !== 16) return undefined;
  if (!levels.every((l) => typeof l === "number" && l >= 0 && l <= 90)) return undefined;
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite))
    return undefined;
  const solid = parseKinds(tables.solid, levels);
  const trees = parseKinds(tables.trees, levels);
  if (!solid || !trees) return undefined;
  const [w, s, e, n] = bounds as [number, number, number, number];
  const credits = parseCredits(tables.credits);
  return { solid, trees, tiles: `/tiles/${tiles}`, bounds: [w, s, e, n], credit, credits };
}

/** The tile of a zoom a place is in. */
export function tileAt([lon, lat]: LngLat, zoom: number): [x: number, y: number] {
  const n = 2 ** zoom;
  const phi = lat * (Math.PI / 180);
  return [
    Math.floor(((lon + 180) / 360) * n),
    Math.floor(((1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2) * n),
  ];
}

/**
 * Whose heights the streets at these places were worked out from: every German state has its own,
 * and all sixteen would fill a phone's screen. Near a border it is both.
 */
export function creditAt({ credit, credits }: SkyTable, places: readonly LngLat[]): string {
  const tiles = new Set(places.map((place) => tileAt(place, CREDIT_ZOOM).join("/")));
  const here = credits.filter((c) => [...tiles].some((tile) => c.tiles.has(tile)));
  return here.length ? here.map(({ text }) => text).join("; ") : credit;
}

/** Whether there is data for a place, as far as the area's box can say. */
export function covers({ bounds: [west, south, east, north] }: SkyTable, [lon, lat]: LngLat) {
  return lon >= west && lat >= south && lon <= east && lat <= north;
}

/**
 * Whether the trees are in leaf: then it is about as dark behind them as in the shade of houses, in
 * winter mostly not (docs/data-sources/street-sky.md). The months of the two summer photos that was
 * measured in (25 June, 1 September) and those between, for the north.
 */
export function inLeaf(time: number): boolean {
  const month = new Date(time).getUTCMonth();
  return month >= 5 && month <= 8;
}
