import type { AirComponent, AirQuality, AirStation } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { feedOf } from "../feeds.ts";

/**
 * Air quality in Belgium from IRCEL-CELINE (Belgian Interregional Environment Agency), SOS
 * REST API, CC BY 4.0 ("All data … is published via open data endpoints under the Creative
 * Commons Attribution 4.0 license", irceline.be/en/documentation/open-data). Latest hourly
 * value per station for NO2, O3, PM10 and PM2.5, polled hourly (four requests).
 *
 * The index uses the same five levels as Germany's (Umweltbundesamt), from the same
 * thresholds, so a place card reads the same on both sides of the border. UBA applies its PM
 * thresholds to 24-hour means; this uses the hourly value, which is a little stricter.
 */
export const IRCEL_API = "https://geo.irceline.be/sos/api/v1";
const MAX_STATION_DISTANCE_M = 15_000;
const POLL_MS = 60 * 60_000;
const MAX_AGE_MS = 4 * 3600_000;

/** Phenomenon id → component, and the upper bounds of UBA's levels 0–3 (µg/m³). */
const PHENOMENA: Record<string, { code: string; bounds: [number, number, number, number] }> = {
  "8": { code: "NO2", bounds: [20, 40, 100, 200] },
  "7": { code: "O3", bounds: [60, 120, 180, 240] },
  "5": { code: "PM10", bounds: [20, 35, 50, 100] },
  "6001": { code: "PM2.5", bounds: [10, 20, 25, 50] },
};

export interface IrcelStation {
  id: string;
  name: string;
  lon: number;
  lat: number;
  measuredAt: string;
  components: AirComponent[];
  index: number;
}

interface Series {
  lastValue?: { timestamp?: number; value?: number };
  station?: {
    properties?: { id?: number | string; label?: string };
    geometry?: { coordinates?: unknown[] };
  };
}

/** UBA level (0 very good … 4 very poor) of one value. */
export function levelOf(code: string, value: number): number | undefined {
  const p = Object.values(PHENOMENA).find((x) => x.code === code);
  if (!p || !Number.isFinite(value) || value < 0) return undefined;
  const i = p.bounds.findIndex((b) => value <= b);
  return i === -1 ? 4 : i;
}

/** "42R842 - Mechelen (Hendrik Speecqvest)" → "Mechelen (Hendrik Speecqvest)". */
const stationName = (label: string) => label.replace(/^[0-9A-Z]{4,8}\s+-\s+/, "").slice(0, 120);

/**
 * Adds one phenomenon's `/timeseries?phenomenon=…&expanded=true` answer to `stations`
 * (keyed by station id). Values older than `MAX_AGE_MS` are dropped. Pure, unit-tested.
 */
export function addSeries(
  stations: Map<string, IrcelStation>,
  phenomenon: string,
  series: Series[],
  now: number,
): void {
  const meta = PHENOMENA[phenomenon];
  if (!meta) return;
  for (const s of series) {
    const id = s.station?.properties?.id;
    const [lon, lat] = (s.station?.geometry?.coordinates ?? []).map(Number);
    const value = Number(s.lastValue?.value);
    const t = Number(s.lastValue?.timestamp);
    if (id === undefined || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (!Number.isFinite(value) || value < 0 || !Number.isFinite(t) || now - t > MAX_AGE_MS)
      continue;
    const key = String(id);
    let station = stations.get(key);
    if (!station) {
      station = {
        id: key,
        name: stationName(String(s.station?.properties?.label ?? key)),
        lon: lon as number,
        lat: lat as number,
        measuredAt: new Date(t).toISOString(),
        components: [],
        index: 0,
      };
      stations.set(key, station);
    }
    // a station can have several series of one pollutant (instruments): keep the first
    if (station.components.some((c) => c.code === meta.code)) continue;
    station.components.push({ code: meta.code, value: Math.round(value * 10) / 10, unit: "µg/m³" });
    station.index = Math.max(station.index, levelOf(meta.code, value) ?? 0);
    if (new Date(t).toISOString() > station.measuredAt)
      station.measuredAt = new Date(t).toISOString();
  }
}

export class IrcelStore {
  private readonly feed = feedOf("ircel");
  private stations: IrcelStation[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly fetchJson: (url: string) => Promise<unknown>;
  private readonly now: () => number;

  constructor(
    userAgent: string,
    fetchJson?: (url: string) => Promise<unknown>,
    now: () => number = Date.now,
  ) {
    this.now = now;
    this.fetchJson =
      fetchJson ??
      (async (url) => {
        const res = await fetch(url, {
          headers: { "user-agent": userAgent, accept: "application/json" },
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
        return res.json();
      });
  }

  async refresh(): Promise<void> {
    const now = this.now();
    const stations = new Map<string, IrcelStation>();
    for (const phenomenon of Object.keys(PHENOMENA)) {
      const series = (await this.fetchJson(
        `${IRCEL_API}/timeseries?phenomenon=${phenomenon}&expanded=true`,
      )) as Series[];
      if (Array.isArray(series)) addSeries(stations, phenomenon, series, now);
    }
    if (!stations.size) return this.feed.fail("no current values");
    this.stations = [...stations.values()];
    const measured = this.stations.map((s) => Date.parse(s.measuredAt));
    this.feed.ok(stations.size, { dataAt: Math.max(...measured) });
  }

  feeds() {
    return [this.feed];
  }

  start(log: (msg: string) => void): void {
    const run = () =>
      this.feed
        .watch(() => this.refresh())
        .then(() => log(`air quality (BE): ${this.stations.length} stations`))
        .catch((err: unknown) => log(`air quality (BE) failed: ${String(err)}`));
    void run();
    this.timer = setInterval(run, POLL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Every station with a recent reading (the map layer). */
  recent(): AirStation[] {
    const now = this.now();
    return this.stations
      .filter((s) => now - Date.parse(s.measuredAt) <= MAX_AGE_MS && s.components.length)
      .map((s) => ({
        id: `ircel:${s.id}`,
        name: s.name,
        lon: s.lon,
        lat: s.lat,
        index: s.index,
        measuredAt: s.measuredAt,
        components: s.components,
        source: "IRCEL-CELINE",
        license: "CC BY 4.0",
      }));
  }

  /** The nearest station with a recent reading, within 15 km. */
  at(lon: number, lat: number): AirQuality | undefined {
    const now = this.now();
    let best: { station: IrcelStation; distance: number } | undefined;
    for (const station of this.stations) {
      if (now - Date.parse(station.measuredAt) > MAX_AGE_MS || !station.components.length) continue;
      const distance = distanceM([station.lon, station.lat], [lon, lat]);
      if (distance <= MAX_STATION_DISTANCE_M && (!best || distance < best.distance))
        best = { station, distance };
    }
    if (!best) return undefined;
    return {
      index: best.station.index,
      measuredAt: best.station.measuredAt,
      station: best.station.name,
      distanceM: Math.round(best.distance),
      components: best.station.components,
      source: "IRCEL-CELINE",
      license: "CC BY 4.0",
    };
  }
}
