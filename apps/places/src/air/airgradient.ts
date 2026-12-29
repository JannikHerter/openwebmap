import type { AirSensor } from "@openwebmap/shared";
import { countryAt, countryBox } from "@openwebmap/shared/countries";
import { Feed } from "@openwebmap/shared/feeds";
import { readCapped } from "../proxy.ts";
import { inBounds, region, servedCountries } from "../region.ts";
import { POLL_MS } from "./hourly.ts";

const API = "https://map-data.airgradient.com/map/api/v1/";
const LICENSE = "CC BY-SA 4.0";
const QUARTER = POLL_MS / 4;
const MAX_MONITORS = 8;
// A poll just before :05 still uses the previous hour. Allow for that and the next poll.
const MAX_SENSOR_AGE = 2 * POLL_MS + 10 * 60_000;
const enabled = () => servedCountries().includes("am");

interface Location {
  locationId: number;
  locationName: string;
  latitude: number;
  longitude: number;
  sensorType: string;
  dataSource: string;
}
interface Current extends Location {
  measuredAt: string;
  pm25: number;
}
interface Detail extends Location {
  provider: string;
  ownerName: string | null;
  url: string | null;
  licenses: string[];
  licenseDetails: { name: string; url: string }[];
}
interface History {
  data: { timebucket: string; value: number }[];
}

function valid(value: number) {
  return Number.isFinite(value) && value >= 0 && value <= 1000;
}

function utc(time: string) {
  const ms = Date.parse(time);
  return Number.isFinite(ms) && new Date(ms).toISOString() === time ? ms : NaN;
}

function candidates(rows: Current[], now: number) {
  const ids = new Set<number>();
  const sites = new Map<number, Current>();
  for (const row of rows) {
    const { locationId: id, longitude: lon, latitude: lat } = row;
    if (ids.has(id)) {
      sites.delete(id);
      continue;
    }
    ids.add(id);
    const age = now - utc(row.measuredAt);
    if (
      row.dataSource === "AirGradient" &&
      row.sensorType === "Small Sensor" &&
      Number.isSafeInteger(id) &&
      id > 0 &&
      valid(row.pm25) &&
      age >= 0 &&
      age <= QUARTER &&
      Number.isFinite(lon) &&
      Number.isFinite(lat) &&
      inBounds(region(), lat, lon) &&
      countryAt([lon, lat]) === "am"
    )
      sites.set(id, row);
  }
  return [...sites.values()].sort((a, b) => a.locationId - b.locationId).slice(0, MAX_MONITORS);
}

function licensed(site: Current, info: Detail) {
  // A new contributor URL or another licence needs a fresh attribution review.
  return (
    info?.locationId === site.locationId &&
    info.longitude === site.longitude &&
    info.latitude === site.latitude &&
    info.sensorType === site.sensorType &&
    info.provider === "AirGradient" &&
    info.dataSource === "AirGradient" &&
    info.url === null &&
    typeof info.locationName === "string" &&
    info.locationName.trim().length > 0 &&
    info.locationName.length <= 120 &&
    (info.ownerName === null ||
      (typeof info.ownerName === "string" && info.ownerName.length <= 120)) &&
    info.licenses?.length === 1 &&
    info.licenses[0] === LICENSE &&
    info.licenseDetails?.length === 1 &&
    info.licenseDetails[0]?.name === LICENSE &&
    info.licenseDetails[0].url === "https://creativecommons.org/licenses/by-sa/4.0/"
  );
}

function buckets(history: History, step: number) {
  const values = new Map<number, number>();
  for (const { timebucket, value } of history.data) {
    const t = utc(timebucket);
    if (t % step === 0) values.set(t, !values.has(t) && valid(value) ? value : NaN);
  }
  return values;
}

/** Require a day of evidence (at least 18 complete hours), including the last closed hour.
 * Keep the published hour and use quarters only to check it. */
export function completeHour(hourly: History, quarters: History, end: number) {
  const hours = buckets(hourly, POLL_MS);
  const parts = buckets(quarters, QUARTER);
  let complete = 0;
  let latest: number | undefined;
  for (let t = end - 24 * POLL_MS; t < end; t += POLL_MS) {
    const value = hours.get(t);
    if (value === undefined) continue;
    const q = [0, 1, 2, 3].map((i) => parts.get(t + i * QUARTER) ?? NaN);
    if (value >= Math.min(...q) && value <= Math.max(...q)) {
      complete++;
      if (t === end - POLL_MS) latest = value;
    }
  }
  return complete >= 18 ? latest : undefined;
}

/** No at() or index. Map requests can only read the last verified snapshot. */
export class AirGradient {
  private readonly feed = new Feed({
    id: "airgradient-am",
    name: "Indicative outdoor PM2.5",
    country: "AM",
    publisher: "AirGradient",
    attribution: "AirGradient and contributors, filtered by OpenWebMap",
    homepage: "https://www.airgradient.com/air-quality-api/",
    license: LICENSE,
    provides: ["air-quality"],
    pollIntervalS: 3600,
    maxAgeS: 4 * 3600,
  });
  private readonly userAgent: string;
  private readonly request: typeof fetch;
  private readonly now: () => number;
  private snapshot: AirSensor[] = [];
  private active = false;

  constructor(userAgent: string, request = fetch, now = Date.now) {
    this.userAgent = userAgent;
    this.request = request;
    this.now = now;
  }

  feeds() {
    return enabled() ? [this.feed] : [];
  }

  start() {
    const run = () => void this.refresh().catch((err) => console.error("AirGradient", err));
    run();
    setInterval(run, POLL_MS).unref();
  }

  async refresh() {
    if (!enabled() || this.active) return;
    this.active = true;
    const sensors: AirSensor[] = [];
    try {
      await this.feed.watch(async () => {
        const now = this.now();
        // Leave five minutes for the last quarter to arrive after the hour.
        const end = Math.floor((now - 5 * 60_000) / POLL_MS) * POLL_MS;
        const deadline = AbortSignal.timeout(120_000);
        const get = async <T>(path: string): Promise<T> => {
          const res = await this.request(API + path, {
            headers: { "user-agent": this.userAgent },
            signal: AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
            redirect: "error",
          });
          if (res.status !== 200) {
            await res.body?.cancel();
            throw new Error(`AirGradient HTTP ${res.status}`);
          }
          const bytes = await readCapped(res, 64 * 1024);
          if (!bytes) throw new Error("AirGradient response too large");
          return JSON.parse(bytes.toString("utf8"));
        };
        const box = countryBox("am");
        if (!box) throw new Error("Missing Armenia bounds");
        const [xmin, ymin, xmax, ymax] = box;
        const area = await get<{ data: Current[] }>(
          `measurements/current/area?measure=pm25&dataSources=AirGradient&zoom=7&xmin=${xmin}&ymin=${ymin}&xmax=${xmax}&ymax=${ymax}`,
        );
        for (const site of candidates(area.data, this.now())) {
          const path = `locations/${site.locationId}`;
          const info = await get<Detail>(path);
          if (!licensed(site, info)) continue;
          const history = (bucketSize: string) => {
            const query = new URLSearchParams({
              measure: "pm25",
              bucketSize,
              start: new Date(end - 24 * POLL_MS).toISOString(),
              end: new Date(end).toISOString(),
            });
            return get<History>(`${path}/measures/history?${query}`);
          };
          const value = completeHour(await history("1h"), await history("15m"), end);
          if (value === undefined) continue;
          sensors.push({
            id: `airgradient:${site.locationId}`,
            monitorId: site.locationId,
            name: info.locationName,
            contributor: info.ownerName ?? undefined,
            lon: info.longitude,
            lat: info.latitude,
            measuredAt: new Date(end).toISOString(),
            components: [{ code: "PM2.5", value, unit: "µg/m³" }],
            source: "AirGradient",
            license: LICENSE,
            provisional: true,
          });
        }
        this.feed.ok(sensors.length, { at: now, dataAt: sensors.length ? end : undefined });
      });
    } finally {
      // Even if a later request failed, keep exactly the sites verified in this poll.
      this.snapshot = sensors;
      this.active = false;
    }
  }

  recent() {
    if (!enabled()) return [];
    const now = this.now();
    return this.snapshot.filter((s) => {
      const age = now - Date.parse(s.measuredAt);
      return age >= 0 && age <= MAX_SENSOR_AGE && inBounds(region(), s.lat, s.lon);
    });
  }
}
