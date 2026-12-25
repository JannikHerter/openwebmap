import type { AirComponent, AirQuality, AirStation } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { feedOf } from "../feeds.ts";

/**
 * Air quality in Germany from the Umweltbundesamt (Luftdaten API v4), licence
 * "Datenlizenz Deutschland – Namensnennung – 2.0", source "Umweltbundesamt mit Daten der
 * Messnetze der Länder und des Bundes". The index has five levels (0 very good … 4 very poor).
 * Polled hourly by this service; browsers ask us for the station nearest to a place.
 */
export const UBA_API = "https://luftdaten.umweltbundesamt.de/api/air-data/v4";
const MAX_STATION_DISTANCE_M = 15_000;
const STATIONS_TTL_MS = 24 * 3600_000;
const POLL_MS = 60 * 60_000;
/** Older values are no longer "now". */
const MAX_AGE_MS = 4 * 3600_000;

const COMPONENTS: Record<string, { code: string; unit: string }> = {
  "1": { code: "PM10", unit: "µg/m³" },
  "3": { code: "O3", unit: "µg/m³" },
  "5": { code: "NO2", unit: "µg/m³" },
  "9": { code: "PM2.5", unit: "µg/m³" },
  "2": { code: "CO", unit: "mg/m³" },
  "4": { code: "SO2", unit: "µg/m³" },
};

export interface Station {
  id: string;
  name: string;
  lon: number;
  lat: number;
}

interface Reading {
  index: number;
  measuredAt: string;
  components: AirComponent[];
}

/** Active stations: `data` maps a code to [id, code, name, city, synonym, from, to, lon, lat, …]. */
export function parseStations(json: { data?: Record<string, unknown[]> }): Station[] {
  const out: Station[] = [];
  for (const row of Object.values(json.data ?? {})) {
    const [id, , name, , , , activeTo, lon, lat] = row;
    if (activeTo) continue;
    const x = Number(lon);
    const y = Number(lat);
    if (typeof id !== "string" || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    out.push({ id, name: String(name ?? "").slice(0, 120), lon: x, lat: y });
  }
  return out;
}

/** "2026-11-24 14:00:00" in German time → ISO. */
export function berlinToIso(local: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(local);
  if (!m) return undefined;
  const [, y, mo, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
  // UBA ends a day at 24:00
  if (mo < 1 || mo > 12 || d < 1 || h > 24 || mi > 59) return undefined;
  if (new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return undefined; // 31 April
  // Germany is UTC+1 in winter, +2 in summer: find the offset that formats back to this time
  for (const offset of [1, 2]) {
    const t = Date.UTC(y, mo - 1, d, h - offset, mi);
    const back = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Europe/Berlin",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(t);
    if (Number(back) === h % 24) return new Date(t).toISOString();
  }
  // a time the clocks skip (02:00–02:59 on the last Sunday of March): read as winter time,
  // which is the same moment as an hour later in summer time. Any other miss is no time.
  if (h !== 2 || mo !== 3) return undefined;
  return new Date(Date.UTC(y, mo - 1, d, h - 1, mi)).toISOString();
}

/**
 * Latest reading per station from `/airquality/json`: data[station][start] =
 * [end, index, incomplete, [component, value, componentIndex, …], …].
 */
export function parseAirQuality(json: { data?: Record<string, Record<string, unknown[]>> }) {
  const out = new Map<string, Reading>();
  for (const [station, byTime] of Object.entries(json.data ?? {})) {
    const latest = Object.keys(byTime).sort().at(-1);
    const row = latest ? byTime[latest] : undefined;
    if (!row) continue;
    const [end, index, , ...parts] = row;
    const measuredAt = typeof end === "string" ? berlinToIso(end) : undefined;
    if (typeof index !== "number" || index < 0 || index > 4 || !measuredAt) continue;
    const components: AirComponent[] = [];
    for (const part of parts) {
      if (!Array.isArray(part)) continue;
      const meta = COMPONENTS[String(part[0])];
      const value = Number(part[1]);
      if (meta && Number.isFinite(value)) components.push({ ...meta, value });
    }
    out.set(station, { index, measuredAt, components });
  }
  return out;
}

const berlinParts = (t: number) => {
  const p = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(t);
  const [date = "", hour = "0"] = p.split(" ");
  return { date, hour: Number(hour) };
};

export function airQualityUrl(now: number): string {
  const from = berlinParts(now - 4 * 3600_000);
  const to = berlinParts(now);
  const params = new URLSearchParams({
    date_from: from.date,
    time_from: String(from.hour),
    date_to: to.date,
    time_to: String(to.hour),
    lang: "en",
    index: "code",
  });
  return `${UBA_API}/airquality/json?${params}`;
}

export class AirQualityStore {
  /** What clients name in `?sources=`. */
  readonly id = "uba";
  private readonly feed = feedOf("uba");
  private stations: Station[] = [];
  private stationsAt = 0;
  private readings = new Map<string, Reading>();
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
    if (!this.stations.length || now - this.stationsAt > STATIONS_TTL_MS) {
      const json = (await this.fetchJson(`${UBA_API}/stations/json?lang=en&index=code`)) as {
        data?: Record<string, unknown[]>;
      };
      const stations = parseStations(json);
      if (stations.length) {
        this.stations = stations;
        this.stationsAt = now;
      }
    }
    const readings = parseAirQuality(
      (await this.fetchJson(airQualityUrl(now))) as {
        data?: Record<string, Record<string, unknown[]>>;
      },
    );
    if (!readings.size) return this.feed.fail("no current values");
    this.readings = readings;
    const measured = [...readings.values()].map((r) => Date.parse(r.measuredAt));
    this.feed.ok(readings.size, { dataAt: Math.max(...measured) });
  }

  feeds() {
    return [this.feed];
  }

  start(log: (msg: string) => void): void {
    const run = () =>
      this.feed
        .watch(() => this.refresh())
        .then(() => log(`air quality: ${this.readings.size} stations`))
        .catch((err: unknown) => log(`air quality failed: ${String(err)}`));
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
    const out: AirStation[] = [];
    for (const station of this.stations) {
      const reading = this.readings.get(station.id);
      if (!reading || now - Date.parse(reading.measuredAt) > MAX_AGE_MS) continue;
      out.push({
        id: `uba:${station.id}`,
        name: station.name,
        lon: station.lon,
        lat: station.lat,
        index: reading.index,
        measuredAt: reading.measuredAt,
        components: reading.components,
        source: "Umweltbundesamt",
        license: "dl-de/by-2-0",
      });
    }
    return out;
  }

  /** The nearest station with a recent reading, within 15 km. */
  at(lon: number, lat: number): AirQuality | undefined {
    let best: { station: Station; reading: Reading; distance: number } | undefined;
    const now = this.now();
    for (const station of this.stations) {
      const reading = this.readings.get(station.id);
      if (!reading || now - Date.parse(reading.measuredAt) > MAX_AGE_MS) continue;
      const distance = distanceM([station.lon, station.lat], [lon, lat]);
      if (distance <= MAX_STATION_DISTANCE_M && (!best || distance < best.distance))
        best = { station, reading, distance };
    }
    if (!best) return undefined;
    return {
      index: best.reading.index,
      measuredAt: best.reading.measuredAt,
      station: best.station.name,
      distanceM: Math.round(best.distance),
      components: best.reading.components,
      source: "Umweltbundesamt",
      license: "dl-de/by-2-0",
    };
  }
}
