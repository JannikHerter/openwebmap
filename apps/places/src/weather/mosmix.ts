import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { ForecastDay, ForecastHour, ForecastResponse, ForecastSky } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { weekHour } from "@openwebmap/shared/week";
import { zoneAt } from "@openwebmap/shared/zone-at";
import { type Feed, feedOf, type OnDemand } from "../feeds.ts";
import { inBounds, region, regionWithMargin } from "../region.ts";
import { type PackedForecast, type ParsedForecast, packForecast, unpackForecast } from "./hours.ts";
import type { MetnoForecasts } from "./metno.ts";

/**
 * Weather forecasts for place cards: DWD MOSMIX_L, the statistical point forecast for about
 * 5,600 stations worldwide (the list from scripts/data/mosmix-stations.ts), and where none is
 * near MET Norway's (metno.ts). Hourly values for 10 days, issued four times a day.
 * Licence: DWD Open Data, GeoNutzV / CC BY 4.0 — attribution "Deutscher Wetterdienst".
 * Fetched per station when someone asks (one 17 kB file), kept for an hour, so browsers never
 * contact DWD.
 */

const URL_OF = (id: string) =>
  `https://opendata.dwd.de/weather/local_forecasts/mos/MOSMIX_L/single_stations/${id}/kml/MOSMIX_L_LATEST_${id}.kmz`;

/** A place farther than this from every station gets no forecast. */
const MAX_STATION_KM = 40;
const TTL_MS = 60 * 60_000;
/** A station whose file is missing or didn't load isn't asked again for this long. */
const FAILED_TTL_MS = 15 * 60_000;
/** The answer for a station that failed recently (not logged again). */
const RECENT_FAILURE = new Error("MOSMIX station failed recently");
/** About 2.5 kB each (hours.ts). */
const MAX_CACHED = 1500;
const MAX_KML_BYTES = 8 * 1024 * 1024;

type Station = [id: string, name: string, lon: number, lat: number, elevationM: number];
let stations: Station[] | undefined;
/** Read on first use (230 kB). */
const allStations = (): Station[] =>
  (stations ??= JSON.parse(
    readFileSync(join(import.meta.dirname, "mosmix-stations.json"), "utf8"),
  ) as Station[]);

/**
 * How a station's height compared with the place's counts when choosing one: up to 100 m
 * difference not at all, beyond that every 20 m like a kilometre farther away. A summit
 * station 500 m above a village (some 3 °C colder, far windier) then loses to a station in the
 * valley up to 20 km away, while in flat country the nearest station still wins.
 */
const FREE_HEIGHT_M = 100;
const HEIGHT_M_PER_KM = 20;

/**
 * The stations best suited to a point, best first (only those within `maxKm`): the nearest,
 * unless the place's own height (`placeM`, from a terrain model) is known and a station lies
 * far above or below it.
 */
export function nearestStations(
  lon: number,
  lat: number,
  n = 3,
  maxKm = MAX_STATION_KM,
  list: Station[] = allStations(),
  placeM?: number,
): Array<{ id: string; name: string; km: number }> {
  const heightKm = (elevationM: number) =>
    placeM === undefined
      ? 0
      : Math.max(0, Math.abs(elevationM - placeM) - FREE_HEIGHT_M) / HEIGHT_M_PER_KM;
  // (a degree of latitude is 111 km everywhere: most stations need no exact distance)
  const maxDegrees = maxKm / 110;
  return list
    .filter((s) => Math.abs(s[3] - lat) <= maxDegrees)
    .map(([id, name, slon, slat, elevationM]) => {
      const km = distanceM([lon, lat], [slon, slat]) / 1000;
      return { id, name, km, score: km + heightKm(elevationM) };
    })
    .filter((s) => s.km <= maxKm)
    .sort((a, b) => a.score - b.score)
    .slice(0, n)
    .map(({ id, name, km }) => ({ id, name, km }));
}

/** Forecasts are for the map we serve, and places just across its edge. */
const MARGIN = 1.5;

/** The ground height at a point (metres), or undefined if unknown. */
export type HeightAt = (lon: number, lat: number) => Promise<number | undefined>;

/**
 * The first height one of the sources knows (a failing source counts as not knowing).
 * main.ts asks the terrain archive (terrain/height.ts), then Valhalla.
 */
export function firstHeight(...sources: HeightAt[]): HeightAt {
  return async (lon, lat) => {
    for (const source of sources) {
      const h = await source(lon, lat).catch((err: Error) => {
        console.warn(`${new Date().toISOString()} height: ${err.message}`);
        return undefined;
      });
      if (h !== undefined && Number.isFinite(h)) return h;
    }
    return undefined;
  };
}

/**
 * The ground height from Valhalla's elevation tiles (`/height`), where it has them (a
 * development setup without the terrain archive; the serve host's Valhalla has none, ADR 0017).
 * Undefined when Valhalla doesn't answer within 2 s or has no elevation data there: the
 * forecast then falls back to the nearest station.
 */
export function valhallaHeight(baseUrl: string, fetchImpl: typeof fetch = fetch): HeightAt {
  let failing = false;
  return async (lon, lat) => {
    try {
      const res = await fetchImpl(`${baseUrl}/height`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ shape: [{ lon, lat }] }),
        signal: AbortSignal.timeout(2_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const h = ((await res.json()) as { height?: unknown[] }).height?.[0];
      failing = false;
      // null where the tiles have no data
      return typeof h === "number" && Number.isFinite(h) ? h : undefined;
    } catch (err) {
      // logged once while it keeps failing
      if (!failing)
        console.warn(`${new Date().toISOString()} Valhalla height: ${(err as Error).message}`);
      failing = true;
      return undefined;
    }
  };
}

/** The first file of a ZIP archive, still packed (`method` 8: deflate, 0: as it is). */
export function firstEntry(zip: Buffer, maxBytes: number): { data: Buffer; method: number } {
  // end of central directory: at least 22 bytes from the end (more with a comment)
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--)
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error("not a zip file");
  const central = zip.readUInt32LE(eocd + 16);
  if (zip.readUInt32LE(central) !== 0x02014b50) throw new Error("bad zip directory");
  const method = zip.readUInt16LE(central + 10);
  const size = zip.readUInt32LE(central + 20);
  const unpacked = zip.readUInt32LE(central + 24);
  const local = zip.readUInt32LE(central + 42);
  if (unpacked > maxBytes) throw new Error("zip entry too large");
  if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error("bad zip entry");
  const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
  if (method !== 0 && method !== 8) throw new Error(`zip method ${method}`);
  return { data: zip.subarray(start, start + size), method };
}

/** The first file of a ZIP archive (a KMZ holds one KML). */
export function unzipFirst(zip: Buffer, maxBytes = MAX_KML_BYTES): Buffer {
  const { data, method } = firstEntry(zip, maxBytes);
  if (method === 0) return Buffer.from(data);
  return inflateRawSync(data, { maxOutputLength: maxBytes });
}

/** Values of one MOSMIX element, one per time step (undefined where DWD has "-"). */
function element(kml: string, name: string): Array<number | undefined> {
  const m = new RegExp(`dwd:elementName="${name}">\\s*<dwd:value>([^<]*)</dwd:value>`).exec(kml);
  if (!m?.[1]) return [];
  return m[1]
    .trim()
    .split(/\s+/)
    .map((v) => (v === "-" ? undefined : Number(v)))
    .map((v) => (v !== undefined && Number.isFinite(v) ? v : undefined));
}

/** DWD's significant weather (WMO code 4677) and the cloud cover → what the sky does. */
export function skyOf(ww: number | undefined, cloudPct: number | undefined): ForecastSky {
  if (ww !== undefined) {
    if (ww >= 95) return "thunder";
    if (ww === 85 || ww === 86 || (ww >= 70 && ww <= 79)) return "snow";
    if (ww === 83 || ww === 84 || ww === 66 || ww === 67 || ww === 68 || ww === 69) return "sleet";
    if (ww >= 80 && ww <= 82) return "showers";
    if (ww >= 60 && ww <= 65) return "rain";
    if (ww >= 50 && ww <= 59) return "drizzle";
    if (ww >= 40 && ww <= 49) return "fog";
  }
  const n = cloudPct ?? 50;
  return n < 30 ? "clear" : n < 75 ? "partly" : "cloudy";
}

/** Which sky stands for a day: the most notable weather that lasts two hours or more. */
const DAY_PRIORITY: ForecastSky[] = [
  "thunder",
  "snow",
  "sleet",
  "rain",
  "showers",
  "drizzle",
  "fog",
];

const round1 = (n: number) => Math.round(n * 10) / 10;

/** The hourly forecast in a MOSMIX KML. */
export function parseMosmix(kml: string): ParsedForecast {
  const issued = /<dwd:IssueTime>([^<]+)<\/dwd:IssueTime>/.exec(kml)?.[1] ?? "";
  const steps = [...kml.matchAll(/<dwd:TimeStep>([^<]+)<\/dwd:TimeStep>/g)].map((m) => m[1] ?? "");
  const ttt = element(kml, "TTT");
  const rr = element(kml, "RR1c");
  const ww = element(kml, "ww");
  const n = element(kml, "N");
  const ff = element(kml, "FF");
  const hours: ForecastHour[] = [];
  for (const [i, time] of steps.entries()) {
    const k = ttt[i];
    if (k === undefined || !time) continue;
    const hour: ForecastHour = {
      time: new Date(time).toISOString(),
      tempC: round1(k - 273.15),
      sky: skyOf(ww[i], n[i]),
    };
    const p = rr[i];
    if (p !== undefined) hour.precipMm = round1(p);
    const wind = ff[i];
    if (wind !== undefined) hour.windKph = Math.round(wind * 3.6);
    hours.push(hour);
  }
  return { issued, hours };
}

/** Days (dates in the place's zone) from hourly values: min, max, rain and the day's sky (07–21 h). */
export function daysOf(hours: ForecastHour[], timeZone: string, maxDays = 7): ForecastDay[] {
  const byDate = new Map<string, ForecastHour[]>();
  for (const h of hours) {
    // a value is for the hour before its time: 00:00 belongs to the day before
    const date = weekHour(Date.parse(h.time) - 1, timeZone).date;
    const list = byDate.get(date) ?? [];
    list.push(h);
    byDate.set(date, list);
  }
  const days: ForecastDay[] = [];
  for (const [date, list] of byDate) {
    // a day only partly in the forecast (its last hours) says little about the day
    if (list.length < 12 && days.length) continue;
    const temps = list.map((h) => h.tempC);
    const daytime = list.filter((h) => {
      const hour = weekHour(Date.parse(h.time), timeZone).hour;
      return hour >= 7 && hour <= 21;
    });
    const counts = new Map<ForecastSky, number>();
    for (const h of daytime.length ? daytime : list)
      counts.set(h.sky, (counts.get(h.sky) ?? 0) + 1);
    const notable = DAY_PRIORITY.find((s) => (counts.get(s) ?? 0) >= 2);
    const plain = (["cloudy", "partly", "clear"] as const).reduce((a, b) =>
      (counts.get(b) ?? 0) > (counts.get(a) ?? 0) ? b : a,
    );
    days.push({
      date,
      minC: Math.round(Math.min(...temps)),
      maxC: Math.round(Math.max(...temps)),
      precipMm: round1(list.reduce((s, h) => s + (h.precipMm ?? 0), 0)),
      sky: notable ?? plain,
    });
    if (days.length >= maxDays) break;
  }
  return days;
}

/** MET Norway's forecasts, as far as the service uses them. */
type Metno = Pick<MetnoForecasts, "at"> & Partial<Pick<MetnoForecasts, "feed">>;

export class ForecastService {
  private readonly feed = feedOf("forecast-dwd");
  private readonly cache = new Map<string, { at: number; forecast: PackedForecast }>();
  private readonly inflight = new Map<string, Promise<ParsedForecast>>();
  private readonly failed = new Map<string, number>();
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly heightAt: HeightAt | undefined;
  private readonly metno: Metno | undefined;

  /**
   * `heightAt`: the place's ground height, to prefer a station at about the same height.
   * `metno`: asked where no station is near.
   */
  constructor(
    userAgent: string,
    fetchImpl: typeof fetch = globalThis.fetch,
    heightAt?: HeightAt,
    metno?: Metno,
  ) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.heightAt = heightAt;
    this.metno = metno;
  }

  feeds(): Feed[] {
    return this.onDemand().map((f) => f.feed);
  }

  /** How to ask each source once (feeds.ts `askIdle`): any of the region's stations, its middle. */
  onDemand(): OnDemand[] {
    const ask = async () => {
      const inside = allStations().filter(([, , lon, lat]) => inBounds(region(), lat, lon));
      const any = inside[Math.floor(Math.random() * inside.length)];
      if (any) await this.station(any[0]);
    };
    const { metno } = this;
    const { west, south, east, north } = region();
    return [
      { feed: this.feed, ask },
      ...(metno?.feed
        ? [{ feed: metno.feed, ask: () => metno.at((west + east) / 2, (south + north) / 2) }]
        : []),
    ];
  }

  private station(id: string): Promise<ParsedForecast> {
    const hit = this.cache.get(id);
    if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(unpackForecast(hit.forecast));
    const failedAt = this.failed.get(id);
    if (failedAt !== undefined && Date.now() - failedAt < FAILED_TTL_MS)
      return Promise.reject(RECENT_FAILURE);
    let v = this.inflight.get(id);
    if (!v) {
      v = (async () => {
        const res = await this.fetchImpl(URL_OF(id), {
          headers: { "user-agent": this.userAgent },
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`MOSMIX ${id}: HTTP ${res.status}`);
        const kml = unzipFirst(Buffer.from(await res.arrayBuffer())).toString("latin1");
        const forecast = parseMosmix(kml);
        if (!forecast.hours.length) throw new Error(`MOSMIX ${id}: no values`);
        this.cache.delete(id);
        this.cache.set(id, { at: Date.now(), forecast: packForecast(forecast) });
        this.feed.ok(1, { dataAt: Date.parse(forecast.issued) });
        // the oldest out (insertion order)
        while (this.cache.size > MAX_CACHED) {
          const oldest = this.cache.keys().next().value;
          if (oldest === undefined) break;
          this.cache.delete(oldest);
        }
        return forecast;
      })();
      const done = () => this.inflight.delete(id);
      v.then(
        () => {
          done();
          this.failed.delete(id);
        },
        (err: unknown) => {
          done();
          // logged here, once for all requests waiting on it, not again while it counts as failed
          this.feed.fail(err);
          console.warn(`${new Date().toISOString()} ${(err as Error).message}`);
          this.failed.set(id, Date.now());
          // bounded like the cache: a stale entry only means one more try
          if (this.failed.size > MAX_CACHED) this.failed.clear();
        },
      );
      this.inflight.set(id, v);
    }
    return v;
  }

  /**
   * The forecast of the best-suited station that has one (the nearest at about the place's
   * height), and far from every station MET Norway's, for a client that names it among the
   * sources it can `credit`; undefined outside our map.
   */
  async at(
    lon: number,
    lat: number,
    { credit = ["dwd"], now = Date.now() }: { credit?: string[]; now?: number } = {},
  ): Promise<ForecastResponse | undefined> {
    if (!inBounds(regionWithMargin(MARGIN), lat, lon)) return undefined;
    const placeM = await this.heightAt?.(lon, lat);
    const timeZone = zoneAt([lon, lat]);
    const near = nearestStations(lon, lat, 3, MAX_STATION_KM, allStations(), placeM);
    for (const s of near) {
      // a failure is logged by `station`, once
      const answer = answerOf(await this.station(s.id).catch(() => undefined), timeZone, now);
      if (answer)
        return {
          source: "dwd",
          station: { name: s.name, distanceKm: Math.round(s.km) },
          ...answer,
        };
    }
    if (near.length || !credit.includes("metno")) return undefined;
    const answer = answerOf(await this.metno?.at(lon, lat, placeM), timeZone, now);
    return answer && { source: "metno", ...answer };
  }
}

/** What is ahead of a forecast, its days by the place's clock; undefined when nothing is. */
function answerOf(forecast: ParsedForecast | undefined, timeZone: string, now: number) {
  const ahead = forecast?.hours.filter((h) => Date.parse(h.time) > now);
  if (!forecast || !ahead?.length) return undefined;
  return { issued: forecast.issued, hours: ahead.slice(0, 24), days: daysOf(ahead, timeZone) };
}
