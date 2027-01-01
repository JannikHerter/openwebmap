import type { EdgeSpeeds } from "@openwebmap/valhalla-traffic";
import type { EdgeSpeed } from "./sources/types.ts";

/**
 * The live speeds of one source, or of all of them merged, in columns: 25 bytes per edge
 * instead of ~130 as a Map of objects, and handed from one thread to another without a copy.
 */
export interface SpeedTable extends EdgeSpeeds {
  /** Free-flow speed, NaN = none. */
  readonly freeFlowKph: Float64Array;
  /** 1 = the source reports a closure (`speedKph` is 0 then). */
  readonly closed: Uint8Array;
}

const NO_SPEEDS = table(0);

function table(size: number): SpeedTable {
  return {
    ids: new Float64Array(size),
    speedKph: new Float64Array(size),
    freeFlowKph: new Float64Array(size),
    closed: new Uint8Array(size),
  };
}

function copyRow(from: SpeedTable, i: number, to: SpeedTable, k: number): void {
  to.ids[k] = from.ids[i] as number;
  to.speedKph[k] = from.speedKph[i] as number;
  to.freeFlowKph[k] = from.freeFlowKph[i] as number;
  to.closed[k] = from.closed[i] as number;
}

/**
 * Puts a speed on an edge by the rule of `mergeSpeeds`: a closure wins, otherwise the slowest.
 * For a source whose records can share an edge: their matches come back in any order.
 */
export function addSpeed(speeds: Map<number, EdgeSpeed>, id: number, speed: EdgeSpeed): void {
  const known = speeds.get(id);
  if (known && (known.closed || (!speed.closed && known.speedKph <= speed.speedKph))) return;
  speeds.set(id, speed);
}

/** The columns of a snapshot's speeds, not in order yet (`sortSpeeds`, off the main thread). */
export function packSpeeds(speeds: ReadonlyMap<number, EdgeSpeed>): SpeedTable {
  const out = table(speeds.size);
  let k = 0;
  for (const [id, s] of speeds) {
    out.ids[k] = id;
    out.speedKph[k] = s.closed ? 0 : s.speedKph;
    out.freeFlowKph[k] = s.freeFlowKph ?? Number.NaN;
    out.closed[k] = s.closed ? 1 : 0;
    k++;
  }
  return out;
}

/** The same rows by ascending edge id. */
export function sortSpeeds(speeds: SpeedTable): SpeedTable {
  const order = new Uint32Array(speeds.ids.length);
  for (let k = 0; k < order.length; k++) order[k] = k;
  order.sort((a, b) => (speeds.ids[a] as number) - (speeds.ids[b] as number));
  const out = table(order.length);
  for (let k = 0; k < order.length; k++) copyRow(speeds, order[k] as number, out, k);
  return out;
}

/**
 * Merges sorted tables: closures win, otherwise the slowest speed, and the earlier table when
 * two are the same. Two by two, so 40 sources cost six passes over the edges, not 40.
 */
export function mergeSpeeds(tables: readonly SpeedTable[]): SpeedTable {
  if (tables.length <= 1) return tables[0] ?? NO_SPEEDS;
  const half = Math.ceil(tables.length / 2);
  return mergeTwo(mergeSpeeds(tables.slice(0, half)), mergeSpeeds(tables.slice(half)));
}

function mergeTwo(a: SpeedTable, b: SpeedTable): SpeedTable {
  if (!a.ids.length) return b;
  if (!b.ids.length) return a;
  const out = table(a.ids.length + b.ids.length);
  let i = 0;
  let j = 0;
  let n = 0;
  while (i < a.ids.length || j < b.ids.length) {
    const x = i < a.ids.length ? (a.ids[i] as number) : Number.POSITIVE_INFINITY;
    const y = j < b.ids.length ? (b.ids[j] as number) : Number.POSITIVE_INFINITY;
    if (x < y) copyRow(a, i++, out, n++);
    else if (y < x) copyRow(b, j++, out, n++);
    else {
      const second =
        !a.closed[i] && (b.closed[j] || (b.speedKph[j] as number) < (a.speedKph[i] as number));
      if (second) copyRow(b, j, out, n++);
      else copyRow(a, i, out, n++);
      i++;
      j++;
    }
  }
  return {
    ids: out.ids.subarray(0, n),
    speedKph: out.speedKph.subarray(0, n),
    freeFlowKph: out.freeFlowKph.subarray(0, n),
    closed: out.closed.subarray(0, n),
  };
}

/** The current speeds of every source, merged in the order the sources are registered in. */
export class SourceSpeeds {
  private readonly order: readonly string[];
  private readonly tables = new Map<string, SpeedTable>();

  constructor(order: readonly string[]) {
    this.order = order;
  }

  set(source: string, speeds: SpeedTable): void {
    this.tables.set(source, sortSpeeds(speeds));
  }

  delete(source: string): void {
    this.tables.delete(source);
  }

  clear(): void {
    this.tables.clear();
  }

  /** A successful poll may have found zero closures. That is still a snapshot. */
  missing(): string[] {
    return this.order.filter((id) => !this.tables.has(id));
  }

  merged(): SpeedTable {
    const tables: SpeedTable[] = [];
    for (const source of this.order) {
      const speeds = this.tables.get(source);
      if (speeds) tables.push(speeds);
    }
    return mergeSpeeds(tables);
  }
}
