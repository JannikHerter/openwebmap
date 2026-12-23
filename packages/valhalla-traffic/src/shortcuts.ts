import { closeSync, fstatSync, openSync } from "node:fs";
import { decodeGraphId, encodeGraphId, tileKeyOf } from "./graph-id.ts";
import { type DirectedEdge, GraphTile, PagedFile, USE_CONSTRUCTION } from "./graph-tile.ts";
import { grown, IdTable } from "./id-table.ts";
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

/**
 * Speeds of edges in columns, the ids ascending and without duplicates. A closed edge has
 * speed 0.
 */
export interface EdgeSpeeds {
  readonly ids: Float64Array;
  readonly speedKph: Float64Array;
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
  /** Memory the lookups hold (it grows with the edges that ever had live data). */
  bytes: number;
  /** Time to open the extract and check its tiles, and spent in lookups so far. */
  openMs: number;
  lookupMs: number;
}

const EDGE_ID_UNIT = 2 ** 25; // GraphId: the edge index starts at bit 25
/** Far more edges than a chain under one shortcut has (a shortcut is at most ~16.7 km). */
const MAX_WALK = 10_000;
/** `ShortcutIndex.covering` of an edge: not looked up yet, or under no shortcut. */
const UNKNOWN = -1;
const NONE = -2;
/** From here down: the edge is under several shortcuts, listed in `several[SEVERAL - value]`. */
const SEVERAL = -3;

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
  private readonly file: { close: () => void; release: () => void };
  /** The regular edges seen so far: those with live data, and all edges of the shortcuts. */
  private readonly edges = new IdTable();
  /** By edge: the number of the shortcut over it, UNKNOWN, NONE, or SEVERAL and below. */
  private covering = new Int32Array(0);
  /** By edge: length (m) and default speed (km/h), only of the edges of a shortcut. */
  private lengths = new Uint32Array(0);
  private speeds = new Uint8Array(0);
  /** By edge: the live speed during `shortcutSpeeds`, NaN = none. */
  private live = new Float64Array(0);
  /** Edges under several shortcuts (two directions of a ferry, …). */
  private readonly several: number[][] = [];
  /** The shortcuts looked at so far, recovered once each. */
  private readonly shortcuts = new IdTable();
  /** Shortcut `n` stands for the edges `under[start[n] … start[n + 1]]`, in driving order. */
  private start = new Uint32Array(1);
  private under = new Uint32Array(0);

  /**
   * @param tileKeys  the tiles of the graph (only levels 0 and 1 are used)
   * @param tileOf    tiles by key
   * @param file      the extract the tiles are read from: `close()` closes it, and what it keeps
   *                  in memory is released after the lookups of each `shortcutSpeeds`
   */
  constructor(
    tileKeys: Iterable<number>,
    tileOf: TileLookup,
    file = { close: () => {}, release: () => {} },
  ) {
    const t0 = performance.now();
    this.tileOf = tileOf;
    this.file = file;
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
   * checks their headers (the constructor, one page of the file per tile: 97 tiles and 25 MB
   * for the four countries). Edges are read later, through 8 MB of pages, as lookups need them.
   */
  static fromTar(path: string): ShortcutIndex {
    const t0 = performance.now();
    const fd = openSync(path, "r");
    try {
      const entries = new Map<number, TarTile>();
      for (const t of listTarTiles(fd, fstatSync(fd).size))
        if (decodeGraphId(t.tileKey).level <= 1) entries.set(t.tileKey, t);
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
        { close: () => closeSync(fd), release: () => file.release() },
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
    this.file.close();
  }

  /** The level 0/1 tiles and their number of edges (to check them against traffic.tar). */
  tiles(): { tileKey: number; edgeCount: number }[] {
    return this.keys.map((tileKey, i) => ({ tileKey, edgeCount: this.edgeCounts[i] as number }));
  }

  /**
   * The speed of every shortcut that covers an edge with live data, ids ascending:
   * - 0 (closed) if any of its edges is closed,
   * - otherwise the speed that keeps its travel time the sum of its edges' times, each edge
   *   at its live speed, or at its default speed from the tile if it has none.
   */
  shortcutSpeeds(live: EdgeSpeeds): EdgeSpeeds {
    const t0 = performance.now();
    this.lookUpNew(live.ids);
    const speedOf = this.liveByEdge(live);

    const hit = new Uint8Array(this.shortcuts.size);
    for (let k = 0; k < live.ids.length; k++) {
      const edge = this.edges.find(live.ids[k] as number);
      if (edge < 0) continue;
      const covering = this.covering[edge] as number;
      if (covering >= 0) hit[covering] = 1;
      else if (covering <= SEVERAL)
        for (const n of this.several[SEVERAL - covering] as number[]) hit[n] = 1;
    }

    const found: number[] = [];
    const speeds = new Float64Array(this.shortcuts.size);
    for (let n = 0; n < hit.length; n++) {
      if (!hit[n]) continue;
      let closed = false;
      let meters = 0;
      let hours = 0;
      const to = this.start[n + 1] as number;
      for (let p = this.start[n] as number; p < to; p++) {
        const edge = this.under[p] as number;
        const own = speedOf[edge] as number;
        if (own <= 0) {
          closed = true;
          break;
        }
        const length = this.lengths[edge] as number;
        const kph = Number.isNaN(own) ? (this.speeds[edge] as number) : own;
        meters += length;
        // an edge without a default speed (not expected on car roads) counts as free
        if (kph > 0) hours += length / 1000 / kph;
      }
      if (!closed && !(hours > 0)) continue;
      speeds[n] = closed ? 0 : meters / 1000 / hours;
      found.push(n);
    }
    found.sort((a, b) => this.shortcuts.at(a) - this.shortcuts.at(b));
    this.stats.lookupMs += Math.round(performance.now() - t0);
    return {
      ids: Float64Array.from(found, (n) => this.shortcuts.at(n)),
      speedKph: Float64Array.from(found, (n) => speeds[n] as number),
    };
  }

  /** Looks up the shortcuts over the edges that haven't been looked up yet. */
  private lookUpNew(ids: Float64Array): void {
    const fresh: number[] = [];
    for (let k = 0; k < ids.length; k++) {
      const id = ids[k] as number;
      if (decodeGraphId(id).level > 1) continue;
      const edge = this.edges.find(id);
      if (edge < 0 || this.covering[edge] === UNKNOWN) fresh.push(id);
    }
    if (!fresh.length) return;
    // tile by tile, in edge order: neighbouring lookups read the same pages
    fresh.sort((a, b) => tileKeyOf(a) - tileKeyOf(b) || a - b);
    for (const id of fresh) {
      const found = this.lookUp(id).map((shortcut) => this.shortcuts.find(shortcut));
      const edge = this.addEdge(id);
      if (found.length > 1) this.covering[edge] = SEVERAL - (this.several.push(found) - 1);
      else this.covering[edge] = found[0] ?? NONE;
      this.stats.edgesLookedUp++;
      if (found.length) this.stats.edgesCovered++;
    }
    this.file.release();
    this.stats.bytes =
      this.edges.bytes +
      this.shortcuts.bytes +
      this.covering.byteLength +
      this.lengths.byteLength +
      this.speeds.byteLength +
      this.live.byteLength +
      this.start.byteLength +
      this.under.byteLength;
  }

  /** The live speeds by edge number, NaN where there is none. */
  private liveByEdge({ ids, speedKph }: EdgeSpeeds): Float64Array {
    this.live = grown(this.live, this.edges.size);
    this.live.fill(Number.NaN);
    for (let k = 0; k < ids.length; k++) {
      const edge = this.edges.find(ids[k] as number);
      if (edge >= 0) this.live[edge] = speedKph[k] as number;
    }
    return this.live;
  }

  private addEdge(id: number): number {
    const edge = this.edges.add(id);
    if (edge >= this.covering.length) {
      const known = this.covering.length;
      this.covering = grown(this.covering, Math.max(1024, edge + 1));
      this.covering.fill(UNKNOWN, known);
      this.lengths = grown(this.lengths, this.covering.length);
      this.speeds = grown(this.speeds, this.covering.length);
    }
    return edge;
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
    let n = this.shortcuts.find(shortcutId);
    if (n < 0) {
      n = this.shortcuts.add(shortcutId);
      const edges = recoverShortcut(this.tileOf, shortcutId) ?? [];
      let p = this.start[n] as number;
      this.start = grown(this.start, n + 2);
      this.under = grown(this.under, p + edges.length);
      for (const id of edges) {
        const tileEdge = (this.tileOf(tileKeyOf(id)) as GraphTile).edge(decodeGraphId(id).id);
        const edge = this.addEdge(id);
        this.lengths[edge] = tileEdge.length;
        this.speeds[edge] = tileEdge.speed;
        this.under[p++] = edge;
      }
      this.start[n + 1] = p;
      if (edges.length) {
        this.stats.shortcuts++;
        this.stats.baseEdges += edges.length;
      } else this.stats.unrecovered++;
    }
    const to = this.start[n + 1] as number;
    for (let p = this.start[n] as number; p < to; p++)
      if (this.edges.at(this.under[p] as number) === edgeId) return true;
    return false;
  }

  /** The regular edges of a recovered shortcut (for tests and checks). */
  edgesOf(shortcutId: number): number[] | undefined {
    const n = this.shortcuts.find(shortcutId);
    if (n < 0) return undefined;
    const under = this.under.subarray(this.start[n], this.start[n + 1]);
    return under.length ? Array.from(under, (edge) => this.edges.at(edge)) : undefined;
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
