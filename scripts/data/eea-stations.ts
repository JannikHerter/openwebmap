/**
 * EEA data flow D, © European Commission, CC BY 4.0. Select the open, fixed sampling points
 * and group them by station. Source, dated snapshot and regeneration: docs/data-sources/weather.md.
 *   node scripts/data/eea-stations.ts DataExtract.csv > apps/places/src/air/eea-stations.jsonl
 */
import { readFileSync } from "node:fs";
import { EEA_COUNTRIES, type EeaSite } from "../../apps/places/src/air/eea-stations.ts";
import { csvRows } from "../../apps/places/src/charging/parse.ts";
import { REGION_BOX } from "../../packages/shared/src/region.ts";

export function eeaSites(csv: string, countries = EEA_COUNTRIES): EeaSite[] {
  const [header, ...rows] = csvRows(csv, ",");
  const fields = header?.map((s) => s.replace(/\s/g, "")) ?? [];
  const column = (name: string) => {
    const index = fields.indexOf(name);
    if (index < 0) throw new Error(`missing EEA column ${name}`);
    return (row: string[]) => row[index]?.trim() ?? "";
  };
  const id = column("AirQualityStationEoICode"),
    name = column("AirQualityStationName");
  const longitude = column("Longitude"),
    latitude = column("Latitude");
  const point = column("SamplingPointId"),
    pollutant = column("AirPollutant");
  const begin = column("OperationalActivityBegin"),
    end = column("OperationalActivityEnd");
  const mobile = column("Mobile"),
    year = column("Year");
  const [west, south, east, north] = REGION_BOX;
  const sites = new Map<string, EeaSite>();
  const ambiguous = new Set<string>();
  const owner = new Map<string, string>();
  for (const row of rows) {
    const eoi = id(row),
      country = eoi.slice(0, 2);
    if (
      !countries.includes(country.toLowerCase()) ||
      !(Number(year(row)) >= 2024) ||
      mobile(row) !== "0" ||
      end(row)
    )
      continue;
    const code = pollutant(row);
    if (!["PM10", "PM2.5", "O3", "NO2"].includes(code)) continue;
    const lon = Number(longitude(row)),
      lat = Number(latitude(row));
    if (!longitude(row) || !(lon >= west && lon <= east && lat >= south && lat <= north)) continue;
    // The pinned EEAaq extract prepends a spatial join (sometimes "NA"). EEA's own
    // country prefix comes from the EoI code, not the municipality containing the sensor.
    const local = point(row).replace(/^(?:[A-Z]{2})\//, "");
    const date = /^(\d\d)\/(\d\d)\/(\d{4}) /.exec(begin(row));
    if (!local || !date || !name(row)) continue;
    const from = `${date[3]}-${date[2]}-${date[1]}`;
    if (!Number.isFinite(Date.parse(from)) || new Date(from).toISOString().slice(0, 10) !== from)
      continue;
    const key = `${country}/${local}`;
    const previous = owner.get(key);
    if (previous && previous !== eoi) {
      ambiguous.add(previous);
      ambiguous.add(eoi);
    }
    owner.set(key, eoi);
    const site: EeaSite = sites.get(eoi) ?? [eoi, name(row).slice(0, 120), lon, lat, []];
    if (lon !== site[2] || lat !== site[3]) ambiguous.add(eoi);
    const existing = site[4].find(([k]) => k === key);
    if (!existing) site[4].push([key, code, from]);
    else if (existing[1] !== code || existing[2] !== from) ambiguous.add(eoi);
    sites.set(eoi, site);
  }
  for (const id of ambiguous) sites.delete(id);
  return [...sites.values()].sort(([a], [b]) => a.localeCompare(b, "en"));
}

if (import.meta.main) {
  const sites = eeaSites(readFileSync(process.argv[2] ?? 0, "utf8"));
  if (!sites.length) throw new Error("no EEA stations");
  for (const site of sites) console.log(JSON.stringify(site));
}
