import { closeSync, fstatSync, openSync } from "node:fs";
import { decodeGraphId, encodeGraphId, tileKeyOf } from "./graph-id.ts";
import { type DirectedEdge, GraphTile, PagedFile, USE_CONSTRUCTION } from "./graph-tile.ts";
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

/** Live state of one edge, as `shortcutSpeeds` reads and writes it. */
export interface EdgeLive {
  speedKph: number;
  closed?: boolean;
}

export interface ShortcutIndexStats {
  /** Level 0/1 tiles in the extract (the levels that have shortcuts). */
  tiles: number;
  /** Regular edges with live data looked up so far, and how many of them a shortcut covers. */
  edgesLookedUp: number;
  edgesCovered: number;
  /** Shortcuts recovered so far: the ones over edges that had live data. */
  shortcuts: number;
  /** Shortcuts found whose regular edges couldn't be recovered (they get no live traffic). */
  unrecovered: number;
  /** Regular edges under the recovered shortcuts. */
  baseEdges: number;
  /** Walks back along a road given up after `MAX_WALK` edges (expected: none). */
  walksCut: number;
  /** Memory the lookups hold, estimated (it grows with the edges that ever had live data). */
  bytes: number;
  /** Time to open the extract and check its tiles, and spent in lookups so far. */
  openMs: number;
  lookupMs: number;
}

const EDGE_ID_UNIT = 2 ** 25; // GraphId: the edge index starts at bit 25
/** Far more edges than a chain under one shortcut has (a shortcut is at most ~16.7 km). */
const MAX_WALK = 10_000;
const NONE = -1;

/** A shortcut's place in `EdgePool`: `start × SPAN + count`; NONE if it can't be recovered. */
const SPAN = 2 ** 20;

/**
 * The regular edges of the recovered shortcuts, back to back: id, length (m) and default
 * speed (km/h) of each, in driving order. A few large arrays instead of small ones per
 * shortcut (each typed array costs ~200 bytes of its own).
 */
class EdgePool {
  ids = new Float64Array(1024);
  lengths = new Uint32Array(1024);
  speeds = new Uint8Array(1024);
  size = 0;

  add(id: number, length: number, speed: number): void {
    if (this.size === this.ids.length) {
      const grow = <T extends Float64Array | Uint32Array | Uint8Array>(
        a: T,
        make: new (n: number) => T,
      ) => {
        const b = new make(a.length * 2);
        b.set(a);
        return b;
      };
      this.ids = grow(this.ids, Float64Array);
      this.lengths = grow(this.lengths, Uint32Array);
      this.speeds = grow(this.speeds, Uint8Array);
    }
    this.ids[this.size] = id;
    this.lengths[this.size] = length;
    this.speeds[this.size] = speed;
    this.size++;
  }

  get bytes(): number {
    return this.ids.byteLength + this.lengths.byteLength + this.speeds.byteLength;
  }
}

/**
 * Shortcut → regular edges, looked up on demand: only for the regular edges that have live
 * data, once per edge, and kept for the life of the index (one graph build). Memory and work
 * grow with the edges the feeds cover, not with the size of the graph; opening reads only
 * the tar headers and the level 0/1 tile headers.
 *
 * To find the shortcuts over an edge it walks back along the road the edge is on, the way
 * Valhalla's `GraphReader::GetShortcut` does: through nodes with exactly two regular edges
 * (the only ones Valhalla contracts, `shortcutbuilder.cc` `CanContract`) and no shortcut
 * leaving them, until a node where shortcuts begin. Every shortcut found there is recovered
 * with `recoverShortcut`, and kept if its edges include the edge. So the edges of a shortcut
 * are exactly what a full index of the graph would hold for it (checked on the whole
 * DE+NL+BE+LU graph: same shortcuts for every level 0/1 edge).
 */
export class ShortcutIndex {
  readonly stats: ShortcutIndexStats;
  private readonly tileOf: TileLookup;
  private readonly keys: number[];
  private readonly edgeCounts: number[];
  private readonly release: () => void;
  /** Regular edge → the shortcut over it, NONE, or several (two directions of a ferry, …). */
  private readonly covering = new Map<number, number | number[]>();
  /** Shortcut → its edges in `pool` (see SPAN), or NONE; recovered once each. */
  private readonly recovered = new Map<number, number>();
  private readonly pool = new EdgePool();

  /**
   * @param tileKeys  the tiles of the graph (only levels 0 and 1 are used)
   * @param tileOf    tiles by key
   * @param release   called by `close()` (closes the extract)
   */
  constructor(tileKeys: Iterable<number>, tileOf: TileLookup, release: () => void = () => {}) {
    const t0 = performance.now();
    this.tileOf = tileOf;
    this.release = release;
    this.keys = [];
    this.edgeCounts = [];
    for (const key of tileKeys) {
      if (decodeGraphId(key).level > 1) continue;
      const tile = tileOf(key);
      if (!tile) continue;
      this.keys.push(key);
      this.edgeCounts.push(tile.edgeCount);
    }
    this.stats = {
      tiles: this.keys.length,
      edgesLookedUp: 0,
      edgesCovered: 0,
      shortcuts: 0,
      unrecovered: 0,
      baseEdges: 0,
      walksCut: 0,
      bytes: 0,
      openMs: Math.round(performance.now() - t0),
      lookupMs: 0,
    };
  }

  /**
   * Opens Valhalla's tile extract (`valhalla_tiles.tar`): lists its level 0 and 1 tiles and
   * checks their headers. Edges are read later, through 8 MB of pages, as lookups need them.
   */
  static fromTar(path: string): ShortcutIndex {
    const t0 = performance.now();
    const fd = openSync(path, "r");
    try {
      const entries = new Map<number, TarTile>();
      for (const t of listTarTiles(fd, fstatSync(fd).size))
        if (decodeGraphId(t.tileKey).level <= 1) entries.set(t.tileKey, t);
      // the headers through small pages (a big page per tile would read ~250 kB each)
      const headers = new PagedFile(fd, 4096, 4);
      for (const entry of entries.values()) new GraphTile(headers, entry.offset, entry.size);
      const file = new PagedFile(fd);
      const tiles = new Map<number, GraphTile>();
      const tileOf: TileLookup = (key) => {
        let tile = tiles.get(key);
        if (!tile) {
          const entry = entries.get(key);
          if (!entry) return undefined;
          tile = new GraphTile(file, entry.offset, entry.size);
          tiles.set(key, tile);
        }
        return tile;
      };
      const index = new ShortcutIndex(
        [...entries.keys()].sort((a, b) => a - b),
        tileOf,
        () => closeSync(fd),
      );
      index.stats.openMs = Math.round(performance.now() - t0);
      return index;
    } catch (err) {
      closeSync(fd);
      throw err;
    }
  }

  /** Closes the tile extract. */
  close(): void {
    this.release();
  }

  /** The level 0/1 tiles and their number of edges (to check them against traffic.tar). */
  tiles(): { tileKey: number; edgeCount: number }[] {
    return this.keys.map((tileKey, i) => ({ tileKey, edgeCount: this.edgeCounts[i] as number }));
  }

  /**
   * Live state for every shortcut that covers an edge with live data:
   * - closed if any of its edges is closed,
   * - otherwise the speed that keeps its travel time the sum of its edges' times, each edge
   *   at its live speed, or at its default speed from the tile if it has none.
   */
  shortcutSpeeds(live: ReadonlyMap<number, EdgeLive>): Map<number, EdgeLive> {
    const t0 = performance.now();
    const hit = new Set<number>();
    let fresh: number[] | undefined;
    for (const edgeId of live.keys()) {
      const covering = this.covering.get(edgeId);
      if (covering === undefined) {
        if (decodeGraphId(edgeId).level <= 1) {
          fresh ??= [];
          fresh.push(edgeId);
        }
      } else if (typeof covering === "number") {
        if (covering !== NONE) hit.add(covering);
      } else for (const id of covering) hit.add(id);
    }
    if (fresh) {
      // tile by tile, in edge order: neighbouring lookups read the same pages
      fresh.sort((a, b) => tileKeyOf(a) - tileKeyOf(b) || a - b);
      for (const edgeId of fresh) {
        const found = this.lookUp(edgeId);
        if (found.length === 0) this.covering.set(edgeId, NONE);
        else this.covering.set(edgeId, found.length === 1 ? (found[0] as number) : found);
        for (const id of found) hit.add(id);
        this.stats.edgesLookedUp++;
        if (found.length) this.stats.edgesCovered++;
      }
      this.stats.bytes = this.estimateBytes();
    }

    const result = new Map<number, EdgeLive>();
    for (const id of hit) {
      const at = this.recovered.get(id) as number;
      const from = Math.floor(at / SPAN);
      const to = from + (at % SPAN);
      const { ids, lengths, speeds } = this.pool;
      let closed = false;
      let meters = 0;
      let hours = 0;
      for (let p = from; p < to; p++) {
        const state = live.get(ids[p] as number);
        if (state && (state.closed || state.speedKph <= 0)) {
          closed = true;
          break;
        }
        const length = lengths[p] as number;
        const kph = state ? state.speedKph : (speeds[p] as number);
        meters += length;
        // an edge without a default speed (not expected on car roads) counts as free
        if (kph > 0) hours += length / 1000 / kph;
      }
      if (closed) result.set(id, { speedKph: 0, closed: true });
      else if (hours > 0) result.set(id, { speedKph: meters / 1000 / hours });
    }
    this.stats.lookupMs += Math.round(performance.now() - t0);
    return result;
  }

  /**
   * The shortcuts whose regular edges include this edge (usually one or none). Not kept:
   * `shortcutSpeeds` remembers its lookups; `scripts/verify-shortcuts.ts` calls this for
   * every edge of a graph.
   */
  lookUp(edgeId: number): number[] {
    const tile = this.tileOf(tileKeyOf(edgeId));
    const { id } = decodeGraphId(edgeId);
    if (!tile || id >= tile.edgeCount) return [];
    const edge = tile.edge(id);
    if (edge.isShortcut) return [];
    const found: number[] = [];
    const consider = (shortcutId: number) => {
      if (found.includes(shortcutId)) return;
      if (this.covers(shortcutId, edgeId)) found.push(shortcutId);
    };
    // Walk back from the edge (`current`) towards the node where a shortcut over it begins.
    let current = edgeId;
    let inner = edge.canFormShortcut; // else it can only be a shortcut's first edge
    for (let steps = 0; ; steps++) {
      if (steps >= MAX_WALK) {
        this.stats.walksCut++;
        break;
      }
      const begin = startNode(this.tileOf, current);
      if (begin === undefined) break;
      const node = this.nodeAt(begin);
      if (!node) break;
      // shortcuts leaving the node; a shortcut begins only at a node none passes through
      let shortcuts = false;
      let candidates = 0;
      let other = -1;
      let self = false;
      for (let i = node.first; i < node.first + node.count; i++) {
        const e = node.tile.edge(i);
        if (e.isShortcut) {
          shortcuts = true;
          consider(node.tile.tileKey + i * EDGE_ID_UNIT);
        } else if (e.canFormShortcut) {
          candidates++;
          if (node.tile.tileKey + i * EDGE_ID_UNIT === current) self = true;
          else other = i;
        }
      }
      // Valhalla contracts only nodes with exactly two such edges (`CanContract`)
      if (!inner || shortcuts || candidates !== 2 || !self || other < 0) break;
      // the edge before: the opposing edge of the node's other edge
      const out = node.tile.edge(other);
      const prevBegin = this.nodeAt(out.endNode);
      if (!prevBegin) break;
      const prevIndex = prevBegin.first + out.oppIndex;
      if (prevIndex >= prevBegin.tile.edgeCount) break;
      const prev = prevBegin.tile.edge(prevIndex);
      const prevId = prevBegin.tile.tileKey + prevIndex * EDGE_ID_UNIT;
      if (prevId === edgeId) break; // around a closed ring
      // not the same road: at most the first edge of a shortcut (chosen by its mask), whose
      // begin node is looked at next
      inner = !prev.isShortcut && sameRoad(prev, edge);
      current = prevId;
    }
    return found;
  }

  /** A node's tile and edge range, or undefined if it isn't in the graph. */
  private nodeAt(nodeId: number): { tile: GraphTile; first: number; count: number } | undefined {
    const tile = this.tileOf(tileKeyOf(nodeId));
    const index = decodeGraphId(nodeId).id;
    if (!tile || index >= tile.nodeCount) return undefined;
    return { tile, ...tile.nodeEdges(index) };
  }

  /** Whether a shortcut's regular edges include the edge (recovering it the first time). */
  private covers(shortcutId: number, edgeId: number): boolean {
    let at = this.recovered.get(shortcutId);
    if (at === undefined) {
      at = NONE;
      const edges = recoverShortcut(this.tileOf, shortcutId);
      if (edges && edges.length < SPAN) {
        at = this.pool.size * SPAN + edges.length;
        for (const e of edges) {
          const edge = (this.tileOf(tileKeyOf(e)) as GraphTile).edge(decodeGraphId(e).id);
          this.pool.add(e, edge.length, edge.speed);
        }
        this.stats.shortcuts++;
        this.stats.baseEdges += edges.length;
      } else this.stats.unrecovered++;
      this.recovered.set(shortcutId, at);
    }
    if (at === NONE) return false;
    const from = Math.floor(at / SPAN);
    const to = from + (at % SPAN);
    for (let p = from; p < to; p++) if (this.pool.ids[p] === edgeId) return true;
    return false;
  }

  /** The regular edges of a recovered shortcut (for tests and checks). */
  edgesOf(shortcutId: number): number[] | undefined {
    const at = this.recovered.get(shortcutId);
    if (at === undefined || at === NONE) return undefined;
    const from = Math.floor(at / SPAN);
    return Array.from(this.pool.ids.subarray(from, from + (at % SPAN)));
  }

  private estimateBytes(): number {
    // a Map entry of two numbers ~50 bytes (the two maps), plus the pool
    return (this.covering.size + this.recovered.size) * 50 + this.pool.bytes;
  }
}

/** The fields `recoverShortcut` compares between a shortcut and its edges. */
function sameRoad(a: DirectedEdge, b: DirectedEdge): boolean {
  return (
    a.forwardAccess === b.forwardAccess &&
    a.reverseAccess === b.reverseAccess &&
    a.sign === b.sign &&
    a.use === b.use &&
    a.classification === b.classification &&
    a.roundabout === b.roundabout &&
    a.link === b.link &&
    a.toll === b.toll &&
    a.destOnly === b.destOnly &&
    a.destOnlyHgv === b.destOnlyHgv &&
    a.surface === b.surface &&
    a.use !== USE_CONSTRUCTION
  );
}
