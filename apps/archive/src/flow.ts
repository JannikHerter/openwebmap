import { createHash } from "node:crypto";
import { filesOf, linesOf } from "./reader.ts";
import { readItems, type Service } from "./service.ts";
import type { StreamWriter } from "./writer.ts";

/** What the traffic service sends per measurement (apps/traffic/src/archive-feed.ts). */
type Item = [id: string, kph: number, freeKph: number, ageS: number | null];
type Shape = [id: string, pieces: Array<[roadClass: string | null, line: string]>];

/** No measurement in this round. (0 is a speed: a standing queue.) */
export const NONE = -1;

/**
 * A line of a `flow` file. Rows are numbered from 0 in the order their ids come, `v` has the
 * change of every row's speed since the line before (a row starts at NONE, and goes back to it
 * when it isn't measured), `free` the rows whose free-flow speed changed.
 */
export interface FlowLine {
  /** Unix time (s) of the poll. */
  t: number;
  /** How old the measurements were, in seconds (their median). */
  age?: number;
  ids?: string[];
  v: number[];
  free?: Array<[row: number, kph: number]>;
}

/**
 * The roads behind the ids, in a stream of their own: written when they are new or changed, once
 * in the whole archive. An entry has all of the measurement's pieces and replaces the one before. They are what makes a speed mean something after the routing graph it
 * was matched to is gone: a line on the map, not an edge id.
 */
export interface ShapesLine {
  t: number;
  shapes: Shape[];
}

/** They are fetched this often: the roads of a source change with a new routing graph. */
const SHAPES_EVERY_MS = 6 * 3600_000;

const digest = ([, pieces]: Shape) =>
  createHash("sha1").update(JSON.stringify(pieces)).digest("base64").slice(0, 12);

export class FlowRecorder {
  private readonly traffic: Service;
  private readonly source: string;
  private readonly speeds: StreamWriter;
  private readonly roads: StreamWriter;
  private rows = new Map<string, number>();
  private last: number[] = [];
  private free: number[] = [];
  private since = 0;
  private readonly known = new Map<string, string>();
  private shapesAt = Number.NEGATIVE_INFINITY;

  constructor(traffic: Service, source: string, speeds: StreamWriter, roads: StreamWriter) {
    this.traffic = traffic;
    this.source = source;
    this.speeds = speeds;
    this.roads = roads;
  }

  /** Reads which roads the archive has (their files in `dir`): they aren't written again. */
  async init(dir: string): Promise<void> {
    for (const file of await filesOf(dir))
      try {
        for await (const line of linesOf(file))
          for (const shape of (line as ShapesLine).shapes) this.known.set(shape[0], digest(shape));
      } catch (e) {
        // (what it had is written again)
        console.warn(`${file} is damaged: ${(e as Error).message}`);
      }
  }

  /** One round. True: something was recorded. */
  async record(now: number): Promise<boolean> {
    const res = await this.traffic.get(`/internal/archive/flow/${this.source}?since=${this.since}`);
    if (!res) return false;
    const { at, batches } = await readItems<Item>(res);
    if (this.speeds.begins(now)) {
      this.rows = new Map();
      this.last = [];
      this.free = [];
    }
    let line: FlowLine;
    try {
      line = await this.line(at, batches);
    } catch (e) {
      // broken off: the new rows and speeds so far are counted as written, and never will be
      this.speeds.end();
      throw e;
    }
    if (!(await this.speeds.append([line], now))) return false;
    this.since = at;
    if (now - this.shapesAt >= SHAPES_EVERY_MS) await this.recordShapes(now);
    return true;
  }

  private async line(at: number, batches: AsyncIterable<Item[]>): Promise<FlowLine> {
    const ids: string[] = [];
    const free: Array<[number, number]> = [];
    const next: number[] = new Array(this.last.length).fill(NONE);
    const ages: number[] = [];
    for await (const items of batches)
      for (const [id, kph, freeKph, ageS] of items) {
        let row = this.rows.get(id);
        if (row === undefined) {
          row = this.rows.size;
          this.rows.set(id, row);
          this.last.push(NONE);
          this.free.push(0);
          ids.push(id);
        }
        next[row] = kph;
        if (this.free[row] !== freeKph) {
          this.free[row] = freeKph;
          free.push([row, freeKph]);
        }
        if (ageS !== null) ages.push(ageS);
      }
    const v = next.map((kph, row) => kph - (this.last[row] as number));
    this.last = next;
    const age = ages.sort((a, b) => a - b)[ages.length >> 1];
    return {
      t: Math.round(at / 1000),
      ...(age !== undefined && { age }),
      ...(ids.length && { ids }),
      v,
      ...(free.length && { free }),
    };
  }

  private async recordShapes(now: number): Promise<void> {
    const res = await this.traffic.get(`/internal/archive/shapes/${this.source}`);
    if (!res) return;
    const { at, batches } = await readItems<Shape>(res);
    for await (const items of batches) {
      const shapes = items.filter((s) => this.known.get(s[0]) !== digest(s));
      if (!shapes.length) continue;
      const line: ShapesLine = { t: Math.round(at / 1000), shapes };
      if (!(await this.roads.append([line], now))) return;
      for (const s of shapes) this.known.set(s[0], digest(s));
    }
    this.shapesAt = now;
  }
}

/** The speeds of a file's lines, one after another: `kph[row]`, NONE where nothing was measured. */
export function* speedsOf(lines: Iterable<FlowLine>) {
  const ids: string[] = [];
  const kph: number[] = [];
  const free: number[] = [];
  for (const line of lines) {
    for (const id of line.ids ?? []) {
      ids.push(id);
      kph.push(NONE);
      free.push(0);
    }
    line.v.forEach((d, row) => {
      kph[row] = (kph[row] as number) + d;
    });
    for (const [row, f] of line.free ?? []) free[row] = f;
    yield { t: line.t, ids, kph, free };
  }
}
