import { closeSync, fstatSync, openSync } from "node:fs";
import { decodeGraphId, encodeGraphId, tileKeyOf } from "./graph-id.ts";
import { GraphTile, PagedFile, USE_CONSTRUCTION } from "./graph-tile.ts";
import { listTarTiles, type TarTile } from "./tar.ts";

/**
 * Which regular edges each shortcut edge of the routing graph stands for.
 *
 * Valhalla's shortcuts (on hierarchy levels 0 and 1) replace a chain of regular edges with
 * one edge. Bidirectional A* (car routes over `max_timedep_distance`, `prioritize_bidirectional`)
 * and the matrix expand them, and read live traffic from the shortcut's *own* slot in
 * traffic.tar. Writing only the regular edges leaves those searches blind to closures and
 * jams. With this index the traffic service writes the shortcuts too (`shortcutSpeeds`).
 *
 * The recovery is a port of Valhalla 3.9.3's `shortcut_recovery_t::recover_shortcut`
 * (src/baldr/shortcut_recovery.h). Like there, a few shortcuts can't be recovered; they stay
 * without live traffic.
 */

/** Edge-id lookup of a tile by its key (level + tile id); undefined if not in the graph. */
export type TileLookup = (tileKey: number) => GraphTile | undefined;

/**
 * The regular edges a shortcut replaces, in driving order, or undefined if they can't be
 * recovered (or the edge isn't a shortcut).
 */
export function recoverShortcut(tileOf: TileLookup, shortcutId: number): number[] | undefined {
  const { id } = decodeGraphId(shortcutId);
  const tile = tileOf(tileKeyOf(shortcutId));
  if (!tile || id >= tile.edgeCount) return undefined;
  const shortcut = tile.edge(id);
  if (!shortcut.isShortcut) return undefined;

  // begin node: the end node of the opposing edge
  let beginNode = startNode(tileOf, shortcutId);
  if (beginNode === undefined) return undefined;

  // the edge leaving the begin node that this shortcut supersedes (edges are stored in the
  // tile of their begin node, which is the shortcut's tile)
  const edges: number[] = [];
  let current: ReturnType<GraphTile["edge"]> | undefined;
  {
    const { first, count } = tile.nodeEdges(decodeGraphId(beginNode).id);
    for (let i = first; i < first + count; i++) {
      const de = tile.edge(i);
      if (shortcut.shortcut & de.superseded) {
        edges.push(tile.tileKey + edgeIdPart(i));
        current = de;
        break;
      }
    }
  }
  if (!current) return undefined;

  let accumulated = current.length;
  let edgeCount = 1;
  let roundoff = 1;
  while (current.endNode !== shortcut.endNode) {
    const node = current.endNode;
    const nodeTile = tileOf(tileKeyOf(node));
    if (!nodeTile) return undefined;
    const nodeIndex = decodeGraphId(node).id;
    if (nodeIndex >= nodeTile.nodeCount) return undefined;

    let next: typeof current | undefined;
    const { first, count } = nodeTile.nodeEdges(nodeIndex);
    for (let i = first; i < first + count; i++) {
      const e = nodeTile.edge(i);
      if (
        beginNode !== e.endNode &&
        !e.isShortcut &&
        e.forwardAccess === shortcut.forwardAccess &&
        e.reverseAccess === shortcut.reverseAccess &&
        e.sign === shortcut.sign &&
        e.use === shortcut.use &&
        e.classification === shortcut.classification &&
        e.roundabout === shortcut.roundabout &&
        e.link === shortcut.link &&
        e.toll === shortcut.toll &&
        e.destOnly === shortcut.destOnly &&
        e.destOnlyHgv === shortcut.destOnlyHgv &&
        // (unpaved() is derived from surface, compared here)
        e.surface === shortcut.surface &&
        e.use !== USE_CONSTRUCTION
      ) {
        edges.push(nodeTile.tileKey + edgeIdPart(i));
        next = e;
        beginNode = node;
        accumulated += e.length;
        break;
      }
    }
    edgeCount++;
    roundoff = Math.round(edgeCount * 0.5) + 1;
    if (!next || accumulated > shortcut.length + roundoff) return undefined;
    current = next;
  }
  // reached the end node over a shorter path (unsigned arithmetic in Valhalla: a shortcut
  // shorter than the roundoff never passes)
  if (shortcut.length < roundoff || accumulated < shortcut.length - roundoff) return undefined;
  return edges;
}

function edgeIdPart(index: number): number {
  return encodeGraphId({ level: 0, tileId: 0, id: index });
}

function startNode(tileOf: TileLookup, edgeId: number): number | undefined {
  const tile = tileOf(tileKeyOf(edgeId));
  const { id } = decodeGraphId(edgeId);
  if (!tile || id >= tile.edgeCount) return undefined;
  const edge = tile.edge(id);
  const endNode = edge.endNode;
  const endTile = tileOf(tileKeyOf(endNode));
  const endIndex = decodeGraphId(endNode).id;
  if (!endTile || endIndex >= endTile.nodeCount) return undefined;
  const opp = endTile.nodeEdges(endIndex).first + edge.oppIndex;
  if (opp >= endTile.edgeCount) return undefined;
  return endTile.edge(opp).endNode;
}

export interface ShortcutIndexStats {
  tiles: number;
  shortcuts: number;
  /** Shortcuts whose regular edges couldn't be recovered (they get no live traffic). */
  unrecovered: number;
  /** Regular edges covered by the recovered shortcuts. */
  baseEdges: number;
  /** Size of the index in memory (typed arrays, outside the JS heap). */
  bytes: number;
  buildMs: number;
}

/** Live state of one edge, as `shortcutSpeeds` reads and writes it. */
export interface EdgeLive {
  speedKph: number;
  closed?: boolean;
}

/** Marks a regular edge stored in `crossTile` (it lies in another tile than its shortcut). */
const CROSS_TILE = 0x80000000;
const LONG_EDGE = 0xffff;
const EDGE_ID_UNIT = 2 ** 25; // GraphId: the edge index starts at bit 25

/**
 * Shortcut → regular edges, compact: ~8 bytes per regular edge (6.7 M of them under 724 k
 * shortcuts for DE+NL+BE+LU, 56 MB).
 */
export class ShortcutIndex {
  readonly stats: ShortcutIndexStats;
  /** Tile keys of the indexed tiles; a tile's position here is its ordinal. */
  private readonly tileKeys: Float64Array;
  private readonly ordinals: Map<number, number>;
  /** First bit of each tile in the live-edge bitmap (`edgeBits`). */
  private readonly bitOffsets: Uint32Array;
  /** Shortcut k: edge `scEdge[k]` of tile `scTile[k]`. */
  private readonly scTile: Uint16Array;
  private readonly scEdge: Uint32Array;
  /** Shortcut k's regular edges are at positions `start[k] .. start[k + 1] - 1`. */
  private readonly start: Uint32Array;
  /** Edge index in the shortcut's tile, or CROSS_TILE | index into `crossTile`. */
  private readonly bases: Uint32Array;
  private readonly crossTile: Float64Array;
  /** Meters; LONG_EDGE means look in `longEdges` (by position). */
  private readonly lengths: Uint16Array;
  private readonly longEdges: Map<number, number>;
  /** Default speed of each regular edge in km/h (from the tile). */
  private readonly speeds: Uint8Array;
  /** Scratch bitmap: which edges of the indexed tiles have live data (one bit each). */
  private readonly edgeBits: Uint8Array;

  private constructor(parts: {
    tileKeys: number[];
    edgeCounts: number[];
    scTile: Uint16Array;
    scEdge: Uint32Array;
    start: Uint32Array;
    bases: Uint32Array;
    crossTile: number[];
    lengths: Uint16Array;
    longEdges: Map<number, number>;
    speeds: Uint8Array;
    stats: Omit<ShortcutIndexStats, "baseEdges" | "bytes">;
  }) {
    this.tileKeys = Float64Array.from(parts.tileKeys);
    this.ordinals = new Map(parts.tileKeys.map((key, i) => [key, i]));
    this.bitOffsets = new Uint32Array(parts.tileKeys.length + 1);
    parts.edgeCounts.forEach((n, i) => {
      this.bitOffsets[i + 1] = (this.bitOffsets[i] as number) + n;
    });
    this.edgeBits = new Uint8Array(Math.ceil((this.bitOffsets.at(-1) as number) / 8));
    this.scTile = parts.scTile;
    this.scEdge = parts.scEdge;
    this.start = parts.start;
    this.bases = parts.bases;
    this.crossTile = Float64Array.from(parts.crossTile);
    this.lengths = parts.lengths;
    this.longEdges = parts.longEdges;
    this.speeds = parts.speeds;
    const bytes = [
      this.tileKeys,
      this.bitOffsets,
      this.edgeBits,
      this.scTile,
      this.scEdge,
      this.start,
      this.bases,
      this.crossTile,
      this.lengths,
      this.speeds,
    ].reduce((sum, a) => sum + a.byteLength, 0);
    this.stats = { ...parts.stats, baseEdges: this.bases.length, bytes };
  }

  /** Recovers every shortcut of the given tiles (levels 0 and 1; others have none). */
  static build(tileKeys: Iterable<number>, tileOf: TileLookup): ShortcutIndex {
    const t0 = performance.now();
    const keys: number[] = [];
    const edgeCounts: number[] = [];
    for (const key of tileKeys) {
      if (decodeGraphId(key).level > 1) continue;
      const tile = tileOf(key);
      if (!tile) continue;
      keys.push(key);
      edgeCounts.push(tile.edgeCount);
    }
    const ordinals = new Map(keys.map((key, i) => [key, i]));
    if (keys.length > 0xffff) throw new Error("too many level 0/1 tiles for the shortcut index");

    const scTile = new Grow(Uint16Array);
    const scEdge = new Grow(Uint32Array);
    const start = new Grow(Uint32Array);
    const bases = new Grow(Uint32Array);
    const lengths = new Grow(Uint16Array);
    const speeds = new Grow(Uint8Array);
    const crossTile: number[] = [];
    const longEdges = new Map<number, number>();
    start.push(0);
    let shortcuts = 0;
    let unrecovered = 0;
    keys.forEach((key, ordinal) => {
      const tile = tileOf(key) as GraphTile;
      for (let i = 0; i < tile.edgeCount; i++) {
        if (!tile.edge(i).isShortcut) continue;
        shortcuts++;
        const edges = recoverShortcut(tileOf, key + i * EDGE_ID_UNIT);
        if (!edges) {
          unrecovered++;
          continue;
        }
        scTile.push(ordinal);
        scEdge.push(i);
        for (const e of edges) {
          const edgeTileKey = tileKeyOf(e);
          const edgeIndex = decodeGraphId(e).id;
          const edge = (tileOf(edgeTileKey) as GraphTile).edge(edgeIndex);
          if (edgeTileKey === key) bases.push(edgeIndex);
          else {
            bases.push(CROSS_TILE | crossTile.length);
            crossTile.push(e);
          }
          if (edge.length >= LONG_EDGE) longEdges.set(lengths.length, edge.length);
          lengths.push(Math.min(edge.length, LONG_EDGE));
          speeds.push(edge.speed);
        }
        start.push(bases.length);
      }
    });
    // edges in other tiles must be in the index's tiles too, for the live-edge bitmap
    for (const e of crossTile)
      if (!ordinals.has(tileKeyOf(e))) throw new Error("shortcut leaves the level 0/1 tiles");
    return new ShortcutIndex({
      tileKeys: keys,
      edgeCounts,
      scTile: scTile.done(),
      scEdge: scEdge.done(),
      start: start.done(),
      bases: bases.done(),
      crossTile,
      lengths: lengths.done(),
      longEdges,
      speeds: speeds.done(),
      stats: {
        tiles: keys.length,
        shortcuts,
        unrecovered,
        buildMs: Math.round(performance.now() - t0),
      },
    });
  }

  /**
   * Builds the index from Valhalla's tile extract (`valhalla_tiles.tar`): the nodes and edges
   * of the level 0 and 1 tiles, read through 8 MB of pages.
   */
  static fromTar(path: string): ShortcutIndex {
    const fd = openSync(path, "r");
    try {
      const entries = new Map<number, TarTile>();
      for (const t of listTarTiles(fd, fstatSync(fd).size))
        if (decodeGraphId(t.tileKey).level <= 1) entries.set(t.tileKey, t);
      const file = new PagedFile(fd);
      const tiles = new Map<number, GraphTile>();
      for (const [key, entry] of entries)
        tiles.set(key, new GraphTile(file, entry.offset, entry.size));
      const tileOf: TileLookup = (key) => tiles.get(key);
      return ShortcutIndex.build(
        [...entries.keys()].sort((a, b) => a - b),
        tileOf,
      );
    } finally {
      closeSync(fd);
    }
  }

  /** GraphId of the regular edge at position p of shortcut k. */
  private baseId(k: number, p: number): number {
    const b = this.bases[p] as number;
    if (b & CROSS_TILE) return this.crossTile[b & ~CROSS_TILE] as number;
    return (this.tileKeys[this.scTile[k] as number] as number) + b * EDGE_ID_UNIT;
  }

  /** The edge's bit in `edgeBits`; undefined for edges outside the indexed tiles. */
  private bitOf(edgeId: number): number | undefined {
    const ordinal = this.ordinals.get(tileKeyOf(edgeId));
    if (ordinal === undefined) return undefined;
    const first = this.bitOffsets[ordinal] as number;
    const bit = first + decodeGraphId(edgeId).id;
    // an id past the tile's edges (from another graph build) would mark another tile's edge
    return bit < (this.bitOffsets[ordinal + 1] as number) ? bit : undefined;
  }

  /** The indexed tiles and their number of edges (to check them against traffic.tar). */
  tiles(): { tileKey: number; edgeCount: number }[] {
    return [...this.tileKeys].map((tileKey, i) => ({
      tileKey,
      edgeCount: (this.bitOffsets[i + 1] as number) - (this.bitOffsets[i] as number),
    }));
  }

  /**
   * Live state for every shortcut that covers an edge with live data:
   * - closed if any of its edges is closed,
   * - otherwise the speed that keeps its travel time the sum of its edges' times, each edge
   *   at its live speed, or at its default speed from the tile if it has none.
   */
  shortcutSpeeds(live: ReadonlyMap<number, EdgeLive>): Map<number, EdgeLive> {
    const bits = this.edgeBits;
    bits.fill(0);
    let any = false;
    for (const edgeId of live.keys()) {
      const bit = this.bitOf(edgeId);
      if (bit === undefined) continue;
      bits[bit >>> 3] = (bits[bit >>> 3] as number) | (1 << (bit & 7));
      any = true;
    }
    const result = new Map<number, EdgeLive>();
    if (!any) return result;

    for (let k = 0; k < this.scTile.length; k++) {
      const from = this.start[k] as number;
      const to = this.start[k + 1] as number;
      const tileBit = this.bitOffsets[this.scTile[k] as number] as number;
      let hit = false;
      for (let p = from; p < to && !hit; p++) {
        const b = this.bases[p] as number;
        const bit =
          b & CROSS_TILE ? this.bitOf(this.crossTile[b & ~CROSS_TILE] as number) : tileBit + b;
        hit = bit !== undefined && ((bits[bit >>> 3] as number) & (1 << (bit & 7))) !== 0;
      }
      if (!hit) continue;

      let closed = false;
      let meters = 0;
      let hours = 0;
      for (let p = from; p < to; p++) {
        const state = live.get(this.baseId(k, p));
        if (state && (state.closed || state.speedKph <= 0)) {
          closed = true;
          break;
        }
        const short = this.lengths[p] as number;
        const length = short === LONG_EDGE ? (this.longEdges.get(p) as number) : short;
        const kph = state ? state.speedKph : (this.speeds[p] as number);
        meters += length;
        // an edge without a default speed (not expected on car roads) counts as free
        if (kph > 0) hours += length / 1000 / kph;
      }
      const id =
        (this.tileKeys[this.scTile[k] as number] as number) +
        (this.scEdge[k] as number) * EDGE_ID_UNIT;
      if (closed) result.set(id, { speedKph: 0, closed: true });
      else if (hours > 0) result.set(id, { speedKph: meters / 1000 / hours });
    }
    return result;
  }
}

type TypedArray = Uint8Array | Uint16Array | Uint32Array;

const CHUNK = 1 << 16;

/**
 * A typed array filled in chunks (growing by doubling would leave each smaller copy behind
 * as garbage, and the large ones are freed only on a later GC).
 */
class Grow<T extends TypedArray> {
  private readonly chunks: T[] = [];
  private last: T;
  private used = 0;
  private readonly make: new (
    n: number,
  ) => T;

  constructor(make: new (n: number) => T) {
    this.make = make;
    this.last = new make(CHUNK);
    this.chunks.push(this.last);
  }

  get length(): number {
    return (this.chunks.length - 1) * CHUNK + this.used;
  }

  push(value: number): void {
    if (this.used === CHUNK) {
      this.last = new this.make(CHUNK);
      this.chunks.push(this.last);
      this.used = 0;
    }
    this.last[this.used++] = value;
  }

  /** One array of exactly the filled length; the chunks are let go. */
  done(): T {
    const all = new this.make(this.length);
    this.chunks.forEach((chunk, i) => {
      all.set(i === this.chunks.length - 1 ? chunk.subarray(0, this.used) : chunk, i * CHUNK);
    });
    this.chunks.length = 0;
    return all;
  }
}
