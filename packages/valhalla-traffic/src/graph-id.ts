/**
 * Valhalla GraphId helpers.
 *
 * A GraphId packs three fields into a 46-bit integer (see valhalla/baldr/graphid.h):
 *   bits  0..2   hierarchy level (3 bits)
 *   bits  3..24  tile id         (22 bits)
 *   bits 25..45  id within tile  (21 bits) — for edges this is the directed-edge index
 *
 * 46 bits fit safely in a JS number (2^53), so we use plain numbers instead of BigInt.
 */

export interface GraphId {
  level: number;
  tileId: number;
  id: number;
}

const LEVEL_BITS = 3;
const TILE_BITS = 22;
const ID_BITS = 21;
const LEVEL_MASK = 2 ** LEVEL_BITS - 1;
const TILE_MASK = 2 ** TILE_BITS - 1;
const ID_MASK = 2 ** ID_BITS - 1;
const TILE_SHIFT = 2 ** LEVEL_BITS;
const ID_SHIFT = 2 ** (LEVEL_BITS + TILE_BITS);

export function decodeGraphId(value: number): GraphId {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Invalid GraphId value: ${value}`);
  }
  return {
    level: value % TILE_SHIFT,
    tileId: Math.floor(value / TILE_SHIFT) % (TILE_MASK + 1),
    id: Math.floor(value / ID_SHIFT) % (ID_MASK + 1),
  };
}

export function encodeGraphId({ level, tileId, id }: GraphId): number {
  if (level > LEVEL_MASK || tileId > TILE_MASK || id > ID_MASK) {
    throw new RangeError(`GraphId field out of range: ${level}/${tileId}/${id}`);
  }
  return level + tileId * TILE_SHIFT + id * ID_SHIFT;
}

/** Key identifying the tile an id belongs to (level + tile id, id = 0). */
export function tileKeyOf(value: number): number {
  return value % ID_SHIFT;
}

export function formatGraphId(value: number): string {
  const { level, tileId, id } = decodeGraphId(value);
  return `${level}/${tileId}/${id}`;
}

/**
 * Parses a Valhalla tile path like `2/000/753/001.gph` (as used in tile directories and
 * tar extracts) into its tile key.
 */
export function tileKeyFromPath(path: string): number | undefined {
  const match = /(?:^|\/)(\d)\/((?:\d{3}\/)*\d{3})\.gph$/.exec(path);
  if (!match?.[1] || !match[2]) return undefined;
  const level = Number(match[1]);
  const tileId = Number(match[2].replaceAll("/", ""));
  return encodeGraphId({ level, tileId, id: 0 });
}
