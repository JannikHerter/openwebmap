import { createHash } from "node:crypto";
import { filesOf, linesOf } from "./reader.ts";
import { readItems, type Service } from "./service.ts";
import type { StreamWriter } from "./writer.ts";

/** What the traffic service sends per measurement (apps/traffic/src/archive-feed.ts). */
type Item = [id: string, kph: number, freeKph: number, ageS: number | null, road: Pieces];
type Pieces = Array<[roadClass: string | null, line: string]>;
type Shape = [id: string, road: Pieces];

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
 * The roads behind the ids, in a stream of their own: written before the first speed on them, and
 * again when they changed, once in the whole archive. An entry has all of the measurement's pieces
 * and counts for its speeds from `t` on (the same `t` as the speeds') until the next one. They are
 * what makes a speed mean something after the routing graph it was matched to is gone: a line on
 * the map, not an edge id.
 */
export interface ShapesLine {
  t: number;
  shapes: Shape[];
}

const digest = (road: Pieces) =>
  createHash("sha1").update(JSON.stringify(road)).digest("base64").slice(0, 12);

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
          for (const [id, road] of (line as ShapesLine).shapes) this.known.set(id, digest(road));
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
      line = await this.line(at, batches, now);
    } catch (e) {
      // broken off: the new rows and speeds so far are counted as written, and never will be
      this.speeds.end();
      throw e;
    }
    if (!(await this.speeds.append([line], now))) return false;
    this.since = at;
    return true;
  }

  private async line(at: number, batches: AsyncIterable<Item[]>, now: number): Promise<FlowLine> {
    const t = Math.round(at / 1000);
    const ids: string[] = [];
    const free: Array<[number, number]> = [];
    const next: number[] = new Array(this.last.length).fill(NONE);
    const ages: number[] = [];
    for await (const items of batches) {
      await this.recordRoads(t, items, now);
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
    }
    const v = next.map((kph, row) => kph - (this.last[row] as number));
    this.last = next;
    const age = ages.sort((a, b) => a - b)[ages.length >> 1];
    return {
      t,
      ...(age !== undefined && { age }),
      ...(ids.length && { ids }),
      v,
      ...(free.length && { free }),
    };
  }

  private async recordRoads(t: number, items: Item[], now: number): Promise<void> {
    const shapes: Shape[] = [];
    const digests: string[] = [];
    for (const [id, , , , road] of items) {
      const is = digest(road);
      if (this.known.get(id) === is) continue;
      shapes.push([id, road]);
      digests.push(is);
    }
    if (!shapes.length) return;
    const line: ShapesLine = { t, shapes };
    // (no speeds without their roads)
    if (!(await this.roads.append([line], now))) throw new Error("no room for the roads");
    shapes.forEach(([id], i) => {
      this.known.set(id, digests[i] as string);
    });
  }
}

/**
 * The speeds of a file's lines (`linesOf`), one after another. `rawKph` holds the recorded speeds
 * (NONE where nothing was measured). In `kph`, unusable speeds are NONE too. The arrays are reused.
 */
export async function* speedsOf(lines: AsyncIterable<unknown> | Iterable<unknown>) {
  const ids: string[] = [];
  const rawKph: number[] = [];
  const kph: number[] = [];
  const suspect = new Set<number>();
  const free: number[] = [];
  for await (const read of lines) {
    const line = read as FlowLine;
    for (const id of line.ids ?? []) {
      ids.push(id);
      rawKph.push(NONE);
      kph.push(NONE);
      free.push(0);
    }
    line.v.forEach((d, row) => {
      const speed = (rawKph[row] as number) + d;
      rawKph[row] = speed;
      // Some NDW lengths don't fit their travel times (#792). Even in a jam, when the
      // result looks plausible again, the same length still skews it.
      if (speed > 180 && ids[row]?.startsWith("ndw-traveltime:")) suspect.add(row);
      kph[row] = suspect.has(row) ? NONE : speed;
    });
    for (const [row, f] of line.free ?? []) free[row] = f;
    yield { t: line.t, ids, kph, rawKph, free };
  }
}
