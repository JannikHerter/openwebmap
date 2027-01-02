import type { ForecastHour, ForecastSky } from "@openwebmap/shared";
import { feedOf } from "../feeds.ts";
import { PublisherQueue } from "../imagery-queue.ts";
import { type PackedForecast, type ParsedForecast, packForecast, unpackForecast } from "./hours.ts";

/**
 * Forecasts of the Norwegian Meteorological Institute (MET Norway, Locationforecast 2.0) for any
 * point: where no DWD station is near (mosmix.ts). Licence: CC BY 4.0, credit "MET Norway".
 * Its terms (https://api.met.no/doc/TermsOfService): a User-Agent it can reach us by, fewer than
 * 20 requests a second in all, nothing asked again before its `Expires`, then with
 * `If-Modified-Since`.
 *
 * MET Norway never learns the place someone asked about: it gets the nearest point of a 0.1°
 * grid (the grid of its own forecast outside the Nordic countries, so nothing is lost there)
 * and the place's height to 100 m, for the temperature.
 */

const URL_OF = (query: string) =>
  `https://api.met.no/weatherapi/locationforecast/2.0/complete?${query}`;

const HOUR_MS = 3_600_000;
const HEIGHT_STEP_M = 100;
/** Points in memory (about 2.5 kB each). */
const MAX_CELLS = 1500;
/** A point that failed isn't asked for again for this long. */
const FAILED_TTL_MS = 15 * 60_000;
/** After "too many requests" or "forbidden" MET Norway is left alone for this long. */
const REFUSED_MS = 15 * 60_000;
/** While MET Norway fails, a forecast this old still answers (it is hourly for over two days). */
const MAX_AGE_MS = 24 * HOUR_MS;

/** What MET Norway is asked for a place. */
export function metnoQuery(lon: number, lat: number, placeM?: number): string {
  const tenth = (v: number) => Math.round(v * 10) / 10;
  const height =
    placeM === undefined
      ? ""
      : `&altitude=${Math.max(0, Math.round(placeM / HEIGHT_STEP_M) * HEIGHT_STEP_M)}`;
  return `lat=${tenth(lat)}&lon=${tenth(lon)}${height}`;
}

interface Period {
  summary?: { symbol_code?: string };
  details?: {
    precipitation_amount?: number;
    air_temperature_min?: number;
    air_temperature_max?: number;
  };
}
interface Step {
  time: string;
  data: {
    instant: { details: { air_temperature?: number; wind_speed?: number } };
    next_1_hours?: Period;
    next_6_hours?: Period;
  };
}

/** MET Norway's weather symbol ("lightrainshowers_day") → what the sky does. */
export function skyOfSymbol(code: string): ForecastSky {
  if (code.includes("thunder")) return "thunder";
  if (code.includes("snow")) return "snow";
  if (code.includes("sleet")) return "sleet";
  if (code.includes("showers")) return "showers";
  if (code.includes("rain")) return "rain";
  if (code.startsWith("fog")) return "fog";
  if (code.startsWith("clearsky") || code.startsWith("fair")) return "clear";
  return code.startsWith("partlycloudy") ? "partly" : "cloudy";
}

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;

/**
 * The hourly forecast in a Locationforecast answer. As in MOSMIX an hour has the temperature at
 * its time and the rain and sky of the hour before it. After two to three days there is only a
 * value every six hours: the hours between are filled in, two of them with the coldest and the
 * warmest of the six, so that a day's extremes are right (the days are made of hours).
 */
export function parseMetno(body: unknown): ParsedForecast {
  const { properties } = body as {
    properties: { meta: { updated_at?: string }; timeseries: Step[] };
  };
  const hours: ForecastHour[] = [];
  let before: { at: number; tempC: number; data: Step["data"] } | undefined;
  let six: { at: number; period: Period } | undefined;
  for (const { time, data } of properties.timeseries) {
    const tempC = data.instant.details.air_temperature;
    if (tempC === undefined) continue;
    const at = Date.parse(time) / HOUR_MS;
    const gap = before ? at - before.at : 0;
    if (before && gap <= 12)
      for (let i = 1; i <= gap; i++) {
        const hour = before.at + i;
        const one = gap === 1 ? before.data.next_1_hours : undefined;
        const period = one ?? (six && hour <= six.at + 6 ? six.period : undefined);
        const symbol = period?.summary?.symbol_code;
        if (!period || !symbol) continue;
        let temp = before.tempC + ((tempC - before.tempC) * i) / gap;
        if (gap === 6 && i === 2) temp = period.details?.air_temperature_min ?? temp;
        if (gap === 6 && i === 3) temp = period.details?.air_temperature_max ?? temp;
        const h: ForecastHour = {
          time: new Date(hour * HOUR_MS).toISOString(),
          tempC: round(temp, 1),
          sky: skyOfSymbol(symbol),
        };
        const rain = period.details?.precipitation_amount;
        if (rain !== undefined) h.precipMm = one ? rain : round(rain / 6, 2);
        const wind = i === gap ? data.instant.details.wind_speed : undefined;
        if (wind !== undefined) h.windKph = Math.round(wind * 3.6);
        hours.push(h);
      }
    before = { at, tempC, data };
    if (data.next_6_hours) six = { at, period: data.next_6_hours };
  }
  return { issued: properties.meta.updated_at ?? "", hours };
}

interface Cell {
  forecast?: PackedForecast;
  /** When the forecast last came from MET Norway, or was confirmed by it. */
  at: number;
  lastModified?: string;
  /** Not asked again before. */
  until: number;
}

export class MetnoForecasts {
  readonly feed = feedOf("forecast-metno");
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  /** Least recently used first. */
  private readonly cells = new Map<string, Cell>();
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly queue: PublisherQueue<string>;
  private refusedUntil = 0;

  constructor(userAgent: string, fetchImpl: typeof fetch = fetch) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    // (its terms allow 20 a second)
    this.queue = new PublisherQueue({
      concurrency: 4,
      ratePerSecond: 5,
      burst: 5,
      maxQueue: 40,
      maxWaitMs: 6_000,
      now: () => Date.now(),
    });
  }

  /** The forecast at a place; undefined when MET Norway has none or can't be asked. */
  async at(lon: number, lat: number, placeM?: number): Promise<ParsedForecast | undefined> {
    const query = metnoQuery(lon, lat, placeM);
    if ((this.cells.get(query)?.until ?? 0) <= Date.now()) {
      let asked = this.inflight.get(query);
      if (!asked) {
        asked = this.refresh(query).finally(() => this.inflight.delete(query));
        this.inflight.set(query, asked);
      }
      await asked;
    }
    const cell = this.cells.get(query);
    if (!cell) return undefined;
    this.keep(query, cell);
    return cell.forecast && Date.now() - cell.at < MAX_AGE_MS
      ? unpackForecast(cell.forecast)
      : undefined;
  }

  private keep(query: string, cell: Cell): void {
    this.cells.delete(query);
    this.cells.set(query, cell);
    for (const oldest of this.cells.keys()) {
      if (this.cells.size <= MAX_CELLS) break;
      this.cells.delete(oldest);
    }
  }

  private async refresh(query: string): Promise<void> {
    if (Date.now() < this.refusedUntil || !(await this.queue.wait(query).granted)) return;
    // refused while this one waited
    if (Date.now() < this.refusedUntil) return this.queue.done(true);
    const old = this.cells.get(query);
    let ok = false;
    try {
      const cell = await this.ask(query, old);
      this.keep(query, cell);
      const issued = cell.forecast && Date.parse(unpackForecast(cell.forecast).issued);
      this.feed.ok(1, { dataAt: issued });
      ok = true;
    } catch (err) {
      this.feed.fail(err);
      console.warn(`${new Date().toISOString()} MET Norway: ${(err as Error).message}`);
      this.keep(query, { at: 0, ...old, until: Date.now() + FAILED_TTL_MS });
    } finally {
      this.queue.done(ok);
    }
  }

  private async ask(query: string, old: Cell | undefined): Promise<Cell> {
    const headers: Record<string, string> = { "user-agent": this.userAgent };
    if (old?.lastModified) headers["if-modified-since"] = old.lastModified;
    const res = await this.fetchImpl(URL_OF(query), {
      headers,
      signal: AbortSignal.timeout(8_000),
    });
    if (res.status === 429 || res.status === 403) this.refusedUntil = Date.now() + REFUSED_MS;
    const expires = Date.parse(res.headers.get("expires") ?? "");
    // (at least ten minutes, whatever our clock says)
    const until = Math.max(expires || 0, Date.now() + 10 * 60_000);
    if (!res.ok) await res.body?.cancel();
    if (res.status === 304 && old?.forecast) return { ...old, at: Date.now(), until };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // its sign that this version of the API will be switched off
    if (res.status === 203) console.warn("MET Norway: Locationforecast 2.0 is deprecated");
    const forecast = parseMetno(await res.json());
    if (!forecast.hours.length) throw new Error("no values");
    const lastModified = res.headers.get("last-modified");
    return {
      forecast: packForecast(forecast),
      at: Date.now(),
      until,
      ...(lastModified ? { lastModified } : {}),
    };
  }
}
