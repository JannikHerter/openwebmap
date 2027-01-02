import type { AirStation } from "@openwebmap/shared";
import { type Bounds, inBounds } from "../region.ts";
import { levelOf, MAX_AGE_MS, POLL_MS } from "./hourly.ts";

export interface Site {
  id: string;
  updated?: string;
  name: string;
  lon: number;
  lat: number;
}

export type Add = (site: Site, end: number, code: string, value: number) => void;

export function concentration(value: string | undefined) {
  return value && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
}

/** One observation time per dot. Never carry yesterday's particles into today's gas reading. */
export async function observations(
  prefix: string,
  source: string,
  license: string,
  bounds: Bounds,
  now: number,
  parse: (add: Add) => void | Promise<void>,
): Promise<AirStation[]> {
  const stations = new Map<string, AirStation>();
  await parse(({ id, name, lon, lat, updated }, end, code, value) => {
    if (
      !id ||
      !name?.trim() ||
      !Number.isFinite(lon) ||
      !Number.isFinite(lat) ||
      !inBounds(bounds, lat, lon) ||
      end % POLL_MS !== 0 ||
      end > now ||
      now - end > MAX_AGE_MS
    )
      return;
    const level = levelOf(code, value);
    if (level === undefined) return;
    const measuredAt = new Date(end).toISOString();
    let s = stations.get(id);
    if (!s || measuredAt > s.measuredAt) {
      s = {
        id: `${prefix}:${id}`,
        name: name.trim().slice(0, 120),
        lon,
        lat,
        measuredAt,
        index: 0,
        source: updated ? `${source} · ${updated}` : source,
        license,
        provisional: true,
        components: [],
      };
      stations.set(id, s);
    }
    if (
      s.measuredAt !== measuredAt ||
      s.lon !== lon ||
      s.lat !== lat ||
      s.components.some((c) => c.code === code)
    )
      return;
    s.components.push({ code, value: Math.round(value * 10) / 10, unit: "µg/m³" });
    s.index = Math.max(s.index, level);
  });
  return [...stations.values()];
}

/** Local clocks without offsets. Skip the missing spring hour and ambiguous autumn hour. */
export function localHour(zone: string) {
  const clock = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone,
    hour: "2-digit",
    hourCycle: "h23",
  });
  const cache = new Map<string, number>();
  return (date: string | undefined): number => {
    if (!date || !/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-4]):00$/.test(date)) return NaN;
    const previous = cache.get(date);
    if (previous !== undefined) return previous;
    const day = Date.parse(date.slice(0, 10));
    if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date.slice(0, 10))
      return NaN;
    const hour = Number(date.slice(11, 13));
    const matches = [1, 2, 3]
      .map((offset) => day + (hour - offset) * POLL_MS)
      .filter((t) => Number(clock.format(t)) === hour % 24);
    const end = matches.length === 1 ? (matches[0] as number) : NaN;
    cache.set(date, end);
    return end;
  };
}
