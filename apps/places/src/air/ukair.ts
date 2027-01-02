import { PHENOMENA, POLL_MS } from "./hourly.ts";
import type { Add, Site } from "./observations.ts";

const londonHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  hourCycle: "h23",
});

const summer = (stamp: number) =>
  Number(londonHour.format(stamp)) !== new Date(stamp).getUTCHours();

/** UK-AIR's archive uses GMT hour ends. SOS interpreted those as London wall time.
 * In spring two readings have the same timestamp. We can't tell which one we got. */
export function ukAirTime(stamp: number): number {
  if (!Number.isFinite(new Date(stamp).getTime())) return NaN;
  if (!summer(stamp)) return stamp;
  return summer(stamp - POLL_MS) ? stamp + POLL_MS : NaN;
}

interface Series {
  uom: string;
  lastValue?: { timestamp: number; value: number };
  parameters?: { phenomenon?: { id?: string } };
  station?: {
    properties?: { label?: string };
    geometry?: { type: string; coordinates?: number[] };
  };
}

const suffixes: Record<string, string> = {
  "8": "-Nitrogen dioxide (air)",
  "7": "-Ozone (air)",
  "5": "-Particulate matter less than 10 micro m (aerosol)",
  "6001": "-Particulate matter less than 2.5 micro m (aerosol)",
};

/** Defra's SOS station and procedure IDs are per pollutant. Group only series with
 * the same site name and a single unambiguous location across all four responses. */
export async function ukAir(get: (url: string) => Promise<string>, add: Add) {
  const sites = new Map<string, Site | null>();
  const readings: { name: string; end: number; code: string; value: number }[] = [];
  for (const [id, suffix] of Object.entries(suffixes)) {
    const url = `https://uk-air.defra.gov.uk/sos-ukair/api/v1/timeseries?phenomenon=${id}&expanded=true`;
    const series = JSON.parse(await get(url)) as Series[];
    const code = PHENOMENA[id]?.code;
    if (!code) continue;
    for (const s of series) {
      const label = s.station?.properties?.label;
      const point = s.station?.geometry;
      if (
        s.parameters?.phenomenon?.id !== id ||
        !label?.endsWith(suffix) ||
        point?.type !== "Point" ||
        !Array.isArray(point.coordinates)
      )
        continue;
      const name = label.slice(0, -suffix.length).trim();
      // UK-AIR sends latitude first, unlike most GeoJSON.
      const [lat, lon] = point.coordinates;
      if (!name || typeof lat !== "number" || typeof lon !== "number") continue;
      const site = sites.get(name);
      if (site === undefined) sites.set(name, { id: name, name, lon, lat });
      else if (site && (site.lat !== lat || site.lon !== lon)) sites.set(name, null);
      if (s.uom === "ug.m-3" && s.lastValue && Number.isFinite(s.lastValue.timestamp))
        readings.push({
          name,
          end: ukAirTime(s.lastValue.timestamp),
          code,
          value: s.lastValue.value,
        });
    }
  }
  for (const r of readings) {
    const site = sites.get(r.name);
    if (site) add(site, r.end, r.code, r.value);
  }
}
