import { feedOf, type OnDemand } from "../feeds.ts";
import { type ForeignLayers, type RainClasses, rainClasses } from "./composite.ts";
import {
  NOWCAST_MAX_OFFSET,
  NOWCAST_META,
  nowcastUrl,
  parseNowcast,
  parseNowcastRef,
  parseNowcastRuns,
} from "./geosphere.ts";
import { parseRzc, rzcUrl } from "./meteoswiss.ts";

const STEP_MS = 15 * 60_000;
/** A run's steps reach ~3 hours ahead (the API stops at its last one). */
const RUN_LENGTH_MS = 3 * 60 * 60_000;
const RZC_STEP_MS = 5 * 60_000;
/** GeoSphere's newest run is asked for again after this (a run every 15 min). */
const META_TTL_MS = 5 * 60_000;
/**
 * Grids kept, as colour classes (0.45 MB a Swiss one, 0.3 MB an Austrian step): the measured
 * frames of a frame list (and their neighbours), a run's 13 steps and the past hour's
 * analyses. radar.ts drops them all when nobody has looked at the radar for 10 minutes.
 */
const MAX_RZC = 12;
const MAX_STEPS = 24;
/** A MeteoSwiss file this much older than now that is still missing is a gap, not late. */
const RZC_LATE_MS = 10 * 60_000;
/** GeoSphere allows 5 requests a second: two at a time. */
const GEOSPHERE_PARALLEL = 2;
/**
 * Generous: frames don't wait for it (radar.ts gives the national products a few seconds, then
 * makes the frame again once they are there), and GeoSphere took 47 s on 2026-12-11.
 */
const REQUEST_TIMEOUT_MS = 60_000;
/** A missing file (not yet published, or a gap) is asked again after this. */
const RETRY_MS = 2 * 60_000;
/** Far more than a file has (MeteoSwiss ~90 kB, a GeoSphere run ~1.3 MB). */
const MAX_BYTES = 8 * 1024 * 1024;

/**
 * The national layers of a frame, and whether all sources answered (else ask again soon).
 * `late`: one per source that missed the deadline, true once it brought a grid after all.
 */
export interface ForeignResult extends ForeignLayers {
  complete: boolean;
  late?: Promise<boolean>[];
}

/** An error that was already logged (a remembered failure): not logged again per frame. */
class Quiet extends Error {}

/**
 * MeteoSwiss's radar and GeoSphere's nowcast for the radar frames (radar.ts draws them into
 * DWD's images where DWD has no data or the country's own is better). Only asked for while
 * someone looks at the radar (the frames are made then), each file once.
 */
export class ForeignRadar {
  private readonly status = { ch: feedOf("radar-ch"), at: feedOf("radar-at") };
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;
  private readonly rzc = new Map<number, RainClasses | { failedAt: number; gap: boolean }>();
  /** Valid time → the step and the run it is from (a newer run replaces a forecast step). */
  private readonly steps = new Map<number, { run: number; grid: RainClasses }>();
  private readonly failedSteps = new Map<number, number>();
  private meta: { at: number; ref: number; runs: number[] } | undefined;
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(userAgent: string, fetchImpl: typeof fetch = globalThis.fetch) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
  }

  onDemand(): OnDemand[] {
    const { ch, at } = this.status;
    return [
      {
        feed: ch,
        ask: async () => {
          // (a file is out within RZC_LATE_MS)
          if (!(await this.swiss(Date.now() - RZC_LATE_MS))) throw new Error("no composite");
        },
      },
      { feed: at, ask: () => this.austria(Date.now()) },
    ];
  }

  /**
   * A frame's layers: measured frames get MeteoSwiss, all get GeoSphere's step for the time.
   * With a `deadline` (ms since the epoch) each source that isn't there by then is left out
   * (`late` says when it came): MeteoSwiss's file comes in a second, GeoSphere's run in up to
   * a minute (its first answer for a run: 20–47 s on 2026-12-11).
   */
  async layers(time: number, forecast: boolean, deadline?: number): Promise<ForeignResult> {
    const swissP = forecast ? Promise.resolve(undefined) : this.swiss(time);
    const atP = this.austria(time);
    if (deadline === undefined) return this.result(forecast, await swissP, await atP);
    let timer: NodeJS.Timeout | undefined;
    const cutoff = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), Math.max(0, deadline - Date.now()));
    });
    const [swiss, at] = await Promise.all([
      Promise.race([swissP, cutoff]),
      Promise.race([atP, cutoff]),
    ]).finally(() => clearTimeout(timer));
    const out = this.result(
      forecast,
      swiss === "late" ? undefined : swiss,
      at === "late" ? undefined : at,
    );
    const late: Promise<boolean>[] = [];
    if (swiss === "late") late.push(swissP.then((s) => s !== undefined));
    if (at === "late") late.push(atP.then((a) => Boolean(a)));
    if (late.length) {
      out.complete = false;
      out.late = late;
    }
    return out;
  }

  private result(
    forecast: boolean,
    swiss: { grid: RainClasses; final: boolean } | undefined,
    at: { grid: RainClasses; analysis: boolean } | null | undefined,
  ): ForeignResult {
    const ch = swiss?.grid;
    // a measured frame newer than GeoSphere's newest run: the run's step for its time is a
    // forecast, only for where DWD measured nothing (made again once the analysis is out)
    const early = !forecast && at?.analysis === false;
    // (no GeoSphere run for an old frame is no failure: there won't be one later either)
    // (a neighbour's file in place of a missing one that may still come: made again)
    const out: ForeignResult = {
      complete: (forecast || swiss?.final === true) && at !== undefined && !early,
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

  private geosphereActive = 0;
  private readonly geosphereWaiting: Array<() => void> = [];

  /** GeoSphere's requests, at most GEOSPHERE_PARALLEL at a time. */
  private async geosphere<T>(run: () => Promise<T>): Promise<T> {
    while (this.geosphereActive >= GEOSPHERE_PARALLEL)
      await new Promise<void>((resolve) => this.geosphereWaiting.push(resolve));
    this.geosphereActive++;
    try {
      return await run();
    } finally {
      this.geosphereActive--;
      this.geosphereWaiting.shift()?.();
    }
  }

  private async get(url: string): Promise<Uint8Array | undefined> {
    const res = await this.fetchImpl(url, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // a missing file: 404, or 403 from data.geo.admin.ch's storage
    if (res.status === 404 || res.status === 403) return undefined;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (Number(res.headers.get("content-length")) > MAX_BYTES) throw new Error("file too big");
    const body = new Uint8Array(await res.arrayBuffer());
    if (body.byteLength > MAX_BYTES) throw new Error("file too big");
    return body;
  }

  /**
   * MeteoSwiss's file of the frame's 5 minutes (a frame between two: the one before), else the
   * one 5 minutes before or after: the composite has gaps (2026-12-11 16:40–19:20: 9 files
   * missing, 16:40 and 16:45 in a row), and frames are on quarter hours.
   */
  private async swiss(time: number): Promise<{ grid: RainClasses; final: boolean } | undefined> {
    const t = Math.floor(time / RZC_STEP_MS) * RZC_STEP_MS;
    let ownFailed = false;
    for (const c of [t, t - RZC_STEP_MS, t + RZC_STEP_MS]) {
      if (c > Date.now()) continue;
      const got = await this.swissAt(c);
      if (got === "error" && c === t) ownFailed = true;
      // final: the frame's own file, or its own is long overdue (a gap in the composite: the
      // storage said it's missing, not an error that may pass)
      if (got instanceof Uint8Array)
        return { grid: got, final: c === t || (!ownFailed && Date.now() - t > RZC_LATE_MS) };
    }
    return undefined;
  }

  /** Drops every grid (radar.ts: nobody has looked at the radar for a while). */
  clear(): void {
    this.rzc.clear();
    this.steps.clear();
    this.failedSteps.clear();
  }

  /** The file of a time, "gap" when the storage says it's missing, "error" when it failed. */
  private async swissAt(t: number): Promise<RainClasses | "gap" | "error"> {
    const cached = this.rzc.get(t);
    if (cached instanceof Uint8Array) return cached;
    if (cached && Date.now() - cached.failedAt < RETRY_MS) return cached.gap ? "gap" : "error";
    return this.once(`rzc:${t}`, async () => {
      try {
        const body = await this.get(rzcUrl(t));
        if (!body) {
          // a gap or not published yet: no warning, the neighbours are tried
          this.keep(this.rzc, t, { failedAt: Date.now(), gap: true }, MAX_RZC);
          return "gap";
        }
        const grid = rainClasses(parseRzc(body));
        this.keep(this.rzc, t, grid, MAX_RZC);
        this.status.ch.ok(1, { dataAt: t });
        return grid;
      } catch (err) {
        this.status.ch.fail(err);
        console.warn(`radar: MeteoSwiss ${new Date(t).toISOString()}: ${(err as Error).message}`);
        this.keep(this.rzc, t, { failedAt: Date.now(), gap: false }, MAX_RZC);
        return "error";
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

  private metaFailedAt = 0;

  /** The newest run, and the runs the API has (newest first; empty if it doesn't say). */
  private async newestRun(): Promise<{ ref: number; runs: number[] }> {
    if (this.meta && Date.now() - this.meta.at < META_TTL_MS) return this.meta;
    // (a failure is remembered: frames made again don't each ask while GeoSphere is down)
    if (Date.now() - this.metaFailedAt < RETRY_MS) throw new Quiet("metadata failed recently");
    return this.once("meta", async () => {
      try {
        const res = await this.geosphere(() =>
          this.fetchImpl(NOWCAST_META, {
            headers: { "user-agent": this.userAgent },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          }),
        );
        if (!res.ok) throw new Error(`metadata: HTTP ${res.status}`);
        const json = (await res.json()) as {
          last_forecast_reftime?: string;
          available_forecast_reftimes?: unknown;
        };
        const ref = parseNowcastRef(json);
        if (ref === undefined) throw new Error("metadata without a run time");
        this.meta = { at: Date.now(), ref, runs: parseNowcastRuns(json) };
        return this.meta;
      } catch (err) {
        this.metaFailedAt = Date.now();
        throw err;
      }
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
  ): Promise<{ grid: RainClasses; analysis: boolean } | null | undefined> {
    const t = Math.ceil(time / STEP_MS) * STEP_MS;
    try {
      // an analysis never changes: no need to know the newest run for it
      const known = this.steps.get(t);
      if (known?.run === t) return { grid: known.grid, analysis: true };
      for (let attempt = 0; ; attempt++) {
        const { ref: newest, runs } = await this.newestRun();
        const run = Math.min(t, newest);
        // (a step of a newer run than the metadata knows of yet is as good)
        const cached = this.steps.get(t);
        if (cached && cached.run >= run) return { grid: cached.grid, analysis: cached.run === t };
        const failed = this.failedSteps.get(t);
        if (failed && Date.now() - failed < RETRY_MS) return undefined;
        // the offset is the run's place in the API's list: a run it skipped isn't there (that
        // time has no analysis, and won't get one), nor one older than it keeps
        const offset = runs.length ? runs.indexOf(run) : Math.round((newest - run) / STEP_MS);
        if (offset < 0 || offset > NOWCAST_MAX_OFFSET) return null;
        const steps = await this.once(`nowcast:${run}:${offset ? t : "all"}`, async () => {
          const body = await this.geosphere(() =>
            this.get(offset ? nowcastUrl(offset, t) : nowcastUrl(0, run, run + RUN_LENGTH_MS)),
          );
          if (!body) throw new Error("no such run");
          // the run each step says it is from (its leadtime): the offsets count the runs the
          // API has, so a run it skipped would make "the run of 17:00" a forecast of 16:45's
          return new Map(
            [...parseNowcast(body)].map(([k, s]) => [
              k,
              { grid: rainClasses(s.rain), run: s.run ?? run },
            ]),
          );
        });
        const step = steps.get(t);
        if (step) {
          this.status.at.ok(steps.size, { dataAt: step.run });
          // (a step of an older run doesn't replace a newer one's: an answer read earlier)
          for (const [k, s] of steps)
            if ((this.steps.get(k)?.run ?? Number.NEGATIVE_INFINITY) <= s.run)
              this.keep(this.steps, k, s, MAX_STEPS);
          this.failedSteps.delete(t);
          const kept = this.steps.get(t);
          const use = kept && kept.run > step.run ? kept : step;
          // (not the analysis it was asked for: a forecast, used only where DWD has no data)
          return { grid: use.grid, analysis: use.run === t };
        }
        // an answer that starts after this step: a new run came out since the metadata was read,
        // the offsets name other runs now. One that holds earlier steps won't change by asking.
        const first = Math.min(...steps.keys());
        if (attempt > 0 || first <= t) throw new Error(`no step for ${new Date(t).toISOString()}`);
        this.meta = undefined;
      }
    } catch (err) {
      // (a metadata failure remembered: no step failed, nothing to wait for once it's back)
      if (err instanceof Quiet) return undefined;
      this.status.at.fail(err);
      console.warn(`radar: GeoSphere ${new Date(t).toISOString()}: ${(err as Error).message}`);
      this.keep(this.failedSteps, t, Date.now(), MAX_STEPS);
      return undefined;
    }
  }
}
