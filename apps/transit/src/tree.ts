import {
  type LatLon,
  METRES_PER_DEG_LAT,
  metresPerDegLon,
  nearDistanceM,
  projectOnSegment,
} from "./geo.ts";

/**
 * A shortest-path tree from Valhalla's `/expansion` (action "isochrone"): every edge reached
 * from (or, reversed, towards) one point within a time limit, with the time at its end and
 * its predecessor. From it we read the time to any point near a reached edge (stops,
 * vehicles, stations) and the path there, without one routing request per point.
 *
 * Times along an edge are interpolated linearly. Valhalla lists each edge's geometry away
 * from the origin, in reverse trees (times *to* the origin) too: `tA` is the time at the
 * first coordinate, `tB` at the last, tA ≤ tB.
 */
export interface Reach {
  /** Seconds between the tree's origin and the point (incl. the walk off the network). */
  timeS: number;
  /** Metres along the network plus the snap distance. */
  distM: number;
  edge: number;
  /** Fraction along the edge's geometry. */
  frac: number;
  /** Distance from the point to the edge (walked). */
  snapM: number;
}

/** An expansion as flat arrays: edge i has coordinates off[i] .. off[i+1] (lat, lon pairs). */
export interface CompactExpansion {
  n: number;
  off: Int32Array;
  coords: Float64Array;
  duration: Float64Array;
  distance: Float64Array;
  edgeId: Float64Array;
  predId: Float64Array;
}

/** Valhalla's messages (proto/api.proto, expansion.proto), the fields we read. */
const API_EXPANSION = 7;
const DURATIONS = 2;
const DISTANCES = 3;
const EDGE_IDS = 5;
const PRED_EDGE_IDS = 6;
const GEOMETRIES = 7;

/**
 * Reads Valhalla's expansion as a protocol buffer (`format: "pbf"`): the same values as its
 * GeoJSON in a fifth of the bytes, which takes Valhalla and us less than half as long. Straight
 * into flat arrays: a tree has up to 100,000 edges. Throws on anything it doesn't know.
 */
export function parseExpansion(buf: Uint8Array): CompactExpansion {
  let i = 0;
  // (edge ids have 46 bits: no bit operations)
  const varint = (): number => {
    let c = buf[i++] as number;
    if (c < 128) return c;
    let v = c & 127;
    let scale = 128;
    do {
      if (i >= buf.length) throw new Error("expansion: cut off");
      c = buf[i++] as number;
      v += (c & 127) * scale;
      scale *= 128;
    } while (c >= 128);
    return v;
  };
  /** The length-delimited fields up to `end`; others are skipped. */
  const fields = (end: number, on: (field: number, from: number, to: number) => void): void => {
    while (i < end) {
      const tag = varint();
      const wire = tag & 7;
      if (wire === 0) varint();
      else if (wire === 1) i += 8;
      else if (wire === 5) i += 4;
      else if (wire === 2) {
        const length = varint();
        const from = i;
        if (from + length > end) throw new Error("expansion: cut off");
        on(tag >>> 3, from, from + length);
        i = from + length;
      } else throw new Error(`expansion: wire type ${wire}`);
    }
    if (i !== end) throw new Error("expansion: cut off");
  };
  const packed = (from: number, to: number): Float64Array => {
    let n = 0;
    for (let k = from; k < to; k++) if ((buf[k] as number) < 128) n++;
    const out = new Float64Array(n);
    i = from;
    for (let k = 0; k < n; k++) out[k] = varint();
    return out;
  };
  const none = new Float64Array(0);
  const lists = new Map<number, Float64Array>();
  /** Where each edge's packed coordinates are in `buf`. */
  const shapes: number[] = [];
  fields(buf.length, (api, from, to) => {
    if (api !== API_EXPANSION) return;
    i = from;
    fields(to, (field, a, b) => {
      if (field === GEOMETRIES) {
        i = a;
        fields(b, (coords, c, d) => {
          if (coords === 1) shapes.push(c, d);
        });
      } else if (field >= DURATIONS && field <= PRED_EDGE_IDS) lists.set(field, packed(a, b));
    });
  });
  const n = shapes.length / 2;
  const list = (field: number): Float64Array => {
    const values = lists.get(field) ?? none;
    if (values.length !== n) throw new Error(`expansion: ${values.length} values for ${n} edges`);
    return values;
  };
  let total = 0;
  for (let e = 0; e < n; e++)
    for (let k = shapes[2 * e] as number; k < (shapes[2 * e + 1] as number); k++)
      if ((buf[k] as number) < 128) total++;
  const off = new Int32Array(n + 1);
  const coords = new Float64Array(total);
  // lon, lat in millionths of a degree, zigzag
  const degrees = (): number => {
    const z = varint();
    return (z % 2 ? -(z + 1) / 2 : z / 2) / 1e6;
  };
  let k = 0;
  for (let e = 0; e < n; e++) {
    off[e] = k / 2;
    i = shapes[2 * e] as number;
    for (const end = shapes[2 * e + 1] as number; i < end; k += 2) {
      coords[k + 1] = degrees();
      coords[k] = degrees();
    }
  }
  off[n] = k / 2;
  return {
    n,
    off,
    coords,
    duration: list(DURATIONS),
    distance: list(DISTANCES),
    edgeId: list(EDGE_IDS),
    predId: list(PRED_EDGE_IDS),
  };
}

/** Valhalla's invalid GraphId (2^46 − 1): the predecessor of edges at the origin. */
const INVALID_EDGE = 70368744177663;

/**
 * Two expansions of one point as one: all of `x`, then the ways of `y` that `x` doesn't have and
 * that don't lead over one it has. Undefined when there are none.
 */
export function withNewWays(x: CompactExpansion, y: CompactExpansion) {
  const known = new Set(x.edgeId);
  const index = new Map<number, number>();
  for (let i = 0; i < y.n; i++) index.set(y.edgeId[i] as number, i);
  /** Per edge of `y`: whether it is new, all the way from the origin. */
  const isNew = new Map<number, boolean>([[INVALID_EDGE, true]]);
  const chain: number[] = [];
  const added: number[] = [];
  for (let i = 0; i < y.n; i++) {
    let id = y.edgeId[i] as number;
    while (!isNew.has(id)) {
      const e = index.get(id);
      // (a predecessor that isn't listed: nobody knows where it begins)
      if (known.has(id) || e === undefined || chain.length > y.n) isNew.set(id, false);
      else {
        chain.push(id);
        id = y.predId[e] as number;
      }
    }
    const all = isNew.get(id) as boolean;
    while (chain.length) isNew.set(chain.pop() as number, all);
    const own = y.edgeId[i] as number;
    if (isNew.get(own) && index.get(own) === i) added.push(i);
  }
  if (!added.length) return undefined;
  const join = (a: Float64Array, b: Float64Array) =>
    Float64Array.from([...a, ...added.map((i) => b[i] as number)]);
  const coords = [...x.coords];
  const off = [...x.off];
  for (const i of added) {
    for (let k = 2 * (y.off[i] as number); k < 2 * (y.off[i + 1] as number); k++)
      coords.push(y.coords[k] as number);
    off.push(coords.length / 2);
  }
  return {
    n: x.n + added.length,
    off: Int32Array.from(off),
    coords: Float64Array.from(coords),
    duration: join(x.duration, y.duration),
    distance: join(x.distance, y.distance),
    edgeId: join(x.edgeId, y.edgeId),
    predId: join(x.predId, y.predId),
  } satisfies CompactExpansion;
}

/** Width of the rings of `leastTimeS`. */
const RING_M = 25;
/** A point farther from every street reached than this can't be reached. */
const MAX_SNAP_M = 100;
/** Streets this much farther from a point than the nearest one can be the way to it too. */
export const SNAP_SLACK_M = 15;

const CELL_DEG = 0.001; // ~110 m × 70 m: segments are indexed in every cell they touch

/** Length of a short segment (equirectangular; edges are at most a few km long). */
function segmentM(la0: number, lo0: number, la1: number, lo1: number): number {
  const kx = metresPerDegLon((la0 + la1) / 2);
  const dx = (lo1 - lo0) * kx;
  const dy = (la1 - la0) * METRES_PER_DEG_LAT;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Just the predecessor chains and geometry needed to draw paths after snapping. */
export class TreePaths {
  readonly origin: LatLon;
  readonly reverse: boolean;
  readonly pred: Int32Array;
  /** Edge i's coordinates are coords[2*off[i] .. 2*off[i+1]) as lat, lon. */
  readonly off: Int32Array;
  readonly coords: Float64Array;
  /** Per coordinate: metres from the start of its edge. Per edge: its length. */
  protected readonly cum: Float32Array;
  protected readonly len: Float32Array;
  /** Edges that start at the origin: the origin's fraction along them. */
  readonly originFrac: Float32Array;

  protected constructor(origin: LatLon, reverse: boolean, off: Int32Array, coords: Float64Array) {
    this.origin = origin;
    this.reverse = reverse;
    this.off = off;
    this.coords = coords;
    this.pred = new Int32Array(off.length - 1);
    this.originFrac = new Float32Array(off.length - 1).fill(-1);
    this.cum = new Float32Array(coords.length / 2);
    this.len = new Float32Array(off.length - 1);
  }

  protected edgeLength(i: number): number {
    return this.len[i] as number;
  }

  /**
   * Copy just the predecessor chains to the given points. Shared edges count once.
   * The returned index maps a reach's edge to its new number. Never keep a view into
   * the full tree or any extra properties of origin (e.g. a vehicle's rental details).
   */
  subset(reaches: (Reach | undefined)[], maxBytes: number) {
    let bytes = 4; // off's final sentinel
    if (bytes > maxBytes) return;
    const index = new Map<number, number>();
    let points = 0;
    for (const r of reaches) {
      if (!r) continue;
      for (let e = r.edge; e >= 0 && !index.has(e); e = this.pred[e] as number) {
        const n = (this.off[e + 1] as number) - (this.off[e] as number);
        bytes += 16 + n * 20; // pred, off, len, originFrac and (lat, lon, cum)
        if (bytes > maxBytes) return;
        points += n;
        index.set(e, index.size);
      }
    }
    const { lat, lon } = this.origin;
    const tree = new TreePaths(
      { lat, lon },
      this.reverse,
      new Int32Array(index.size + 1),
      new Float64Array(points * 2),
    );
    let at = 0;
    for (const [e, i] of index) {
      tree.pred[i] = index.get(this.pred[e] as number) ?? -1;
      tree.originFrac[i] = this.originFrac[e] as number;
      tree.len[i] = this.len[e] as number;
      const a = this.off[e] as number;
      const b = this.off[e + 1] as number;
      tree.coords.set(this.coords.subarray(2 * a, 2 * b), 2 * at);
      tree.cum.set(this.cum.subarray(a, b), at);
      at += b - a;
      tree.off[i + 1] = at;
    }
    return { tree, index, bytes };
  }

  /** Coordinates of the part of edge i between fractions f0 and f1 (f0 <= f1), in edge order. */
  private slice(i: number, f0: number, f1: number): Array<[number, number]> {
    const c = this.coords;
    const pts: Array<[number, number]> = [];
    const total = this.edgeLength(i);
    const a0 = f0 * total;
    const a1 = f1 * total;
    let along = 0;
    const s0 = this.off[i] as number;
    const s1 = (this.off[i + 1] as number) - 1;
    for (let s = s0; s < s1; s++) {
      const la0 = c[2 * s] as number;
      const lo0 = c[2 * s + 1] as number;
      const la1 = c[2 * s + 2] as number;
      const lo1 = c[2 * s + 3] as number;
      const len = (this.cum[s + 1] as number) - (this.cum[s] as number);
      const segEnd = along + len;
      const lerp = (a: number): [number, number] => {
        const t = len > 0 ? (a - along) / len : 0;
        return [la0 + t * (la1 - la0), lo0 + t * (lo1 - lo0)];
      };
      if (segEnd >= a0 && along <= a1) {
        if (pts.length === 0) pts.push(lerp(Math.max(a0, along)));
        pts.push(lerp(Math.min(a1, segEnd)));
      }
      along = segEnd;
    }
    if (pts.length === 0) {
      pts.push([c[2 * s0] as number, c[2 * s0 + 1] as number]);
    }
    return pts;
  }

  /**
   * The path between the origin and a reached point, always in travel direction: forward
   * trees from the origin to the point, reverse trees from the point to the origin. Starts
   * and ends with the exact points (origin, point).
   */
  path(reach: Reach, point: LatLon): Array<[number, number]> {
    const chain: number[] = [];
    for (let e = reach.edge; e >= 0; e = this.pred[e] as number) {
      chain.push(e);
      if (chain.length > 100_000) break; // never loops in a valid tree; just in case
    }
    const pieces: Array<Array<[number, number]>> = [];
    // chain[0] = the edge with the point, chain[last] = the edge at the origin. Built from the
    // origin to the point (the geometry's direction), reversed for reverse trees at the end.
    for (let k = 0; k < chain.length; k++) {
      const e = chain[k] as number;
      const isPoint = k === 0;
      const isOrigin = k === chain.length - 1;
      const of = this.originFrac[e] as number;
      const f0 = isOrigin ? Math.max(of, 0) : 0;
      const f1 = isPoint ? reach.frac : 1;
      if (isPoint && isOrigin && f0 > f1) {
        // origin and point on the same edge, the point behind the origin
        pieces.push(this.slice(e, f1, f0).reverse());
      } else pieces.push(this.slice(e, Math.min(f0, f1), Math.max(f0, f1)));
    }
    pieces.reverse();
    const out: Array<[number, number]> = [[this.origin.lat, this.origin.lon]];
    for (const piece of pieces) for (const q of piece) out.push(q);
    out.push([point.lat, point.lon]);
    if (this.reverse) out.reverse();
    // drop repeated points
    return out.filter((q, i) => i === 0 || q[0] !== out[i - 1]?.[0] || q[1] !== out[i - 1]?.[1]);
  }
}

export class ExpansionTree extends TreePaths {
  readonly n: number;
  /** Seconds at the start / end of each edge's geometry (see class comment). */
  readonly tA: Float32Array;
  readonly tB: Float32Array;
  /** Metres from the origin at the start / end of the edge. */
  readonly dA: Float32Array;
  readonly dB: Float32Array;
  /** Walking speed for the snap distance (m/s). */
  private readonly snapSpeed: number;

  /** The edges from this one on are the new ways of `withNewWays`. */
  private readonly added: number;

  /** `added`: the first of the edges to which the way from the origin counts too. */
  constructor(
    x: CompactExpansion,
    origin: LatLon,
    reverse: boolean,
    snapSpeed: number,
    added = x.n,
  ) {
    super(origin, reverse, x.off, x.coords);
    this.snapSpeed = snapSpeed;
    this.added = added;
    const n = x.n;
    this.n = n;
    this.tA = new Float32Array(n);
    this.tB = new Float32Array(n);
    this.dA = new Float32Array(n);
    this.dB = new Float32Array(n);
    const c = this.coords;
    for (let i = 0; i < n; i++) {
      let along = 0;
      const s0 = this.off[i] as number;
      const s1 = this.off[i + 1] as number;
      for (let s = s0 + 1; s < s1; s++) {
        along += segmentM(
          c[2 * s - 2] as number,
          c[2 * s - 1] as number,
          c[2 * s] as number,
          c[2 * s + 1] as number,
        );
        this.cum[s] = along;
      }
      this.len[i] = along;
    }
    const index = new Map<number, number>();
    for (let i = 0; i < n; i++) index.set(x.edgeId[i] as number, i);
    // Valhalla lists every edge's geometry away from the origin, also in reverse trees (the
    // first coordinate is where its predecessor ends): times grow along the geometry.
    for (let i = 0; i < n; i++) {
      const predId = x.predId[i] as number;
      let pi = index.get(predId);
      if (pi !== undefined && i < added && pi >= added) pi = undefined; // not its own answer's
      this.pred[i] = pi ?? -1;
      const t = x.duration[i] as number;
      const d = x.distance[i] as number;
      this.tB[i] = t;
      this.dB[i] = d;
      if (pi !== undefined) {
        this.tA[i] = x.duration[pi] as number;
        this.dA[i] = x.distance[pi] as number;
      } else if (predId === INVALID_EDGE) {
        // the origin lies on this edge, partway along
        this.originFrac[i] = this.fracOf(i, origin.lat, origin.lon);
        this.tA[i] = 0;
        this.dA[i] = 0;
      } else {
        // its predecessor wasn't listed (skip_opposites leaves some out): the time at its
        // start from its own length at its average speed so far
        const len = this.len[i] as number;
        this.tA[i] = d > 0 ? Math.max(0, t - (len * t) / d) : t;
        this.dA[i] = Math.max(0, d - len);
      }
    }
    this.addGaps();
    // the grid: for every cell the (segment, edge) pairs in it, in flat arrays, cell after cell
    // (a Map per cell costs more than the tree itself)
    const counts: number[] = [];
    let cellOf = new Int32Array(this.coords.length);
    let pairs = 0;
    const add = (key: number) => {
      let cell = this.cells.get(key);
      if (cell === undefined) {
        cell = counts.length;
        this.cells.set(key, cell);
        counts.push(0);
      }
      counts[cell] = (counts[cell] as number) + 1;
      if (pairs === cellOf.length) {
        const larger = new Int32Array(2 * pairs);
        larger.set(cellOf);
        cellOf = larger;
      }
      cellOf[pairs++] = cell;
    };
    // how many cells each segment is in
    const spread = new Int32Array(this.coords.length / 2);
    for (let i = 0; i < n; i++)
      for (let s = this.off[i] as number; s < (this.off[i + 1] as number) - 1; s++) {
        const before = pairs;
        this.forEachCell(s, add);
        spread[s] = pairs - before;
      }
    this.cellStart = new Int32Array(counts.length + 1);
    for (let k = 0; k < counts.length; k++)
      this.cellStart[k + 1] = (this.cellStart[k] as number) + (counts[k] as number);
    this.cellSeg = new Int32Array(pairs);
    this.cellEdge = new Int32Array(pairs);
    const fill = this.cellStart.slice(0, counts.length);
    let pair = 0;
    for (let i = 0; i < n; i++)
      for (let s = this.off[i] as number; s < (this.off[i + 1] as number) - 1; s++)
        for (let j = spread[s] as number; j > 0; j--) {
          const cell = cellOf[pair++] as number;
          const k = fill[cell] as number;
          this.cellSeg[k] = s;
          this.cellEdge[k] = i;
          fill[cell] = k + 1;
        }
  }

  /** The straight way from the origin to the added ways, for all of them. */
  private addGaps(): void {
    const { lat, lon } = this.origin;
    const gap = new Map<number, number>();
    const chain: number[] = [];
    for (let i = this.added; i < this.n; i++) {
      let e = i;
      while (!gap.has(e) && (this.pred[e] as number) >= 0) {
        chain.push(e);
        e = this.pred[e] as number;
      }
      const m = gap.get(e) ?? this.closestOnEdge(e, lat, lon).distM;
      gap.set(e, m);
      while (chain.length) gap.set(chain.pop() as number, m);
      this.dA[i] = (this.dA[i] as number) + m;
      this.dB[i] = (this.dB[i] as number) + m;
      this.tA[i] = (this.tA[i] as number) + m / this.snapSpeed;
      this.tB[i] = (this.tB[i] as number) + m / this.snapSpeed;
    }
  }

  /** Whether fewer than `n` different nodes were reached. */
  fewerNodesThan(n: number): boolean {
    const seen = new Set<string>();
    for (let i = 0; i < this.n && seen.size < n; i++) {
      const k = 2 * ((this.off[i + 1] as number) - 1);
      seen.add(`${this.coords[k]},${this.coords[k + 1]}`);
    }
    return seen.size < n;
  }

  /** Cell key → its index in cellStart. */
  private readonly cells = new Map<number, number>();
  private readonly cellStart: Int32Array;
  private readonly cellSeg: Int32Array;
  private readonly cellEdge: Int32Array;

  private cellKey(cx: number, cy: number): number {
    return cx * 1_000_003 + cy;
  }

  /**
   * The cells along segment s (not its bounding box: a long diagonal edge, e.g. a ferry,
   * would fill thousands of cells). Queries look at the neighbouring cells too.
   */
  private forEachCell(s: number, fn: (key: number) => void): void {
    const c = this.coords;
    const la0 = c[2 * s] as number;
    const lo0 = c[2 * s + 1] as number;
    const la1 = c[2 * s + 2] as number;
    const lo1 = c[2 * s + 3] as number;
    const steps = Math.max(
      1,
      Math.ceil((2 * Math.max(Math.abs(la1 - la0), Math.abs(lo1 - lo0))) / CELL_DEG),
    );
    let last = Number.NaN;
    for (let k = 0; k <= steps; k++) {
      const la = la0 + ((la1 - la0) * k) / steps;
      const lo = lo0 + ((lo1 - lo0) * k) / steps;
      const key = this.cellKey(Math.floor(lo / CELL_DEG), Math.floor(la / CELL_DEG));
      if (key === last) continue;
      last = key;
      fn(key);
    }
  }

  /** Fraction along edge i of the point closest to (lat, lon). */
  private fracOf(i: number, lat: number, lon: number): number {
    const best = this.closestOnEdge(i, lat, lon);
    return best.frac;
  }

  private closestOnEdge(i: number, lat: number, lon: number): { frac: number; distM: number } {
    const c = this.coords;
    const kx = metresPerDegLon(lat);
    let bestAlong = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let s = this.off[i] as number; s < (this.off[i + 1] as number) - 1; s++) {
      const la0 = c[2 * s] as number;
      const lo0 = c[2 * s + 1] as number;
      const la1 = c[2 * s + 2] as number;
      const lo1 = c[2 * s + 3] as number;
      const { t, distM } = projectOnSegment(lat, lon, la0, lo0, la1, lo1, kx);
      if (distM < bestDist) {
        bestDist = distM;
        bestAlong =
          (this.cum[s] as number) + t * ((this.cum[s + 1] as number) - (this.cum[s] as number));
      }
    }
    const along = this.len[i] as number;
    return { frac: along > 0 ? bestAlong / along : 0, distM: bestDist };
  }

  /**
   * The network's nodes (edge ends away from the origin) with their times, nearest first.
   * Sorted once per tree.
   */
  nodesByTime(): Array<{ lat: number; lon: number; timeS: number }> {
    if (!this.nodes) {
      const out: Array<{ lat: number; lon: number; timeS: number }> = [];
      for (let i = 0; i < this.n; i++) {
        // the edge's end away from the origin
        const k = (this.off[i + 1] as number) - 1;
        out.push({
          lat: this.coords[2 * k] as number,
          lon: this.coords[2 * k + 1] as number,
          timeS: this.tB[i] as number,
        });
      }
      this.nodes = out.sort((a, b) => a.timeS - b.timeS);
    }
    return this.nodes;
  }
  private nodes: Array<{ lat: number; lon: number; timeS: number }> | undefined;

  /**
   * No point `distM` from the origin, as the crow flies, is reached in less: from the times in
   * the tree itself, as rides downhill can be faster than any speed we would assume.
   */
  leastTimeS(distM: number): number {
    if (!this.leastByRing) {
      // per ring around the origin the first time an edge begins that gets as far
      const rings: number[] = [];
      for (let i = 0; i < this.n; i++) {
        let far = 0;
        for (let k = this.off[i] as number; k < (this.off[i + 1] as number); k++) {
          const p = { lat: this.coords[2 * k] as number, lon: this.coords[2 * k + 1] as number };
          far = Math.max(far, nearDistanceM(this.origin, p));
        }
        const ring = Math.floor(far / RING_M);
        const t = Math.min(this.tA[i] as number, this.tB[i] as number);
        rings[ring] = Math.min(rings[ring] ?? Number.POSITIVE_INFINITY, t);
      }
      let least = Number.POSITIVE_INFINITY;
      this.leastByRing = new Float32Array(rings.length);
      for (let ring = rings.length - 1; ring >= 0; ring--) {
        least = Math.min(least, rings[ring] ?? Number.POSITIVE_INFINITY);
        this.leastByRing[ring] = least;
      }
    }
    // (a hundredth for the distances, which are approximate)
    const reached = Math.max(0, 0.99 * distM - MAX_SNAP_M);
    return this.leastByRing[Math.floor(reached / RING_M)] ?? Number.POSITIVE_INFINITY;
  }
  private leastByRing: Float32Array | undefined;

  /** Time at fraction f along edge i. */
  timeAt(i: number, f: number): number {
    const of = this.originFrac[i] as number;
    if (of >= 0) {
      // the origin lies on this edge: time grows with the distance from it
      const len = this.edgeLength(i);
      const partT = (this.tB[i] as number) - (this.tA[i] as number);
      const partD = (this.dB[i] as number) - (this.dA[i] as number);
      const speed = partT > 0 && partD > 0 ? partD / partT : this.snapSpeed;
      return (this.tA[i] as number) + (Math.abs(f - of) * len) / speed;
    }
    return (this.tA[i] as number) + f * ((this.tB[i] as number) - (this.tA[i] as number));
  }

  distAt(i: number, f: number): number {
    const of = this.originFrac[i] as number;
    if (of >= 0) return (this.dA[i] as number) + Math.abs(f - of) * this.edgeLength(i);
    return (this.dA[i] as number) + f * ((this.dB[i] as number) - (this.dA[i] as number));
  }

  /**
   * The best way to reach a point: among the reached edges within `maxSnapM`, those at most
   * `slackM` farther than the nearest one, the one with the least time (incl. walking the
   * snap distance). Undefined if no reached edge is that close. The added ways are looked at by
   * themselves: a stop beside one keeps the walk it had, if that is shorter.
   */
  snap(lat: number, lon: number, maxSnapM = MAX_SNAP_M, slackM = SNAP_SLACK_M): Reach | undefined {
    const kx = metresPerDegLon(lat);
    // +1: a segment is indexed in the cells of points sampled along it, not every cell it touches
    const rx = Math.ceil(maxSnapM / kx / CELL_DEG) + 1;
    const ry = Math.ceil(maxSnapM / METRES_PER_DEG_LAT / CELL_DEG) + 1;
    const cx = Math.floor(lon / CELL_DEG);
    const cy = Math.floor(lat / CELL_DEG);
    const c = this.coords;
    // a segment wholly beyond one of these isn't within maxSnapM (with a little to spare)
    const dLat = (1.001 * maxSnapM) / METRES_PER_DEG_LAT;
    const dLon = (1.001 * maxSnapM) / kx;
    const [south, north, west, east] = [lat - dLat, lat + dLat, lon - dLon, lon + dLon];
    // per edge: nearest point
    const cand = new Map<number, { segDist: number; seg: number; t: number }>();
    for (let x = cx - rx; x <= cx + rx; x++)
      for (let y = cy - ry; y <= cy + ry; y++) {
        const cell = this.cells.get(this.cellKey(x, y));
        if (cell === undefined) continue;
        const j0 = this.cellStart[cell] as number;
        const j1 = this.cellStart[cell + 1] as number;
        for (let j = j0; j < j1; j++) {
          const s = this.cellSeg[j] as number;
          const la0 = c[2 * s] as number;
          const lo0 = c[2 * s + 1] as number;
          const la1 = c[2 * s + 2] as number;
          const lo1 = c[2 * s + 3] as number;
          if (
            (la0 < south && la1 < south) ||
            (la0 > north && la1 > north) ||
            (lo0 < west && lo1 < west) ||
            (lo0 > east && lo1 > east)
          )
            continue;
          const e = this.cellEdge[j] as number;
          const { t, distM } = projectOnSegment(lat, lon, la0, lo0, la1, lo1, kx);
          if (distM > maxSnapM) continue;
          const prev = cand.get(e);
          if (!prev || distM < prev.segDist) cand.set(e, { segDist: distM, seg: s, t });
        }
      }
    if (cand.size === 0) return undefined;
    const nearest = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
    const part = (e: number) => (e < this.added ? 0 : 1);
    for (const [e, v] of cand) nearest[part(e)] = Math.min(nearest[part(e)] as number, v.segDist);
    let best: Reach | undefined;
    for (const [e, v] of cand) {
      if (v.segDist > (nearest[part(e)] as number) + slackM) continue;
      const frac = this.fracAlong(e, v.seg, v.t);
      const timeS = this.timeAt(e, frac) + v.segDist / this.snapSpeed;
      if (!best || timeS < best.timeS)
        best = { timeS, distM: this.distAt(e, frac) + v.segDist, edge: e, frac, snapM: v.segDist };
    }
    return best;
  }

  private fracAlong(e: number, seg: number, t: number): number {
    const total = this.len[e] as number;
    if (total <= 0) return 0;
    const a = this.cum[seg] as number;
    const b = this.cum[seg + 1] as number;
    return (a + t * (b - a)) / total;
  }
}
