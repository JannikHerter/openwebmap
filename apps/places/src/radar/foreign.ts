import type { ForeignLayers } from "./composite.ts";
import {
  NOWCAST_MAX_OFFSET,
  NOWCAST_META,
  nowcastUrl,
  parseNowcast,
  parseNowcastRef,
} from "./geosphere.ts";
import { parseRzc, rzcUrl } from "./meteoswiss.ts";

const STEP_MS = 15 * 60_000;
const RZC_STEP_MS = 5 * 60_000;
/** GeoSphere's newest run is asked for again after this (a run every 15 min). */
const META_TTL_MS = 5 * 60_000;
/** Decoded grids kept: a frame list's measured frames (MeteoSwiss), a run and its past steps. */
const MAX_RZC = 8;
const MAX_STEPS = 24;
/** A missing file (not yet published, or a gap) is asked again after this. */
const RETRY_MS = 2 * 60_000;

/** The national layers of a frame, and whether all sources answered (else ask again soon). */
export interface ForeignResult extends ForeignLayers {
  complete: boolean;
}

/**
 * MeteoSwiss's radar and GeoSphere's nowcast for the radar frames (radar.ts draws them into
 * DWD's images where DWD has no data or the country's own is better). Only asked for while
 * someone looks at the radar (the frames are made then), each file once.
 */
export class ForeignRadar {
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;
  private readonly rzc = new Map<number, Float32Array | { failedAt: number }>();
  /** Valid time → the step and the run it is from (a newer run replaces a forecast step). */
  private readonly steps = new Map<number, { run: number; grid: Float32Array }>();
  private readonly failedSteps = new Map<number, number>();
  private meta: { at: number; ref: number } | undefined;
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(userAgent: string, fetchImpl: typeof fetch = globalThis.fetch) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
  }

  /** A frame's layers: measured frames get MeteoSwiss, all get GeoSphere's step for the time. */
  async layers(time: number, forecast: boolean): Promise<ForeignResult> {
    const [ch, at] = await Promise.all([
      forecast ? Promise.resolve(undefined) : this.swiss(time),
      this.austria(time),
    ]);
    // (no GeoSphere run for an old frame is no failure: there won't be one later either)
    const out: ForeignResult = { complete: (forecast || ch !== undefined) && at !== undefined };
    if (ch) out.ch = ch;
    if (at) out.at = at;
    return out;
  }

  private once<T>(key: string, run: () => Promise<T>): Promise<T> {
    let p = this.inflight.get(key) as Promise<T> | undefined;
    if (!p) {
      p = run().finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  private async get(url: string): Promise<Uint8Array | undefined> {
    const res = await this.fetchImpl(url, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** MeteoSwiss's file of the frame's 5 minutes (a frame between two: the one before). */
  private async swiss(time: number): Promise<Float32Array | undefined> {
    const t = Math.floor(time / RZC_STEP_MS) * RZC_STEP_MS;
    const cached = this.rzc.get(t);
    if (cached instanceof Float32Array) return cached;
    if (cached && Date.now() - cached.failedAt < RETRY_MS) return undefined;
    return this.once(`rzc:${t}`, async () => {
      try {
        const body = await this.get(rzcUrl(t));
        if (!body) throw new Error("not published (yet)");
        const grid = parseRzc(body);
        this.keep(this.rzc, t, grid, MAX_RZC);
        return grid;
      } catch (err) {
        console.warn(`radar: MeteoSwiss ${new Date(t).toISOString()}: ${(err as Error).message}`);
        this.rzc.set(t, { failedAt: Date.now() });
        return undefined;
      }
    });
  }

  private keep<V>(map: Map<number, V>, key: number, value: V, max: number): void {
    map.delete(key);
    map.set(key, value);
    for (const k of map.keys()) {
      if (map.size <= max) break;
      map.delete(k);
    }
  }

  private async newestRun(): Promise<number> {
    if (this.meta && Date.now() - this.meta.at < META_TTL_MS) return this.meta.ref;
    return this.once("meta", async () => {
      const res = await this.fetchImpl(NOWCAST_META, {
        headers: { "user-agent": this.userAgent },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`metadata: HTTP ${res.status}`);
      const ref = parseNowcastRef((await res.json()) as { last_forecast_reftime?: string });
      if (ref === undefined) throw new Error("metadata without a run time");
      this.meta = { at: Date.now(), ref };
      return ref;
    });
  }

  /**
   * GeoSphere's step valid at the frame's quarter hour: from the newest run (all its steps in
   * one request, ~1.1 MB) for its own times, else the first step of the older run that started
   * 15 minutes before (one step, ~0.7 MB). `null` for a time older than the runs the API keeps
   * (the oldest frames of the last hour), `undefined` when the request failed.
   */
  private async austria(time: number): Promise<Float32Array | null | undefined> {
    const t = Math.ceil(time / STEP_MS) * STEP_MS;
    const failed = this.failedSteps.get(t);
    if (failed && Date.now() - failed < RETRY_MS) return undefined;
    try {
      const newest = await this.newestRun();
      // a run's first step is valid 15 minutes after its start
      const run = t >= newest + STEP_MS ? newest : t - STEP_MS;
      const cached = this.steps.get(t);
      if (cached?.run === run) return cached.grid;
      const offset = Math.round((newest - run) / STEP_MS);
      if (offset > NOWCAST_MAX_OFFSET) return null;
      const steps = await this.once(`nowcast:${run}:${offset ? t : "all"}`, async () => {
        const body = await this.get(nowcastUrl(offset, offset ? t : undefined));
        if (!body) throw new Error("no such run");
        return parseNowcast(body);
      });
      for (const [k, grid] of steps) this.keep(this.steps, k, { run, grid }, MAX_STEPS);
      const step = steps.get(t);
      if (!step) throw new Error(`no step for ${new Date(t).toISOString()}`);
      return step;
    } catch (err) {
      console.warn(`radar: GeoSphere ${new Date(t).toISOString()}: ${(err as Error).message}`);
      this.failedSteps.set(t, Date.now());
      return undefined;
    }
  }
}
