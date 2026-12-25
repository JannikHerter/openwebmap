import type { AirComponent, AirQuality, AirStation } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { feedOf, type PlacesFeedId } from "../feeds.ts";

/**
 * Measuring networks behind a 52°North "Sensor Observation Service" with its REST API: Belgium's
 * (irceline.ts) and the United Kingdom's (ukair.ts). One request per pollutant brings the latest
 * hourly value of every station.
 *
 * Each network has an index of its own (BelAQI, the British DAQI), with other limits, steps and
 * averaging times. We show the Umweltbundesamt's five levels everywhere, from the measured hourly
 * values, so a colour on the map means the same in every country.
 */
const MAX_STATION_DISTANCE_M = 15_000;
const MAX_AGE_MS = 4 * 3600_000;

/**
 * What we ask for, by its id in EEA's pollutant vocabulary, and the upper bounds of UBA's levels
 * 0–3 for hourly means in whole µg/m³ (`/thresholds/json?use=airquality` of its API v4). The gases
 * first: UK-AIR has their stations' positions, but not those of some of its particle series.
 */
const PHENOMENA: Array<{ id: string; code: string; bounds: [number, number, number, number] }> = [
  { id: "8", code: "NO2", bounds: [10, 30, 60, 100] },
  { id: "7", code: "O3", bounds: [24, 72, 144, 240] },
  { id: "5", code: "PM10", bounds: [9, 27, 54, 90] },
  { id: "6001", code: "PM2.5", bounds: [5, 15, 30, 50] },
];

/** One entry of `/timeseries?phenomenon=…&expanded=true`, as far as we read it. */
export interface Series {
  lastValue?: { timestamp?: number; value?: number };
  station?: {
    properties?: { id?: number | string; label?: string };
    geometry?: { coordinates?: unknown[] };
  };
  parameters?: { procedure?: { label?: string } };
}

export interface SosStation {
  id: string;
  name: string;
  lon: number;
  lat: number;
  measuredAt: string;
  components: AirComponent[];
  index: number;
}

/** What differs between the networks. */
export interface SosNetwork {
  /** The feed's id; also what clients name in `?sources=` and the station ids' prefix. */
  id: PlacesFeedId;
  api: string;
  pollMs: number;
  /** The station a series belongs to; no position if the series doesn't say where it is. */
  station: (s: Series) => { id: string; name: string; at?: [number, number] } | undefined;
  /** The moment a timestamp stands for, where the publisher's clock needs a correction. */
  time?: (timestamp: number, now: number) => number;
  /** The credit line and its licence. */
  source: (now: number) => string;
  license: string;
}

/** UBA level (0 very good … 4 very poor) of one hourly value. */
export function levelOf(code: string, value: number): number | undefined {
  const p = PHENOMENA.find((x) => x.code === code);
  if (!p || !Number.isFinite(value) || value < 0) return undefined;
  const i = p.bounds.findIndex((b) => Math.round(value) <= b);
  return i === -1 ? 4 : i;
}

/**
 * Adds one phenomenon's `/timeseries?phenomenon=…&expanded=true` answer to `stations` (keyed by
 * station id). Values older than `MAX_AGE_MS` and negative ones ("no value" is −99) are dropped:
 * a station can be left without components. Pure, unit-tested.
 */
export function addSeries(
  network: Pick<SosNetwork, "station" | "time">,
  stations: Map<string, SosStation>,
  phenomenon: string,
  series: Series[],
  now: number,
): void {
  const meta = PHENOMENA.find((x) => x.id === phenomenon);
  if (!meta) return;
  for (const s of series) {
    const of = network.station(s);
    if (!of) continue;
    // also without a value: another pollutant's series may not say where the station is
    let station = stations.get(of.id);
    if (!station) {
      const [lon, lat] = of.at ?? [];
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      station = {
        id: of.id,
        name: of.name.slice(0, 120),
        lon: lon as number,
        lat: lat as number,
        measuredAt: "",
        components: [],
        index: 0,
      };
      stations.set(of.id, station);
    }
    const value = Number(s.lastValue?.value);
    const stamp = Number(s.lastValue?.timestamp);
    if (!Number.isFinite(value) || value < 0 || !Number.isFinite(stamp)) continue;
    const t = network.time?.(stamp, now) ?? stamp;
    if (now - t > MAX_AGE_MS) continue;
    const measuredAt = new Date(t).toISOString();
    // a station can have several series of one pollutant (instruments): keep the first
    if (station.components.some((c) => c.code === meta.code)) continue;
    station.components.push({ code: meta.code, value: Math.round(value * 10) / 10, unit: "µg/m³" });
    station.index = Math.max(station.index, levelOf(meta.code, value) ?? 0);
    if (measuredAt > station.measuredAt) station.measuredAt = measuredAt;
  }
}

export class SosStore {
  readonly id: PlacesFeedId;
  private readonly network: SosNetwork;
  private readonly feed;
  private stations: SosStation[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly fetchJson: (url: string) => Promise<unknown>;
  private readonly now: () => number;

  constructor(
    network: SosNetwork,
    userAgent: string,
    fetchJson?: (url: string) => Promise<unknown>,
    now: () => number = Date.now,
  ) {
    this.network = network;
    this.id = network.id;
    this.feed = feedOf(network.id);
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
    const stations = new Map<string, SosStation>();
    for (const { id } of PHENOMENA) {
      const series = (await this.fetchJson(
        `${this.network.api}/timeseries?phenomenon=${id}&expanded=true`,
      )) as Series[];
      if (Array.isArray(series)) addSeries(this.network, stations, id, series, now);
    }
    const measuring = [...stations.values()].filter((s) => s.components.length);
    if (!measuring.length) return this.feed.fail("no current values");
    this.stations = measuring;
    const measured = this.stations.map((s) => Date.parse(s.measuredAt));
    this.feed.ok(measuring.length, { dataAt: Math.max(...measured) });
  }

  feeds() {
    return [this.feed];
  }

  start(log: (msg: string) => void): void {
    const run = () =>
      this.feed
        .watch(() => this.refresh())
        .then(() => log(`air quality (${this.id}): ${this.stations.length} stations`))
        .catch((err: unknown) => log(`air quality (${this.id}) failed: ${String(err)}`));
    void run();
    this.timer = setInterval(run, this.network.pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Every station with a recent reading (the map layer). */
  recent(): AirStation[] {
    const now = this.now();
    const { license } = this.network;
    const source = this.network.source(now);
    return this.stations
      .filter((s) => now - Date.parse(s.measuredAt) <= MAX_AGE_MS)
      .map((s) => ({ ...s, id: `${this.id}:${s.id}`, source, license }));
  }

  /** The nearest station with a recent reading, within 15 km. */
  at(lon: number, lat: number): AirQuality | undefined {
    const now = this.now();
    let best: { station: SosStation; distance: number } | undefined;
    for (const station of this.stations) {
      if (now - Date.parse(station.measuredAt) > MAX_AGE_MS) continue;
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
      source: this.network.source(now),
      license: this.network.license,
    };
  }
}
