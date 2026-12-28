import type { FuelKind } from "@openwebmap/shared";
import { countryAt } from "@openwebmap/shared/countries";
import type { FeedStation, FuelFeed } from "./feeds.ts";

const HOUR = 3600_000;
const GB_AGE = 30 * 24 * HOUR;
const RO_AGE = 24 * HOUR;
const CY_AGE = 36 * HOUR;
const IS_AGE = 72 * HOUR;

type Row = Record<string, unknown>;
const fields = (v: unknown): Row => (v && typeof v === "object" ? (v as Row) : {});
const text = (v: unknown, limit = 100) =>
  typeof v === "string" ? v.replace(/\s+/gu, " ").trim().slice(0, limit) : "";

/** Only zoned instants. Neither the server's clock zone nor a recent download dates a price. */
function recent(value: unknown, now: number, age: number): number | undefined {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  )
    return;
  const ms = Date.parse(value);
  if (ms <= now && ms > now - age) return ms;
}

function station(
  country: string,
  id: unknown,
  lon: unknown,
  lat: unknown,
  name: unknown,
  brand: unknown,
  address?: unknown,
): FeedStation | undefined {
  if (typeof id !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(id)) return;
  if (
    typeof lon !== "number" ||
    typeof lat !== "number" ||
    !Number.isFinite(lon) ||
    !Number.isFinite(lat) ||
    countryAt([lon, lat]) !== country
  )
    return;
  const sign = text(brand, 60);
  const title = text(name) || sign;
  if (!title || /\bcostco\b/i.test(`${title} ${sign}`)) return;
  return {
    id,
    name: title,
    ...(sign ? { brand: sign } : {}),
    ...(text(address) ? { address: text(address) } : {}),
    lngLat: [lon, lat],
    prices: {},
    times: {},
  };
}

function quote(
  s: FeedStation,
  kind: FuelKind,
  value: unknown,
  time: number | undefined,
  min: number,
  max: number,
) {
  if (!time || typeof value !== "number" || !(value >= min && value <= max)) return;
  s.prices[kind] = value;
  s.times[kind] = time;
}

/** Never choose an arbitrary price between two ids on the very same point (e.g. ÓB and Olís). */
function unique(stations: FeedStation[]): FeedStation[] {
  const ids = new Set<string>();
  const points = new Set<string>();
  const ambiguous = new Set<string>();
  const point = (s: FeedStation) => s.lngLat.map((v) => v.toFixed(6)).join(",");
  for (const s of stations) {
    if (ids.has(s.id)) ambiguous.add(s.id);
    ids.add(s.id);
    const key = point(s);
    if (points.has(key)) ambiguous.add(key);
    points.add(key);
  }
  return stations.filter(
    (s) => !ambiguous.has(s.id) && !ambiguous.has(point(s)) && Object.keys(s.prices).length,
  );
}

/** FuelCosts' slim station list has the current prices in pence, plus two separate sync times. */
function britain(data: Row, now: number): FeedStation[] {
  const meta = fields(data.meta);
  const sync = fields(meta.lastUpdated);
  if (
    !Array.isArray(data.stations) ||
    data.stations.length !== meta.total ||
    !recent(sync.prices, now, 3 * HOUR) ||
    !recent(sync.stations, now, 36 * HOUR)
  )
    return [];
  const out: FeedStation[] = [];
  for (const item of data.stations) {
    const row = fields(item);
    if (
      row.isActive !== true ||
      row.is_temporarily_closed !== false ||
      row.is_permanently_closed !== false ||
      row.no_recent_fuel !== false ||
      !Array.isArray(row.prices)
    )
      continue;
    if (typeof row.node_id !== "string" || !/^[a-f0-9]{64}$/.test(row.node_id)) continue;
    const a = fields(row.address);
    const s = station(
      "gb",
      row.node_id,
      row.lon,
      row.lat,
      row.name,
      row.brand,
      [a.street, a.town, a.postcode]
        .map((v) => text(v))
        .filter(Boolean)
        .join(", "),
    );
    if (!s) continue;
    for (const item of row.prices) {
      const p = fields(item);
      const kind =
        p.fuel_type === "E10"
          ? "e10"
          : p.fuel_type === "E5"
            ? "e5"
            : p.fuel_type === "B7_STANDARD"
              ? "diesel"
              : undefined;
      if (
        !kind ||
        typeof p.price !== "number" ||
        Math.abs(p.price * 10 - Math.round(p.price * 10)) > 1e-6
      )
        continue;
      quote(
        s,
        kind,
        p.price / 100,
        recent(p.price_change_effective_timestamp, now, GB_AGE),
        0.8,
        3,
      );
    }
    out.push(s);
  }
  return unique(out);
}

const ROMANIAN = [
  ["GASOLINE_STANDARD", "petrol"],
  ["DIESEL_STANDARD", "diesel"],
  ["LPG", "lpg"],
] as const;

/** A petrol station can also have EV chargers. Check the product and unit, not is_ev. */
function romania(data: Row, now: number): FeedStation[] {
  if (
    !Array.isArray(data.data) ||
    data.returned !== data.data.length ||
    data.count !== data.returned ||
    !recent(data.generated_at, now, RO_AGE)
  )
    return [];
  const out: FeedStation[] = [];
  for (const item of data.data) {
    const row = fields(item);
    if (typeof row.id !== "number" || !Number.isSafeInteger(row.id) || row.id <= 0) continue;
    const s = station("ro", String(row.id), row.lng, row.lat, row.name, row.brand, row.address);
    if (!s) continue;
    for (const [fuel, kind] of ROMANIAN) {
      const p = fields(fields(row.prices)[fuel]);
      if (p.unit !== "lei/L") continue;
      quote(s, kind, p.price, recent(p.source_updated_at, now, RO_AGE), kind === "lpg" ? 2 : 4, 20);
    }
    if (Object.keys(s.prices).length) out.push(s);
  }
  return unique(out);
}

const CYPRIOT = [
  ["unleaded-95", "petrol"],
  ["unleaded-98", "super98"],
  ["diesel", "diesel"],
] as const;

function cyprus(data: Row, now: number): FeedStation[] {
  if (
    !Array.isArray(data.stations) ||
    data.unit !== "litre" ||
    data.currency !== "EUR" ||
    data.licence !== "CC BY-SA 4.0"
  )
    return [];
  const out: FeedStation[] = [];
  for (const item of data.stations) {
    const row = fields(item);
    if (!Array.isArray(row.flags) || row.flags.length) continue;
    const s = station("cy", row.id, row.lng, row.lat, row.name, row.brand, row.area);
    if (!s) continue;
    for (const [fuel, kind] of CYPRIOT) {
      const snapshot = fields(fields(data.fuels)[fuel]);
      if (snapshot.stale !== false) continue;
      quote(s, kind, fields(row.prices)[fuel], recent(snapshot.lastUpdated, now, CY_AGE), 0.8, 4);
    }
    out.push(s);
  }
  return unique(out);
}

/** The data file has no timestamp. Pin it to the very revision we date. */
function revision(file: Buffer | undefined) {
  const latest = JSON.parse(String(file))[0];
  const sha = latest?.sha;
  if (
    typeof sha !== "string" ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    !String(latest?.commit?.message).startsWith("auto.prices.update.min.")
  )
    throw new Error("expected Gasvaktin price update");
  return { sha, date: latest.commit.committer?.date };
}

function iceland(data: Row, date: unknown, now: number): FeedStation[] {
  const time = recent(date, now, IS_AGE);
  if (!time || !Array.isArray(data.stations)) return [];
  const out: FeedStation[] = [];
  for (const item of data.stations) {
    const row = fields(item);
    const geo = fields(row.geo);
    if (typeof row.key !== "string" || !/^(?:ao|n1|ob|ol|or)_\d+$/.test(row.key)) continue;
    const s = station("is", row.key, geo.lon, geo.lat, row.name, row.company);
    if (!s) continue;
    quote(s, "petrol", row.bensin95, time, 100, 600);
    quote(s, "diesel", row.diesel, time, 100, 600);
    out.push(s);
  }
  return unique(out);
}

const GASVAKTIN_NOTICE = `
The MIT License (MIT)

Copyright (c) 2016 gasvaktin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`.trim();

export const INTERNATIONAL_FEEDS: readonly FuelFeed[] = [
  {
    id: "gb",
    country: "gb",
    timeZone: "Europe/London",
    currency: "GBP",
    instants: true,
    everyMs: HOUR / 2,
    maxPriceAgeMs: GB_AGE,
    maxFeedAgeMs: 6 * HOUR,
    source: {
      name: "FuelCosts.co.uk, UK Government Fuel Finder (OGL 3.0)",
      url: "https://fuelcosts.co.uk/download",
      names: { e10: "Unleaded E10", e5: "Super unleaded E5", diesel: "Diesel B7" },
    },
    urls: ["https://fuelcosts.co.uk/api/stations?view=slim&limit=10000"],
    read: ([json], now = Date.now()) => britain(JSON.parse(String(json)), now),
  },
  {
    id: "ro",
    country: "ro",
    timeZone: "Europe/Bucharest",
    currency: "RON",
    instants: true,
    everyMs: 2 * HOUR,
    maxPriceAgeMs: RO_AGE,
    source: {
      name: "CeCarburant · adapted by OpenWebMap (CC BY 4.0)",
      url: "https://cecarburant.ro",
      names: { petrol: "Benzină standard", diesel: "Motorină standard", lpg: "GPL" },
    },
    urls: ["https://cecarburant.ro/api/v1/preturi?limit=0"],
    read: ([json], now = Date.now()) => romania(JSON.parse(String(json)), now),
  },
  {
    id: "cy",
    country: "cy",
    timeZone: "Asia/Nicosia",
    currency: "EUR",
    instants: true,
    everyMs: 24 * HOUR,
    // Expect the next daily file an hour after today's collection time tomorrow.
    nextPoll: (now, dataAt) => Math.max(now + HOUR, dataAt + 25 * HOUR),
    retryMs: HOUR,
    maxPriceAgeMs: CY_AGE,
    source: {
      name: "CyFuel (www.cyfuel.online), Retail Fuel Price Observatory, Cyprus Ministry of Energy, Commerce and Industry · adapted by OpenWebMap (CC BY-SA 4.0)",
      url: "https://www.cyfuel.online/data/prices.json",
      snapshot: true,
      names: { petrol: "Αμόλυβδη 95", super98: "Αμόλυβδη 98", diesel: "Πετρέλαιο Κίνησης" },
    },
    urls: ["https://www.cyfuel.online/data/prices.json"],
    read: ([json], now = Date.now()) => cyprus(JSON.parse(String(json)), now),
  },
  {
    id: "is",
    country: "is",
    timeZone: "Atlantic/Reykjavik",
    currency: "ISK",
    instants: true,
    everyMs: HOUR,
    maxPriceAgeMs: IS_AGE,
    source: {
      name: "Gasvaktin © 2016 gasvaktin (MIT)",
      url: "https://github.com/gasvaktin/gasvaktin",
      snapshot: true,
      notice: GASVAKTIN_NOTICE,
      names: { petrol: "Bensín 95", diesel: "Dísil" },
    },
    urls: [
      "https://api.github.com/repos/gasvaktin/gasvaktin/commits?path=vaktin/gas.min.json&per_page=1",
      ([file]) =>
        `https://raw.githubusercontent.com/gasvaktin/gasvaktin/${revision(file).sha}/vaktin/gas.min.json`,
    ],
    read: ([file, json], now = Date.now()) =>
      iceland(JSON.parse(String(json)), revision(file).date, now),
  },
];
