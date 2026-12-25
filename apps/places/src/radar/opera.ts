import { promisify } from "node:util";
import { deflateRaw, inflate, inflateRaw } from "node:zlib";
import { feedOf, type OnDemand } from "../feeds.ts";
import { type Area, latitude, mercator } from "./area.ts";
import { NO_VALUE, type RainClasses, rainClass } from "./composite.ts";
import { breathe, Lane } from "./lane.ts";
import { parseTiff } from "./tiff.ts";

/**
 * EUMETNET OPERA's composite of Europe's weather radars (CC BY 4.0, "EUMETNET OPERA"): the rain
 * rate in 2 km cells every 15 minutes, out ~13 minutes after its time, a GeoTIFF of ~1.8 MB
 * named by its time. Measurements only, no nowcast. The store keeps a day.
 */
export const OPERA_STORE = "https://s3.r1.cloud.eumetsat.int/openradar-24h";
/** The grid: 1900 × 2200 cells of 2 km in OPERA's Lambert azimuthal equal-area projection. */
export const OPERA_COLS = 1900;
export const OPERA_ROWS = 2200;
const CELL_M = 2000;

const STEP_MS = 15 * 60_000;
/** A composite isn't asked for before this (none came sooner than 12 minutes after its time). */
const OUT_AFTER_MS = 11 * 60_000;
/** Until a frame's own composite is out, the one before it, at most this much older. */
const MAX_AGE_MS = 30 * 60_000;
/** A composite still missing after this won't come: the frame stays with the one before. */
const OVERDUE_MS = 45 * 60_000;
/** A missing or broken file is asked for again after this. */
const RETRY_MS = 2 * 60_000;
const REQUEST_TIMEOUT_MS = 60_000;
/** A file has 1.8 MB on a wet day in December; all of Europe wet fits. */
const MAX_BYTES = 12 * 1024 * 1024;
/** The frames of the last hour and the ones before that stand in for a late one. */
const MAX_KEPT = 8;

/** ".../2026/12/23/OPERA/COMP/OPERA@20261223T1200@0@RATE.tiff" */
export function operaUrl(time: number): string {
  const iso = new Date(time).toISOString();
  const day = iso.slice(0, 10);
  const stamp = `${day.replaceAll("-", "")}T${iso.slice(11, 13)}${iso.slice(14, 16)}`;
  return `${OPERA_STORE}/${day.replaceAll("-", "/")}/OPERA/COMP/OPERA@${stamp}@0@RATE.tiff`;
}

// Lambert azimuthal equal-area on WGS84, centre 55° N 10° E (the file's GeoDoubleParams; Snyder,
// "Map Projections: A Working Manual", eq. 24-17 to 24-20)
const DEG = Math.PI / 180;
const A = 6378137;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const ECC = Math.sqrt(E2);
const LAT0 = 55;
const LON0 = 10;
const FALSE_EAST = 1_950_000;
const FALSE_NORTH = -2_100_000;
const authalic = (sin: number) =>
  (1 - E2) * (sin / (1 - E2 * sin * sin) - Math.log((1 - ECC * sin) / (1 + ECC * sin)) / (2 * ECC));
const Q_POLE = authalic(1);
const R_Q = A * Math.sqrt(Q_POLE / 2);
const SIN0 = Math.sin(LAT0 * DEG);
const BETA0 = Math.asin(authalic(SIN0) / Q_POLE);
const SIN_B0 = Math.sin(BETA0);
const COS_B0 = Math.cos(BETA0);
const D = (A * Math.cos(LAT0 * DEG)) / Math.sqrt(1 - E2 * SIN0 * SIN0) / (R_Q * COS_B0);

/** A WGS84 point in the grid: cells east of its west edge, cells south of its north edge. */
export function wgs84ToOpera(lon: number, lat: number): [number, number] {
  const beta = Math.asin(authalic(Math.sin(lat * DEG)) / Q_POLE);
  const l = (lon - LON0) * DEG;
  const [sin, cos] = [Math.sin(beta), Math.cos(beta)];
  const b = R_Q * Math.sqrt(2 / (1 + SIN_B0 * sin + COS_B0 * cos * Math.cos(l)));
  const x = FALSE_EAST + b * D * cos * Math.sin(l);
  const y = FALSE_NORTH + (b / D) * (COS_B0 * sin - SIN_B0 * cos * Math.cos(l));
  return [x / CELL_M, -y / CELL_M];
}

const unzip = promisify(inflate);
const pack = promisify(deflateRaw) as (b: Uint8Array, o: { level: number }) => Promise<Buffer>;
const unpack = promisify(inflateRaw) as (
  b: Uint8Array,
  o: { maxOutputLength: number },
) => Promise<Buffer>;

const NO_DATA = -9_999_000;

/**
 * The colour class of every cell of a RATE file: −9999000 is no data (no radar sees the cell),
 * NaN is measured and dry. Tile by tile (2 MB each): inflated on zlib's threads, then ~3 ms of
 * work before other requests get their turn.
 */
export async function parseOpera(body: Uint8Array): Promise<RainClasses> {
  const tiff = parseTiff(body);
  const [lat, lon, east, north] = tiff.projection;
  if (
    tiff.width !== OPERA_COLS ||
    tiff.height !== OPERA_ROWS ||
    tiff.scale.some((s) => s !== CELL_M) ||
    !tiff.origin.every((o) => Math.abs(o) < CELL_M / 10) ||
    lat !== LAT0 ||
    lon !== LON0 ||
    east !== FALSE_EAST ||
    north !== FALSE_NORTH ||
    tiff.noData !== NO_DATA
  )
    throw new Error(
      `OPERA: unexpected grid ${tiff.width}×${tiff.height}, ${tiff.projection}, no data ${tiff.noData}`,
    );
  const { tileWidth, tileHeight, samples } = tiff;
  const across = Math.ceil(OPERA_COLS / tileWidth);
  const bytes = tileWidth * tileHeight * samples * 4;
  const out = new Uint8Array(OPERA_COLS * OPERA_ROWS).fill(NO_VALUE);
  for (const [i, tile] of tiff.tiles.entries()) {
    if (!tile) continue;
    const raw = (await unzip(tile, { maxOutputLength: bytes })) as Buffer;
    if (raw.length !== bytes) throw new Error("OPERA: a tile of the wrong size");
    const v =
      raw.byteOffset % 4 === 0
        ? new Float32Array(raw.buffer, raw.byteOffset, bytes / 4)
        : new Float32Array(new Uint8Array(raw).buffer);
    const x0 = (i % across) * tileWidth;
    const y0 = Math.floor(i / across) * tileHeight;
    const cols = Math.min(tileWidth, OPERA_COLS - x0);
    const rows = Math.min(tileHeight, OPERA_ROWS - y0);
    for (let y = 0; y < rows; y++) {
      let o = (y0 + y) * OPERA_COLS + x0;
      let p = y * tileWidth * samples;
      for (let x = 0; x < cols; x++, o++, p += samples) {
        const rate = v[p] as number;
        if (rate !== NO_DATA) out[o] = Number.isNaN(rate) ? 0 : rainClass(rate);
      }
    }
    await breathe();
  }
  return out;
}

/** The projection is worked out every so many pixels and is straight between (within ~30 m). */
const MESH = 16;
/** Rows sampled before other requests get their turn (~1 ms). */
const ROWS_AT_ONCE = 128;

/** The class of each pixel of an image: that of the cell its centre is in (NO_VALUE: outside). */
export async function sampleOpera(grid: RainClasses, area: Area): Promise<RainClasses> {
  const { width, height, bounds } = area;
  const [w, s, e, n] = bounds;
  const [top, bottom] = [mercator(n), mercator(s)];
  const nodes = Math.ceil(width / MESH) + 1;
  // the grid's coordinates at the mesh's nodes of a pixel row
  const line = (y: number): Float64Array => {
    const lat = latitude(top + ((y + 0.5) / height) * (bottom - top));
    const at = new Float64Array(nodes * 2);
    for (let k = 0; k < nodes; k++)
      at.set(wgs84ToOpera(w + ((k * MESH + 0.5) / width) * (e - w), lat), k * 2);
    return at;
  };
  const out = new Uint8Array(width * height).fill(NO_VALUE);
  let above = line(0);
  for (let y0 = 0; y0 < height; y0 += MESH) {
    const below = line(y0 + MESH);
    for (let y = y0; y < Math.min(y0 + MESH, height); y++) {
      const f = (y - y0) / MESH;
      const node = (i: number) =>
        (above[i] as number) + ((below[i] as number) - (above[i] as number)) * f;
      for (let k = 0; k + 1 < nodes; k++) {
        let c = node(k * 2);
        let r = node(k * 2 + 1);
        const dc = (node(k * 2 + 2) - c) / MESH;
        const dr = (node(k * 2 + 3) - r) / MESH;
        const end = Math.min((k + 1) * MESH, width);
        for (let x = k * MESH; x < end; x++, c += dc, r += dr)
          if (c >= 0 && c < OPERA_COLS && r >= 0 && r < OPERA_ROWS)
            out[y * width + x] = grid[Math.floor(r) * OPERA_COLS + Math.floor(c)] as number;
      }
    }
    above = below;
    if (y0 % ROWS_AT_ONCE === 0) await breathe();
  }
  return out;
}

/**
 * OPERA's rain for a frame, as the class of each pixel of an image (`pixels`; none: no composite
 * for that time). `complete`: a later request won't get a better one.
 */
export interface OperaPicture {
  pixels?: RainClasses;
  complete: boolean;
}

/**
 * OPERA's composites for the radar's measured frames, each downloaded once and only while
 * someone looks at the radar. Kept deflated (~0.2 MB instead of 4.2), and read one after the
 * other, so that a list of frames made at once holds one open grid and not ten.
 */
export class OperaRadar {
  private readonly feed = feedOf("radar-eu");
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;
  private readonly kept = new Map<number, Buffer | { failedAt: number; gap: boolean }>();
  private open: { time: number; grid: RainClasses } | undefined;
  private readonly inflight = new Map<number, Promise<"there" | "gap" | "error">>();
  private readonly lane = new Lane();

  constructor(userAgent: string, fetchImpl: typeof fetch = globalThis.fetch) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
  }

  onDemand(): OnDemand[] {
    const ask = async () => {
      const own = Math.floor(Date.now() / STEP_MS) * STEP_MS;
      for (let t = own; t >= own - MAX_AGE_MS; t -= STEP_MS)
        if ((await this.load(t)) === "there") return;
      throw new Error("no composite");
    };
    return [{ feed: this.feed, ask }];
  }

  /** Drops every grid (radar.ts: nobody has looked at the radar for a while). */
  clear(): void {
    this.kept.clear();
    this.open = undefined;
  }

  /**
   * The composite of the frame's quarter hour, or until that is out the newest one before it.
   * Never a newer one: rain would move backwards from there to the next frame.
   */
  async picture(time: number, area: Area): Promise<OperaPicture> {
    const own = Math.floor(time / STEP_MS) * STEP_MS;
    let failed = false;
    for (let t = own; t >= time - MAX_AGE_MS; t -= STEP_MS) {
      const state = await this.load(t);
      if (state === "error") failed = true;
      if (state !== "there") continue;
      const pixels = await this.sample(t, area);
      if (!pixels) continue;
      return { pixels, complete: t === own || (!failed && Date.now() - own > OVERDUE_MS) };
    }
    return { complete: !failed && Date.now() - own > OVERDUE_MS };
  }

  private load(t: number): Promise<"there" | "gap" | "error"> {
    const kept = this.kept.get(t);
    if (kept instanceof Uint8Array) return Promise.resolve("there");
    if (Date.now() - t < OUT_AFTER_MS) return Promise.resolve("gap");
    if (kept && Date.now() - kept.failedAt < RETRY_MS)
      return Promise.resolve(kept.gap ? "gap" : "error");
    let p = this.inflight.get(t);
    if (!p) {
      p = this.download(t).finally(() => this.inflight.delete(t));
      this.inflight.set(t, p);
    }
    return p;
  }

  private async download(t: number): Promise<"there" | "gap" | "error"> {
    try {
      const res = await this.fetchImpl(operaUrl(t), {
        headers: { "user-agent": this.userAgent },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.status === 404 || res.status === 403) {
        // late, or a gap: the one before stands in
        this.keep(t, { failedAt: Date.now(), gap: true });
        return "gap";
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (Number(res.headers.get("content-length")) > MAX_BYTES) throw new Error("file too big");
      const body = new Uint8Array(await res.arrayBuffer());
      if (body.byteLength > MAX_BYTES) throw new Error("file too big");
      await this.lane.run(async () => {
        const grid = await parseOpera(body);
        this.keep(t, await pack(grid, { level: 1 }));
        this.open = { time: t, grid };
      });
      this.feed.ok(1, { dataAt: t });
      return "there";
    } catch (err) {
      this.feed.fail(err);
      console.warn(`radar: OPERA ${new Date(t).toISOString()}: ${(err as Error).message}`);
      this.keep(t, { failedAt: Date.now(), gap: false });
      return "error";
    }
  }

  /** Undefined when the grid was dropped meanwhile. */
  private sample(t: number, area: Area): Promise<RainClasses | undefined> {
    return this.lane.run(async () => {
      if (this.open?.time !== t) {
        const kept = this.kept.get(t);
        if (!(kept instanceof Uint8Array)) return undefined;
        this.open = undefined;
        const grid = await unpack(kept, { maxOutputLength: OPERA_COLS * OPERA_ROWS });
        this.open = { time: t, grid };
      }
      return sampleOpera(this.open.grid, area);
    });
  }

  private keep(t: number, value: Buffer | { failedAt: number; gap: boolean }): void {
    this.kept.delete(t);
    this.kept.set(t, value);
    for (const k of this.kept.keys()) {
      if (this.kept.size <= MAX_KEPT) break;
      this.kept.delete(k);
    }
  }
}
