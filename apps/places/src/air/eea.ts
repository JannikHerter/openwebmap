import { Worker } from "node:worker_threads";
import type { AirQuality, AirStation } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { feedOf } from "../feeds.ts";
import { readCapped } from "../proxy.ts";
import { inBounds, region, servedCountries } from "../region.ts";
import { EEA_COUNTRIES } from "./eea-stations.ts";
import { MAX_AGE_MS, MAX_STATION_DISTANCE_M, PHENOMENA, POLL_MS } from "./hourly.ts";

const API = "https://eeadmz1-downloads-api-appservice.azurewebsites.net/ParquetFile/dynamic";

const HOUR = 3600_000;

/** Even in summer, hourly Parquet timestamps and the API's query window use fixed UTC+1. */
export function eeaRequest(countries: string[], now: number) {
  if (!countries.length) throw new Error("empty EEA country filter");
  const end = Math.floor(now / HOUR) * HOUR + HOUR;
  return {
    countries,
    cities: [],
    dataset: 1,
    aggregationType: "hour",
    source: "OpenWebMap",
    pollutants: Object.keys(PHENOMENA).map(
      (id) => `http://dd.eionet.europa.eu/vocabulary/aq/pollutant/${id}`,
    ),
    // Include the interval ending exactly four hours ago.
    dateTimeStart: new Date(end - MAX_AGE_MS - HOUR).toISOString(),
    dateTimeEnd: new Date(end).toISOString(),
  };
}

function convert(zip: Buffer, countries: string[], now: number): Promise<AirStation[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./eea-worker.ts", import.meta.url), {
      workerData: { zip, countries, now },
      resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 8 },
    });
    const timer = setTimeout(() => void worker.terminate(), 30_000);
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`EEA worker exited without a result (${code})`));
    });
  });
}

/** One bounded download per hour, irrespective of how many places or maps people open. */
export class EeaStore {
  private readonly feed = feedOf("eea");
  private stations: AirStation[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly userAgent: string;
  private readonly request: typeof fetch;
  private readonly now: () => number;

  constructor(userAgent: string, request = fetch, now = Date.now) {
    this.userAgent = userAgent;
    this.request = request;
    this.now = now;
  }

  private countries() {
    return EEA_COUNTRIES.filter((c) => servedCountries().includes(c)).map((c) => c.toUpperCase());
  }

  feeds() {
    return this.countries().length ? [this.feed] : [];
  }

  async refresh(): Promise<void> {
    const countries = this.countries();
    if (!countries.length) return;
    await this.feed.watch(async () => {
      const res = await this.request(API, {
        method: "POST",
        headers: { "user-agent": this.userAgent, "content-type": "application/json" },
        body: JSON.stringify(eeaRequest(countries, this.now())),
        signal: AbortSignal.timeout(210_000),
      });
      // The service uses 206 for a truncated export.
      if (res.status !== 200) {
        await res.body?.cancel();
        throw new Error(`EEA HTTP ${res.status}`);
      }
      const zip = await readCapped(res, 4 * 1024 * 1024);
      if (!zip) throw new Error("EEA archive too large");
      const stations = await convert(zip, countries, this.now());
      if (!stations.length) throw new Error("no current EEA measurements");
      this.stations = stations;
      this.feed.ok(stations.length, {
        dataAt: Math.max(...stations.map((s) => Date.parse(s.measuredAt))),
      });
    });
  }

  start(log: (msg: string) => void) {
    const run = () =>
      this.refresh().catch((err: unknown) => log(`air quality (EEA) failed: ${String(err)}`));
    void run();
    this.timer = setInterval(run, POLL_MS);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  recent(): AirStation[] {
    const now = this.now();
    const bounds = region();
    const countries = new Set(servedCountries());
    return this.stations.filter(
      (s) =>
        countries.has(s.id.slice(4, 6).toLowerCase()) &&
        inBounds(bounds, s.lat, s.lon) &&
        now - Date.parse(s.measuredAt) <= MAX_AGE_MS,
    );
  }

  at(lon: number, lat: number): AirQuality | undefined {
    let best: AirQuality | undefined;
    let nearest = MAX_STATION_DISTANCE_M;
    for (const s of this.recent()) {
      // One degree of latitude is over 110 km.
      if (Math.abs(s.lat - lat) * 110_000 > MAX_STATION_DISTANCE_M) continue;
      const distance = distanceM([lon, lat], [s.lon, s.lat]);
      if (distance <= nearest) {
        nearest = distance;
        best = {
          station: s.name,
          distanceM: Math.round(distance),
          measuredAt: s.measuredAt,
          index: s.index,
          components: s.components,
          source: s.source,
          license: s.license,
          provisional: true,
        };
      }
    }
    return best;
  }
}
