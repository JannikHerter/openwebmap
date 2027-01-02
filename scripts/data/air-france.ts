/**
 * Extract active mainland fixed sampling points from LCSQA's Dataset D (Licence Ouverte 2.0).
 * Pass the SamplingPoints sheet as CSV. See docs/data-sources/weather.md.
 */
import { readFileSync } from "node:fs";
import { PHENOMENA } from "../../apps/places/src/air/hourly.ts";
import { csvRows } from "../../apps/places/src/charging/parse.ts";

export function frenchPoints(csv: string) {
  const [header, ...rows] = csvRows(csv, ",");
  const column = (key: string) => {
    const i = header?.indexOf(key) ?? -1;
    if (i < 0) throw new Error(`Missing LCSQA column ${key}`);
    return (row: string[]) => row[i]?.trim() ?? "";
  };
  const id = column("Broader"),
    property = column("ObservedProperty"),
    type = column("AssessmentType");
  const start = column("OperationalActivityBegin"),
    end = column("OperationalActivityEnd");
  const begin = column("ObservingBegin"),
    stop = column("ObservingEnd");
  const crs = column("SRSName"),
    longitude = column("Longitude"),
    latitude = column("Latitude");
  const points = new Map<string, [string, string, number, number, string]>();
  const ambiguous = new Set<string>();
  for (const row of rows) {
    if (
      end(row) ||
      stop(row) ||
      !type(row).endsWith("/fixed") ||
      crs(row) !== "urn:ogc:def:crs:EPSG::4326"
    )
      continue;
    const site = /\/STA-(FR\d{5})$/.exec(id(row))?.[1];
    const code = PHENOMENA[property(row).split("/").at(-1) ?? ""]?.code;
    const lon = Number(longitude(row)),
      lat = Number(latitude(row));
    if (!site || !code || !longitude(row) || !(lon >= -6 && lon <= 10 && lat >= 41 && lat <= 52))
      continue;
    const from = Math.max(Date.parse(start(row)), Date.parse(begin(row)));
    if (!Number.isFinite(from)) continue;
    const key = site + code;
    const point: [string, string, number, number, string] = [
      site,
      code,
      lon,
      lat,
      new Date(from).toISOString(),
    ];
    const old = points.get(key);
    if (old && JSON.stringify(old) !== JSON.stringify(point)) ambiguous.add(key);
    points.set(key, point);
  }
  for (const key of ambiguous) points.delete(key);
  return [...points.values()];
}

if (import.meta.main) {
  const points = frenchPoints(readFileSync(process.argv[2] ?? 0, "utf8"));
  if (!points.length) throw new Error("no French sampling points");
  for (const p of points) console.log(JSON.stringify(p));
}
