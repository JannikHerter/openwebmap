import type { ParkingSite } from "@openwebmap/shared";
import { licenseUrl } from "@openwebmap/shared/licenses";
import { weekHour } from "@openwebmap/shared/week";

/** An operator's public car spaces. Closed, restricted and faulty counters stay out. */
export interface Reading {
  id: string | number;
  name: string;
  lon: number;
  lat: number;
  free: number;
  capacity: number | "unknown";
  at: number;
  until?: number;
  credit?: string;
}

export interface Reader {
  json<T>(url: string, post?: object): Promise<T>;
  text(url: string): Promise<string>;
}

export interface ParkingFeed {
  id: string;
  country: string;
  publisher: string;
  license: string;
  homepage: string;
  bounds: [number, number, number, number];
  minutes?: number;
  maxAgeMinutes?: number;
  load: (read: Reader) => Promise<Reading[]>;
}

export interface Count {
  site: ParkingSite;
  expires: number;
}

export const integer = (s?: string) =>
  typeof s === "string" && /^\d+$/.test(s) ? Number(s) : Number.NaN;

/** Require an actual offset. Never let the server's own zone date a count. */
export function instant(s: string | undefined): number {
  return typeof s === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(s)
    ? Date.parse(s)
    : Number.NaN;
}

/**
 * The local feeds below are all on whole hours, UTC through UTC+2. Round-trip through
 * the publisher's clock. A skipped or repeated hour has no unambiguous reading.
 */
export function local(s: string, zone: string): number {
  const match = /^(\d{4}-\d\d-\d\d)T(\d\d):([0-5]\d)(?::([0-5]\d))?$/.exec(s);
  if (!match) return Number.NaN;
  const wall = Date.parse(`${s}Z`);
  if (!Number.isFinite(wall)) return Number.NaN;
  let found = Number.NaN;
  for (let offset = 0; offset <= 2; offset++) {
    const ms = wall - offset * 3600_000;
    const { date, hour } = weekHour(ms, zone);
    if (date !== match[1] || hour !== Number(match[2])) continue;
    if (Number.isFinite(found)) return Number.NaN;
    found = ms;
  }
  return found;
}

export const european = (s: string, zone: string) =>
  local(s.replace(/^(\d\d)\.(\d\d)\.(\d{4}),? /, "$3-$2-$1T"), zone);

/** Age is checked both on arrival (before learning) and when serving a cached copy. */
export function counts(feed: ParkingFeed, rows: Reading[], now: number): Count[] {
  const [w, s, e, n] = feed.bounds;
  const byId = new Map<string, Count | null>();
  for (const r of rows) {
    const expires = Math.min(r.at + (feed.maxAgeMinutes ?? 15) * 60_000, r.until ?? Infinity);
    if (
      !(typeof r.id === "string"
        ? /^[\w.-]{1,60}$/.test(r.id)
        : Number.isSafeInteger(r.id) && r.id > 0) ||
      typeof r.name !== "string" ||
      !r.name.trim() ||
      !Number.isFinite(r.lon) ||
      !Number.isFinite(r.lat) ||
      r.lon < w ||
      r.lon > e ||
      r.lat < s ||
      r.lat > n ||
      !Number.isSafeInteger(r.free) ||
      r.free < 0 ||
      r.free > 100_000 ||
      (r.capacity !== "unknown" &&
        (!Number.isSafeInteger(r.capacity) ||
          r.capacity <= 0 ||
          r.capacity > 100_000 ||
          r.free > r.capacity)) ||
      !Number.isFinite(r.at) ||
      r.at > now + 60_000 ||
      !(expires > now)
    )
      continue;
    const id = `city:${feed.id}.${r.id}`;
    const updated = new Date(r.at).toISOString();
    const site: ParkingSite = {
      id,
      source: "city",
      name: r.name.trim().slice(0, 160),
      lngLat: [r.lon, r.lat],
      capacity: r.capacity === "unknown" ? undefined : r.capacity,
      free: r.free,
      updated,
      url: feed.homepage,
      licenseUrl: licenseUrl(feed.license),
      publisher: `${r.credit ?? feed.publisher} (${feed.license}), modified · ${updated.slice(0, 10)}`,
    };
    // Two counters with the same key cannot safely share one history.
    byId.set(id, byId.has(id) ? null : { site, expires });
  }
  return [...byId.values()].filter((c): c is Count => c !== null);
}
