import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { WeatherMapField, WeatherMapResponse } from "@openwebmap/shared";
import { type Feed, feedOf, type OnDemand } from "../feeds.ts";
import { encodeIndexedAlphaPng } from "../png.ts";
import { type Area, type Bounds, latitude, mercator } from "../radar/area.ts";
import { breathe } from "../radar/lane.ts";
import { type GribField, readGrib } from "./grib.ts";

/**
 * Wind and temperature for the next five days as pictures of all of Europe, from DWD's model
 * ICON-EU (6.5 km, a run every six hours that reaches so far). Licence: CC BY 4.0, "Based on data
 * from Deutscher Wetterdienst". docs/data-sources/weather.md#wind-and-temperature-on-the-map
 *
 * An hour is made when someone looks at it, from one or two files of 1 MB each. The pictures are
 * kept on disk, so in memory there is little but the table that says which of the model's cells a
 * pixel shows (6 MB).
 */
export const ICON_EU = "https://opendata.dwd.de/weather/nwp/v1/m/icon-eu/p";

const HOUR = 3600_000;
/** The runs that reach five days ahead (those between them end after two). */
const RUN_EVERY_H = 6;
const LAST_H = 120;
/** From the fourth day on DWD has the temperature only every three hours. */
const STEP_H = 3;
const RUNS_TTL_MS = 10 * 60_000;
/** DWD keeps a run for a day. One older than this says nothing about the next days. */
const OLDEST_RUN_MS = 36 * HOUR;
/** After a failed download the same picture isn't tried again for this long. */
const FAILED_TTL_MS = 20_000;
/** The next hours are made ahead: who looks at one moves the slider on. */
const AHEAD = 8;
/** Hours made at once: most of the time goes into their downloads, each holds a few MB. */
const PARALLEL = 3;
const FETCH_TIMEOUT_MS = 20_000;
/** For a folder's listing: requests for pictures that are there wait for it, too. */
const LISTING_TIMEOUT_MS = 6_000;
/** A field is 1 MB. */
const MAX_BYTES = 8_000_000;

/** What ICON-EU covers, from Iceland to the Caucasus: its cells are 6.5 km, a pixel 3 to 6. */
const PIXEL = 1 / 16;
const BOUNDS: Bounds = [-25, 30, 50, 71.75];
export const AREA: Area = {
  width: (BOUNDS[2] - BOUNDS[0]) / PIXEL,
  height: Math.round((mercator(BOUNDS[3]) - mercator(BOUNDS[1])) / PIXEL),
  bounds: BOUNDS,
};
/** The direction's pixels are this many of the others wide. */
const COARSER = 4;
/** A pixel farther than this from every cell has no data (degrees). */
const REACH = 0.1;
export const NO_CELL = 0xffffffff;

const PARAMETER = {
  T_2M: "0.0.0",
  U_10M: "0.2.2",
  V_10M: "0.2.3",
  CLAT: "0.191.1",
  CLON: "0.191.2",
};
type Parameter = keyof typeof PARAMETER;
const FORECAST = ["T_2M", "U_10M", "V_10M"] as const;

/** Cold is blue and dark, warm red and dark: the two never look alike, also without red or green. */
const COLORS: WeatherMapResponse["colors"] = {
  temperature: [
    [-30, "#3f1d75"],
    [-20, "#3d4db3"],
    [-10, "#4a94d8"],
    [0, "#c3e4f2"],
    [10, "#f6eeb0"],
    [20, "#f8b64c"],
    [30, "#dc5230"],
    [40, "#7d1128"],
  ],
  wind: [
    // (0, 20, 40, 60, 80 and 120 km/h)
    [0, "#f1f6f2"],
    [20 / 3.6, "#a9d9c4"],
    [40 / 3.6, "#4ea6b5"],
    [60 / 3.6, "#3a6bb0"],
    [80 / 3.6, "#5a3a98"],
    [120 / 3.6, "#4d0b3a"],
  ],
};

/** The palette: a colour for each value `index - offset`, index 0 transparent. */
function paletteOf(colors: Array<[number, string]>, offset: number): Uint8Array {
  const channels = colors.map(([value, hex]) => ({
    value,
    rgb: [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)),
  }));
  const out = new Uint8Array(256 * 4);
  for (let index = 1; index < 256; index++) {
    const value = index - offset;
    const next = channels.findIndex((c) => c.value > value);
    const b = channels.at(next) as (typeof channels)[number];
    const a = next > 0 ? (channels[next - 1] as typeof b) : b;
    const share = a === b ? 0 : (value - a.value) / (b.value - a.value);
    for (let c = 0; c < 3; c++)
      out[index * 4 + c] = Math.round((a.rgb[c] ?? 0) * (1 - share) + (b.rgb[c] ?? 0) * share);
    out[index * 4 + 3] = 255;
  }
  return out;
}
const PALETTES: Record<WeatherMapField, Uint8Array> = {
  temperature: paletteOf(COLORS.temperature, 100),
  wind: paletteOf(COLORS.wind, 1),
  direction: paletteOf([[0, "#000000"]], 1),
};

export const isWeatherMapField = (field: string): field is WeatherMapField =>
  Object.hasOwn(PALETTES, field);

/** "2026-12-25T12:00" ↔ "2026122512", the start of an hour's id. */
const runId = (ms: number) => new Date(ms).toISOString().slice(0, 13).replace(/[-T]/g, "");
const runTime = (id: string) =>
  Date.parse(`${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T${id.slice(8, 10)}:00:00Z`);
const hourId = (run: number, ahead: number) => `${runId(run)}-${String(ahead).padStart(3, "0")}`;

/** The start times of the runs in a folder's listing that reach five days ahead, newest first. */
export function parseRuns(listing: string): number[] {
  const runs = [...listing.matchAll(/href="(\d{4}-\d\d-\d\dT\d\d)(?::|%3A)00\/"/g)]
    .map((m) => Date.parse(`${m[1]}:00:00Z`))
    .filter((t) => Number.isFinite(t) && new Date(t).getUTCHours() % RUN_EVERY_H === 0);
  return [...new Set(runs)].sort((a, b) => b - a);
}

const folderOf = (parameter: Parameter, run: number) =>
  `${ICON_EU}/${parameter}/r/${encodeURIComponent(new Date(run).toISOString().slice(0, 16))}/s/`;
const fileOf = (ahead: number) => `PT${String(ahead).padStart(3, "0")}H00M.grib2`;

/** For each pixel of `area` the nearest cell, NO_CELL where none is near. */
export async function nearestCells(
  { width, height, bounds }: Area,
  lat: Pick<GribField, "packed" | "base" | "step">,
  lon: Pick<GribField, "packed" | "base" | "step">,
): Promise<Uint32Array> {
  const [west, south, east, north] = bounds;
  const cells = lat.packed.length;
  const latOf = (c: number) => lat.base + (lat.packed[c] as number) * lat.step;
  const lonOf = (c: number) => lon.base + (lon.packed[c] as number) * lon.step;
  // the cells sorted into boxes of REACH, so that a pixel looks at a few of them only. The
  // boxes are around the area too: a cell just outside may be the nearest
  const columns = Math.ceil((east - west) / REACH) + 2;
  const rows = Math.ceil((north - south) / REACH) + 2;
  const boxOf = (c: number) => {
    const x = Math.floor((lonOf(c) - west) / REACH) + 1;
    const y = Math.floor((latOf(c) - south) / REACH) + 1;
    return x < 0 || y < 0 || x >= columns || y >= rows ? -1 : y * columns + x;
  };
  const starts = new Uint32Array(columns * rows + 1);
  for (let c = 0; c < cells; c++) {
    const box = boxOf(c);
    if (box >= 0) starts[box + 1] = (starts[box + 1] as number) + 1;
  }
  for (let b = 0; b < columns * rows; b++)
    starts[b + 1] = (starts[b + 1] as number) + (starts[b] as number);
  const sorted = new Uint32Array(starts[columns * rows] as number);
  const next = starts.slice();
  await breathe();
  for (let c = 0; c < cells; c++) {
    const box = boxOf(c);
    if (box >= 0) {
      const at = next[box] as number;
      sorted[at] = c;
      next[box] = at + 1;
    }
  }

  const out = new Uint32Array(width * height).fill(NO_CELL);
  const top = mercator(north);
  const pixelY = (top - mercator(south)) / height;
  const pixelX = (east - west) / width;
  for (let y = 0; y < height; y++) {
    if (y % 16 === 0) await breathe();
    const pixelLat = latitude(top - (y + 0.5) * pixelY);
    // a degree of longitude is shorter up there, so a box to each side isn't always enough
    const shrink = Math.cos((pixelLat * Math.PI) / 180);
    const sides = Math.ceil(1 / shrink);
    const row = Math.floor((pixelLat - south) / REACH) + 1;
    for (let x = 0; x < width; x++) {
      const pixelLon = west + (x + 0.5) * pixelX;
      const column = Math.floor((pixelLon - west) / REACH) + 1;
      let nearest = REACH ** 2;
      for (let r = Math.max(0, row - 1); r <= Math.min(rows - 1, row + 1); r++) {
        const from = starts[r * columns + Math.max(0, column - sides)] as number;
        const to = starts[r * columns + Math.min(columns - 1, column + sides) + 1] as number;
        for (let i = from; i < to; i++) {
          const c = sorted[i] as number;
          const dx = (lonOf(c) - pixelLon) * shrink;
          const dy = latOf(c) - pixelLat;
          const d = dx * dx + dy * dy;
          if (d < nearest) {
            nearest = d;
            out[y * width + x] = c;
          }
        }
      }
    }
  }
  return out;
}

const clamp = (v: number, from: number, to: number) => Math.max(from, Math.min(to, v));

/** The palette indices of a temperature field in K (`WeatherMapResponse`). */
export function temperatureIndex(kelvin: number): number {
  return clamp(Math.round(kelvin - 273.15) + 100, 1, 255);
}

/** … of the wind from its parts to the east and to the north in m/s. */
export function windIndex(u: number, v: number): number {
  return clamp(Math.round(Math.sqrt(u * u + v * v)) + 1, 1, 255);
}

/** … of where it comes from. */
export function directionIndex(u: number, v: number): number {
  const degrees = (Math.atan2(-u, -v) * 180) / Math.PI;
  return ((Math.round(degrees / 10) + 36) % 36) + 1;
}

/** Runs `each` for 0 to `count`, and lets other requests go first now and then. */
async function politely(count: number, atOnce: number, each: (i: number) => void): Promise<void> {
  for (let from = 0; from < count; from += atOnce) {
    for (let i = from; i < Math.min(count, from + atOnce); i++) each(i);
    await breathe();
  }
}

/** A palette index for each cell of the model. */
async function eachCell(field: GribField, indexOf: (cell: number) => number): Promise<Uint8Array> {
  const out = new Uint8Array(field.packed.length);
  await politely(out.length, 100_000, (c) => {
    out[c] = indexOf(c);
  });
  return out;
}

interface Pixels {
  width: number;
  height: number;
  indices: Uint8Array;
}

/** The area's pixels from the cells' indices, or one for each square of `side` pixels: its middle's. */
async function pixelsOf(table: Uint32Array, cells: Uint8Array, side = 1): Promise<Pixels> {
  const width = Math.ceil(AREA.width / side);
  const height = Math.ceil(AREA.height / side);
  const indices = new Uint8Array(width * height);
  const middle = side >> 1;
  await politely(height, Math.ceil(200 / side), (y) => {
    const row = Math.min(AREA.height - 1, y * side + middle) * AREA.width + middle;
    for (let x = 0; x < width; x++) {
      const cell = table[row + x * side] as number;
      indices[y * width + x] = cell === NO_CELL ? 0 : (cells[cell] as number);
    }
  });
  return { width, height, indices };
}

type Kind = "temperature" | "wind";

interface Job {
  promise: Promise<void>;
  run: () => Promise<void>;
  /** Someone waits for it: before those that are made ahead. */
  wanted: boolean;
  started: boolean;
}

/** A job that begins when `run` is called, and the promise of its end. `run` itself never fails. */
function later(job: () => Promise<void>): Pick<Job, "promise" | "run"> {
  let begin = () => {};
  const promise = new Promise<void>((resolve) => {
    begin = resolve;
  }).then(job);
  const run = () => {
    begin();
    return promise.catch(() => {});
  };
  return { promise, run };
}

export class WeatherMap {
  private readonly feed = feedOf("weather-map");
  private readonly dir: string;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  /** The newest complete run, and when we looked. */
  private newest: { run: number; at: number } | undefined;
  private looking: Promise<number> | undefined;
  /** Which cell each pixel shows, for the model's grid of that name. */
  private cells: { grid: string; table: Promise<Uint32Array> } | undefined;
  private readonly jobs = new Map<string, Job>();
  private active = 0;
  private readonly failed = new Map<string, number>();

  constructor(dir: string, userAgent: string, fetchImpl: typeof fetch = globalThis.fetch) {
    this.dir = dir;
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
  }

  feeds(): Feed[] {
    return [this.feed];
  }

  onDemand(): OnDemand[] {
    return [{ feed: this.feed, ask: () => this.run() }];
  }

  /** The hours ahead, the first the one nearest to now. */
  async hours(now = Date.now()): Promise<WeatherMapResponse> {
    const run = await this.run(now);
    const hours: WeatherMapResponse["hours"] = [];
    for (let ahead = 0; ahead <= LAST_H; ahead += STEP_H) {
      const time = run + ahead * HOUR;
      if (time > now - (STEP_H / 2) * HOUR)
        hours.push({ id: hourId(run, ahead), time: new Date(time).toISOString() });
    }
    return { run: new Date(run).toISOString(), hours, bounds: AREA.bounds, colors: COLORS };
  }

  /** An hour's picture; undefined when there is no such hour (any more). */
  async picture(id: string, field: WeatherMapField, now = Date.now()): Promise<Buffer | undefined> {
    const run = runTime(id);
    const ahead = Number(id.slice(11));
    if (!Number.isFinite(run) || ahead % STEP_H !== 0 || ahead > LAST_H) return undefined;
    // the newest run's, and the one's before it, for a map opened a while ago
    const newest = await this.run(now);
    if (run !== newest && run !== newest - RUN_EVERY_H * HOUR) return undefined;
    const kind = field === "temperature" ? field : "wind";
    const file = this.fileOf(id, field);
    let png = await readFile(file).catch(() => undefined);
    if (!png) {
      await this.make(id, kind, true);
      png = await readFile(file);
    }
    if (run === newest) void this.makeAhead(run, ahead, kind);
    return png;
  }

  private fileOf(id: string, field: WeatherMapField): string {
    return join(this.dir, `${id}-${field}.png`);
  }

  private async makeAhead(run: number, from: number, kind: Kind): Promise<void> {
    const there = new Set(await readdir(this.dir).catch(() => [] as string[]));
    for (let i = 1; i <= AHEAD; i++) {
      const ahead = from + i * STEP_H;
      const id = hourId(run, ahead);
      if (ahead <= LAST_H && !there.has(`${id}-${kind}.png`))
        // (a failure is in the feed's status, and in the log)
        this.make(id, kind, false).catch(() => {});
    }
  }

  /** The newest run all of whose files are there. An older one we know beats none. */
  private async run(now = Date.now()): Promise<number> {
    const known = this.newest;
    if (known && now - known.at < RUNS_TTL_MS) return known.run;
    this.looking ??= this.newestRun(known?.run, now).finally(() => {
      this.looking = undefined;
    });
    try {
      return await this.looking;
    } catch (err) {
      if (!known || now - known.run > OLDEST_RUN_MS) throw err;
      // (not asked again by every request while DWD's server is down)
      this.newest = { run: known.run, at: now };
      return known.run;
    }
  }

  private newestRun(known: number | undefined, now: number): Promise<number> {
    return this.feed.watch(async () => {
      const listed = parseRuns(await this.text(`${ICON_EU}/V_10M/r/`));
      for (const run of listed) {
        if (run !== known && !(await this.complete(run))) continue;
        this.newest = { run, at: now };
        this.feed.ok(LAST_H / STEP_H + 1, { dataAt: run });
        if (run !== known) await this.forget(run);
        return run;
      }
      throw new Error("ICON-EU: no complete run");
    });
  }

  /** DWD adds a run's hours as the model computes them, for half an hour. */
  private async complete(run: number): Promise<boolean> {
    const folders = await Promise.all(
      FORECAST.map((p) =>
        this.text(folderOf(p, run)).catch((err: Error) => {
          // (a parameter's first file isn't there yet)
          if (err.message.endsWith("HTTP 404")) return "";
          throw err;
        }),
      ),
    );
    return folders.every((listing) => listing.includes(`"${fileOf(LAST_H)}"`));
  }

  /** Deletes the pictures of runs nobody can ask for any more. */
  private async forget(newest: number): Promise<void> {
    const keep = [runId(newest), runId(newest - RUN_EVERY_H * HOUR)];
    for (const name of await readdir(this.dir).catch(() => [] as string[]))
      if (!keep.includes(name.slice(0, 10))) await rm(join(this.dir, name), { force: true });
  }

  private async download(url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<Response> {
    const res = await this.fetchImpl(url, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`ICON-EU ${url.slice(ICON_EU.length)}: HTTP ${res.status}`);
    return res;
  }

  private async text(url: string): Promise<string> {
    return (await this.download(url, LISTING_TIMEOUT_MS)).text();
  }

  /** A run's file, only if it holds what its name says. */
  private async field(parameter: Parameter, run: number, ahead: number): Promise<GribField> {
    const res = await this.download(folderOf(parameter, run) + fileOf(ahead));
    if (Number(res.headers.get("content-length")) > MAX_BYTES) {
      await res.body?.cancel();
      throw new Error(`ICON-EU ${parameter}: too large`);
    }
    const body = new Uint8Array(await res.arrayBuffer());
    await breathe();
    const field = readGrib(body);
    if (
      field.parameter !== PARAMETER[parameter] ||
      field.run !== run ||
      field.aheadMinutes !== ahead * 60
    )
      throw new Error(`ICON-EU ${parameter}: another field than its name says`);
    return field;
  }

  /** Made once, as long as DWD keeps the model's grid. */
  private tableOf({ grid, run }: GribField): Promise<Uint32Array> {
    if (this.cells?.grid === grid) return this.cells.table;
    const make = async () => {
      const lat = await this.field("CLAT", run, 0);
      const lon = await this.field("CLON", run, 0);
      if (lat.grid !== grid || lon.grid !== grid)
        throw new Error("ICON-EU: coordinates of another grid");
      return nearestCells(AREA, lat, lon);
    };
    const cells = { grid, table: make() };
    this.cells = cells;
    cells.table.catch(() => {
      if (this.cells === cells) this.cells = undefined;
    });
    return cells.table;
  }

  /** Has the pictures of an hour made: first those someone waits for. */
  private make(id: string, kind: Kind, wanted: boolean): Promise<void> {
    const key = `${id}-${kind}`;
    const queued = this.jobs.get(key);
    if (queued) {
      queued.wanted ||= wanted;
      if (wanted) {
        // (asked for last)
        this.jobs.delete(key);
        this.jobs.set(key, queued);
      }
      this.start();
      return queued.promise;
    }
    if (Date.now() - (this.failed.get(key) ?? 0) < FAILED_TTL_MS)
      return Promise.reject(new Error(`ICON-EU ${key}: failed a moment ago`));
    const { promise, run } = later(async () => {
      try {
        await this.draw(id, kind);
        this.failed.delete(key);
      } catch (err) {
        if (this.failed.size > 200) this.failed.clear();
        this.failed.set(key, Date.now());
        this.feed.fail(err);
        console.warn(`${new Date().toISOString()} weather map ${key}: ${(err as Error).message}`);
        throw err;
      }
    });
    this.jobs.set(key, { promise, run, wanted, started: false });
    this.start();
    return promise;
  }

  /**
   * Starts what fits. The last place is only for hours someone waits for, of those the one asked
   * for last goes first: a slider that is dragged asks for every hour on its way.
   */
  private start(): void {
    const waiting = [...this.jobs].filter(([, j]) => !j.started);
    for (const [key, job] of [
      ...waiting.filter(([, j]) => j.wanted).reverse(),
      ...waiting.filter(([, j]) => !j.wanted),
    ]) {
      if (this.active >= (job.wanted ? PARALLEL : PARALLEL - 1)) return;
      this.active++;
      job.started = true;
      void job.run().then(() => {
        this.active--;
        this.jobs.delete(key);
        this.start();
      });
    }
  }

  private async draw(id: string, kind: Kind): Promise<void> {
    const run = runTime(id);
    const ahead = Number(id.slice(11));
    if (kind === "temperature") {
      const t = await this.field("T_2M", run, ahead);
      const table = await this.tableOf(t);
      const kelvin = (c: number) => t.base + (t.packed[c] as number) * t.step;
      const cells = await eachCell(t, (c) => temperatureIndex(kelvin(c)));
      await this.keep(id, kind, await pixelsOf(table, cells));
      return;
    }
    const [u, v] = await Promise.all([
      this.field("U_10M", run, ahead),
      this.field("V_10M", run, ahead),
    ]);
    if (v.grid !== u.grid) throw new Error("ICON-EU: the wind's two parts are on different grids");
    const table = await this.tableOf(u);
    const east = (c: number) => u.base + (u.packed[c] as number) * u.step;
    const north = (c: number) => v.base + (v.packed[c] as number) * v.step;
    const from = await eachCell(u, (c) => directionIndex(east(c), north(c)));
    await this.keep(id, "direction", await pixelsOf(table, from, COARSER));
    // (last: it is what tells that the hour is done)
    const speed = await eachCell(u, (c) => windIndex(east(c), north(c)));
    await this.keep(id, "wind", await pixelsOf(table, speed));
  }

  private async keep(id: string, field: WeatherMapField, { width, height, indices }: Pixels) {
    const png = await encodeIndexedAlphaPng(width, height, PALETTES[field], indices);
    await mkdir(this.dir, { recursive: true });
    const file = this.fileOf(id, field);
    // (never half a file: it would be sent for as long as the run counts)
    await writeFile(`${file}.new`, png);
    await rename(`${file}.new`, file);
  }
}
