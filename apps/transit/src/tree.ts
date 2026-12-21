import { type LatLon, METRES_PER_DEG_LAT, metresPerDegLon, projectOnSegment } from "./geo.ts";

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

/** Valhalla's expansion GeoJSON (only what we read). */
export interface ExpansionGeoJson {
  features: Array<{
    geometry: { coordinates: number[][] };
    properties: { duration: number; distance: number; edge_id: number; pred_edge_id: number };
  }>;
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

export function compactFromGeoJson(json: ExpansionGeoJson): CompactExpansion {
  const fs = json.features;
  const n = fs.length;
  let total = 0;
  for (const f of fs) total += f.geometry.coordinates.length;
  const out: CompactExpansion = {
    n,
    off: new Int32Array(n + 1),
    coords: new Float64Array(total * 2),
    duration: new Float64Array(n),
    distance: new Float64Array(n),
    edgeId: new Float64Array(n),
    predId: new Float64Array(n),
  };
  let k = 0;
  for (let i = 0; i < n; i++) {
    const f = fs[i] as (typeof fs)[number];
    out.off[i] = k / 2;
    for (const c of f.geometry.coordinates) {
      out.coords[k++] = c[1] as number;
      out.coords[k++] = c[0] as number;
    }
    out.duration[i] = f.properties.duration;
    out.distance[i] = f.properties.distance;
    out.edgeId[i] = f.properties.edge_id;
    out.predId[i] = f.properties.pred_edge_id;
  }
  out.off[n] = k / 2;
  return out;
}

/** Growable Float64Array. */
class Floats {
  a = new Float64Array(1024);
  n = 0;
  push(v: number): void {
    if (this.n === this.a.length) {
      const b = new Float64Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  done(): Float64Array {
    return this.a.slice(0, this.n);
  }
}

/**
 * Reads Valhalla's expansion GeoJSON without building it as objects (a 15 min bike tree is
 * ~27k features, several MB of JSON: as objects that is tens of MB per tree). Expects the
 * layout Valhalla writes: per feature a LineString's "coordinates" followed by "properties"
 * with numeric values. Throws on anything else.
 */
export function parseExpansion(input: string | Buffer): CompactExpansion {
  // as a one-byte string: what we read is ASCII (faster to scan than the Buffer, measured)
  const text = typeof input === "string" ? input : input.toString("latin1");
  const coords = new Floats();
  const off: number[] = [];
  const duration = new Floats();
  const distance = new Floats();
  const edgeId = new Floats();
  const predId = new Floats();
  let i = 0;
  // numbers without substrings: [-]digits[.digits]; anything else (exponents) the slow way
  const num = (): number => {
    const start = i;
    let c = text.charCodeAt(i);
    const neg = c === 45;
    if (neg) c = text.charCodeAt(++i);
    let v = 0;
    let digits = 0;
    while (c >= 48 && c <= 57) {
      v = v * 10 + (c - 48);
      digits++;
      c = text.charCodeAt(++i);
    }
    if (c === 46) {
      c = text.charCodeAt(++i);
      let scale = 1;
      while (c >= 48 && c <= 57) {
        v = v * 10 + (c - 48);
        scale *= 10;
        digits++;
        c = text.charCodeAt(++i);
      }
      v /= scale;
    }
    if (c === 101 || c === 69 || digits === 0 || digits > 15) {
      while (c === 45 || c === 43 || c === 46 || c === 101 || c === 69 || (c >= 48 && c <= 57))
        c = text.charCodeAt(++i);
      const w = Number(text.slice(start, i));
      if (start === i || Number.isNaN(w)) throw new Error(`expansion: number expected at ${start}`);
      return w;
    }
    return neg ? -v : v;
  };
  for (;;) {
    const c0 = text.indexOf('"coordinates":[', i);
    if (c0 < 0) break;
    i = c0 + 15;
    off.push(coords.n / 2);
    // [[lon,lat],[lon,lat],...]
    for (;;) {
      if (text.charCodeAt(i) !== 91) throw new Error(`expansion: [ expected at ${i}`);
      i++;
      const lon = num();
      if (text.charCodeAt(i) !== 44) throw new Error(`expansion: , expected at ${i}`);
      i++;
      const lat = num();
      if (text.charCodeAt(i) !== 93) throw new Error(`expansion: ] expected at ${i}`);
      i++;
      coords.push(lat);
      coords.push(lon);
      const c = text.charCodeAt(i++);
      if (c === 93) break;
      if (c !== 44) throw new Error(`expansion: , or ] expected at ${i - 1}`);
    }
    const p0 = text.indexOf('"properties":{', i);
    if (p0 < 0) throw new Error("expansion: properties missing");
    i = p0 + 14;
    let d = Number.NaN;
    let m = Number.NaN;
    let e = Number.NaN;
    let pr = Number.NaN;
    while (i < text.length && text.charCodeAt(i) !== 125) {
      if (text.charCodeAt(i) === 44) i++;
      const k0 = i + 1;
      const k1 = text.indexOf('"', k0);
      const key = text.slice(k0, k1);
      i = k1 + 2; // past `":`
      if (text.charCodeAt(i) === 34) {
        // a string value (e.g. edge_status): skip it
        i = text.indexOf('"', i + 1) + 1;
        continue;
      }
      const v = num();
      if (key === "duration") d = v;
      else if (key === "distance") m = v;
      else if (key === "edge_id") e = v;
      else if (key === "pred_edge_id") pr = v;
    }
    if (Number.isNaN(d) || Number.isNaN(m) || Number.isNaN(e) || Number.isNaN(pr))
      throw new Error("expansion: duration, distance, edge_id or pred_edge_id missing");
    duration.push(d);
    distance.push(m);
    edgeId.push(e);
    predId.push(pr);
  }
  const n = duration.n;
  // features but none read: a layout this reader doesn't know (fall back to JSON.parse)
  if (n === 0 && /"features"\s*:\s*\[\s*\{/.test(text))
    throw new Error("expansion: unknown layout");
  const offs = new Int32Array(n + 1);
  offs.set(off);
  offs[n] = coords.n / 2;
  return {
    n,
    off: offs,
    coords: coords.done(),
    duration: duration.done(),
    distance: distance.done(),
    edgeId: edgeId.done(),
    predId: predId.done(),
  };
}

/** Valhalla's invalid GraphId (2^46 − 1): the predecessor of edges at the origin. */
const INVALID_EDGE = 70368744177663;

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

  constructor(
    input: ExpansionGeoJson | CompactExpansion,
    origin: LatLon,
    reverse: boolean,
    snapSpeed: number,
  ) {
    const x = "features" in input ? compactFromGeoJson(input) : input;
    super(origin, reverse, x.off, x.coords);
    this.snapSpeed = snapSpeed;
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
      const pi = index.get(predId);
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
    // the grid: for every cell the (segment, edge) pairs in it, in flat arrays sorted by
    // cell (a Map per cell costs more than the tree itself)
    const counts = new Map<number, number>();
    for (let i = 0; i < n; i++)
      for (let s = this.off[i] as number; s < (this.off[i + 1] as number) - 1; s++)
        this.forEachCell(s, (key) => counts.set(key, (counts.get(key) ?? 0) + 1));
    this.cellKeys = Float64Array.from(counts.keys()).sort();
    this.cellStart = new Int32Array(this.cellKeys.length + 1);
    for (let k = 0; k < this.cellKeys.length; k++)
      this.cellStart[k + 1] =
        (this.cellStart[k] as number) + (counts.get(this.cellKeys[k] as number) as number);
    const total2 = this.cellStart[this.cellKeys.length] as number;
    this.cellSeg = new Int32Array(total2);
    this.cellEdge = new Int32Array(total2);
    const fill = this.cellStart.slice(0, this.cellKeys.length);
    for (let i = 0; i < n; i++)
      for (let s = this.off[i] as number; s < (this.off[i + 1] as number) - 1; s++)
        this.forEachCell(s, (key) => {
          const c = this.cellIndex(key);
          const k = fill[c] as number;
          this.cellSeg[k] = s;
          this.cellEdge[k] = i;
          fill[c] = k + 1;
        });
  }

  /** Index of a cell in cellKeys, or -1. */
  private cellIndex(key: number): number {
    const keys = this.cellKeys;
    let lo = 0;
    let hi = keys.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const k = keys[mid] as number;
      if (k < key) lo = mid + 1;
      else if (k > key) hi = mid - 1;
      else return mid;
    }
    return -1;
  }

  private readonly cellKeys: Float64Array;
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

  /** Time at fraction f along edge i. */
  timeAt(i: number, f: number): number {
    const of = this.originFrac[i] as number;
    if (of >= 0) {
      // the origin lies on this edge: time grows with the distance from it
      const len = this.edgeLength(i);
      const partT = this.tB[i] as number;
      const partD = this.dB[i] as number;
      const speed = partT > 0 && partD > 0 ? partD / partT : this.snapSpeed;
      return (Math.abs(f - of) * len) / speed;
    }
    return (this.tA[i] as number) + f * ((this.tB[i] as number) - (this.tA[i] as number));
  }

  distAt(i: number, f: number): number {
    const of = this.originFrac[i] as number;
    if (of >= 0) return Math.abs(f - of) * this.edgeLength(i);
    return (this.dA[i] as number) + f * ((this.dB[i] as number) - (this.dA[i] as number));
  }

  /**
   * The best way to reach a point: among the reached edges within `maxSnapM`, those at most
   * `slackM` farther than the nearest one, the one with the least time (incl. walking the
   * snap distance). Undefined if no reached edge is that close.
   */
  snap(lat: number, lon: number, maxSnapM = 100, slackM = 15): Reach | undefined {
    const kx = metresPerDegLon(lat);
    // +1: a segment is indexed in the cells of points sampled along it, not every cell it touches
    const rx = Math.ceil(maxSnapM / kx / CELL_DEG) + 1;
    const ry = Math.ceil(maxSnapM / METRES_PER_DEG_LAT / CELL_DEG) + 1;
    const cx = Math.floor(lon / CELL_DEG);
    const cy = Math.floor(lat / CELL_DEG);
    const c = this.coords;
    // per edge: nearest point
    const cand = new Map<number, { segDist: number; seg: number; t: number }>();
    for (let x = cx - rx; x <= cx + rx; x++)
      for (let y = cy - ry; y <= cy + ry; y++) {
        const cell = this.cellIndex(this.cellKey(x, y));
        if (cell < 0) continue;
        const j0 = this.cellStart[cell] as number;
        const j1 = this.cellStart[cell + 1] as number;
        for (let j = j0; j < j1; j++) {
          const s = this.cellSeg[j] as number;
          const e = this.cellEdge[j] as number;
          const { t, distM } = projectOnSegment(
            lat,
            lon,
            c[2 * s] as number,
            c[2 * s + 1] as number,
            c[2 * s + 2] as number,
            c[2 * s + 3] as number,
            kx,
          );
          if (distM > maxSnapM) continue;
          const prev = cand.get(e);
          if (!prev || distM < prev.segDist) cand.set(e, { segDist: distM, seg: s, t });
        }
      }
    if (cand.size === 0) return undefined;
    let nearest = Number.POSITIVE_INFINITY;
    for (const v of cand.values()) nearest = Math.min(nearest, v.segDist);
    let best: Reach | undefined;
    for (const [e, v] of cand) {
      if (v.segDist > nearest + slackM) continue;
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
