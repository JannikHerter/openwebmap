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
/** A run's steps reach ~3 hours ahead (the API stops at its last one). */
const RUN_LENGTH_MS = 3 * 60 * 60_000;
const RZC_STEP_MS = 5 * 60_000;
/** GeoSphere's newest run is asked for again after this (a run every 15 min). */
const META_TTL_MS = 5 * 60_000;
/**
 * Decoded grids kept (1.8 MB a Swiss one, 1.2 MB an Austrian step): only for making frames,
 * which radar.ts keeps once made. A run's 13 steps and the analyses of the past hour.
 */
const MAX_RZC = 4;
const MAX_STEPS = 18;
/**
 * Generous: frames don't wait for it (radar.ts gives the national products a few seconds, then
 * makes the frame again once they are there), and GeoSphere took 47 s on 2026-12-11.
 */
const REQUEST_TIMEOUT_MS = 60_000;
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
    // a measured frame newer than GeoSphere's newest run: the run's step for its time is a
    // forecast, only for where DWD measured nothing (made again once the analysis is out)
    const early = !forecast && at?.analysis === false;
    // (no GeoSphere run for an old frame is no failure: there won't be one later either)
    const out: ForeignResult = {
      complete: (forecast || ch !== undefined) && at !== undefined && !early,
    };
    if (ch) out.ch = ch;
    if (at) out.at = at.grid;
    if (early) out.atGapsOnly = true;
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
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // a missing file: 404, or 403 from data.geo.admin.ch's storage
    if (res.status === 404 || res.status === 403) return undefined;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /**
   * MeteoSwiss's file of the frame's 5 minutes (a frame between two: the one before), else the
   * one 5 minutes before or after: the composite has gaps (2026-12-11 17:00–17:35: 17:05, 17:15
   * and 17:20 missing), and frames are on quarter hours.
   */
  private async swiss(time: number): Promise<Float32Array | undefined> {
    const t = Math.floor(time / RZC_STEP_MS) * RZC_STEP_MS;
    for (const c of [t, t - RZC_STEP_MS, t + RZC_STEP_MS]) {
      if (c > Date.now()) continue;
      const grid = await this.swissAt(c);
      if (grid) return grid;
    }
    return undefined;
  }

  private async swissAt(t: number): Promise<Float32Array | undefined> {
    const cached = this.rzc.get(t);
    if (cached instanceof Float32Array) return cached;
    if (cached && Date.now() - cached.failedAt < RETRY_MS) return undefined;
    return this.once(`rzc:${t}`, async () => {
      try {
        const body = await this.get(rzcUrl(t));
        if (!body) {
          // a gap or not published yet: no warning, the neighbours are tried
          this.keep(this.rzc, t, { failedAt: Date.now() }, MAX_RZC);
          return undefined;
        }
        const grid = parseRzc(body);
        this.keep(this.rzc, t, grid, MAX_RZC);
        return grid;
      } catch (err) {
        console.warn(`radar: MeteoSwiss ${new Date(t).toISOString()}: ${(err as Error).message}`);
        this.keep(this.rzc, t, { failedAt: Date.now() }, MAX_RZC);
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
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`metadata: HTTP ${res.status}`);
      const ref = parseNowcastRef((await res.json()) as { last_forecast_reftime?: string });
      if (ref === undefined) throw new Error("metadata without a run time");
      this.meta = { at: Date.now(), ref };
      return ref;
    });
  }

  /**
   * GeoSphere's step valid at the frame's quarter hour: a later time from the newest run (all
   * its steps in one request, ~1.3 MB), an earlier one the analysis of the run of that time
   * (one step, ~0.7 MB). `analysis`: the step is a run's analysis (measured), not a forecast.
   * `null` for a time older than the runs the API keeps (more than 75 minutes before the
   * newest), `undefined` when the request failed.
   */
  private async austria(
    time: number,
  ): Promise<{ grid: Float32Array; analysis: boolean } | null | undefined> {
    const t = Math.ceil(time / STEP_MS) * STEP_MS;
    try {
      for (let attempt = 0; ; attempt++) {
        const newest = await this.newestRun();
        const run = t > newest ? newest : t;
        const analysis = run === t;
        const cached = this.steps.get(t);
        if (cached?.run === run) return { grid: cached.grid, analysis };
        const failed = this.failedSteps.get(t);
        if (failed && Date.now() - failed < RETRY_MS) return undefined;
        const offset = Math.round((newest - run) / STEP_MS);
        if (offset > NOWCAST_MAX_OFFSET) return null;
        const steps = await this.once(`nowcast:${run}:${offset ? t : "all"}`, async () => {
          const body = await this.get(
            offset ? nowcastUrl(offset, t) : nowcastUrl(0, run, run + RUN_LENGTH_MS),
          );
          if (!body) throw new Error("no such run");
          return parseNowcast(body);
        });
        const step = steps.get(t);
        if (step) {
          for (const [k, grid] of steps) this.keep(this.steps, k, { run, grid }, MAX_STEPS);
          this.failedSteps.delete(t);
          return { grid: step, analysis };
        }
        if (attempt > 0) throw new Error(`no step for ${new Date(t).toISOString()}`);
        // a new run came out since the metadata was read: the offsets name other runs now
        this.meta = undefined;
      }
    } catch (err) {
      console.warn(`radar: GeoSphere ${new Date(t).toISOString()}: ${(err as Error).message}`);
      this.keep(this.failedSteps, t, Date.now(), MAX_STEPS);
      return undefined;
    }
  }
}
