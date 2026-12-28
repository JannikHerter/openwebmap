import { feedOf, type OnDemand } from "../feeds.ts";
import { type Area, latitude, mercator } from "./area.ts";
import { NO_VALUE, type RainClasses } from "./composite.ts";
import { COLS, dpcStamp, parseDpc, ROWS } from "./dpc-tiff.ts";
import { breathe, Lane } from "./lane.ts";
import { wgs84ToDpc } from "./projections.ts";

const DOWNLOAD = "https://radar-api.protezionecivile.it/downloadProduct";
const BUCKET = "s3-prod-dpc-radar";
const STORE = `https://${BUCKET}.s3.eu-south-1.amazonaws.com`;
const STEP = 5 * 60_000;
// Observed production delay ~7 minutes. Ask only for a product that should be out.
const DELAY = 8 * 60_000;
const OVERDUE = 45 * 60_000;

class Missing extends Error {}
type Entry = { grid: RainClasses } | { failedAt: number; missing: boolean };

/** Only draw echoes in OPERA gaps. Zeros cannot tell us whether a site was operating. */
export async function fillDpc(area: Area, pixels: RainClasses, grid: RainClasses) {
  const {
    width,
    height,
    bounds: [w, s, e, n],
  } = area;
  const top = mercator(n);
  const bottom = mercator(s);
  for (let y = 0; y < height; y++) {
    const lat = latitude(top + ((y + 0.5) / height) * (bottom - top));
    if (lat < 34 || lat > 48) continue;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (pixels[i] !== NO_VALUE) continue;
      const lon = w + ((x + 0.5) / width) * (e - w);
      if (lon < 4 || lon > 21) continue;
      const [col, row] = wgs84ToDpc(lon, lat);
      if (col < 0 || col >= COLS || row < 0 || row >= ROWS) continue;
      const value = grid[Math.floor(row) * COLS + Math.floor(col)] as number;
      if (value > 0 && value !== NO_VALUE) pixels[i] = value;
    }
    if (y % 32 === 0) await breathe();
  }
}

async function bytes(res: Response, limit: number): Promise<Buffer> {
  if (!res.ok || !res.body) throw new Error(`Radar-DPC: HTTP ${res.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > limit) throw new Error("Radar-DPC: response too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Italy's SRI radar/gauge estimates (CC BY-SA 4.0). One request pair at a time. */
export class DpcRadar {
  private readonly feed = feedOf("radar-it");
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;
  private readonly lane = new Lane();
  private readonly kept = new Map<number, Entry>();

  constructor(userAgent: string, fetchImpl: typeof fetch = globalThis.fetch) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
  }

  onDemand(): OnDemand[] {
    return [{ feed: this.feed, ask: () => this.picture(Math.floor(Date.now() / STEP) * STEP) }];
  }

  clear() {
    this.kept.clear();
  }

  async picture(time: number) {
    const latest = Math.floor((Date.now() - DELAY) / STEP) * STEP;
    let complete = Date.now() - time > OVERDUE;
    let outage = false;
    // The latest file can still be in production. On an outage only use cached alternatives.
    for (
      let t = Math.min(time, latest);
      t >= time - 2 * STEP && Date.now() - t <= 2 * 3600_000;
      t -= STEP
    ) {
      const result = this.cached(t) ?? (outage ? undefined : await this.load(t));
      if (result && "grid" in result)
        return { grid: result.grid, complete: t === time || complete };
      if (!result?.missing) {
        outage = true;
        complete = false;
      }
    }
    return { grid: undefined, complete };
  }

  private cached(t: number): Entry | undefined {
    const entry = this.kept.get(t);
    if (entry && ("grid" in entry || Date.now() - entry.failedAt < STEP)) return entry;
    return undefined;
  }

  private load(t: number): Promise<Entry> {
    return this.lane.run(async () => {
      // Another frame waiting for the same slot may have fetched it in the meantime.
      let entry = this.cached(t);
      if (entry) return entry;
      try {
        const grid = await this.download(t);
        this.feed.ok(1, { dataAt: t });
        entry = { grid };
      } catch (err) {
        // JSON parse errors can quote part of the signed URL in the public feed status.
        this.feed.fail(err instanceof SyntaxError ? new Error("Radar-DPC: bad response") : err);
        entry = { failedAt: Date.now(), missing: err instanceof Missing };
      }
      // Eight grids at 1.68 MB each, dropped on idle along with OPERA's.
      this.kept.set(t, entry);
      for (const k of this.kept.keys()) {
        if (this.kept.size <= 8) break;
        this.kept.delete(k);
      }
      return entry;
    });
  }

  private async download(time: number) {
    const signal = AbortSignal.timeout(15_000);
    const headers = { "user-agent": this.userAgent };
    const res = await this.fetchImpl(DOWNLOAD, {
      method: "POST",
      signal,
      redirect: "error",
      headers: { ...headers, origin: "https://openwebmap.org", "content-type": "application/json" },
      body: JSON.stringify({ productType: "SRI", productDate: time }),
    });
    if (res.status === 404) {
      await res.body?.cancel();
      throw new Missing("Radar-DPC: no SRI file");
    }
    const data = JSON.parse((await bytes(res, 16384)).toString());
    const key = `SRI/${dpcStamp(time)}.tif`;
    // A short-lived signed URL: only fetch the exact expected object, never log the query.
    if (
      data?.bucket !== BUCKET ||
      data.key !== key ||
      typeof data.url !== "string" ||
      !data.url.startsWith(`${STORE}/${key}?`)
    )
      throw new Error("Radar-DPC: unexpected download link");
    const file = await this.fetchImpl(data.url, { headers, signal, redirect: "error" });
    return parseDpc(await bytes(file, 8 * 1024 * 1024), time);
  }
}
