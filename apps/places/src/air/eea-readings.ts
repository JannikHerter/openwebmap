import type { AirStation } from "@openwebmap/shared";
import { parquetMetadata, parquetReadObjects } from "hyparquet";
import { unzipFirst } from "../zip.ts";
import type { EeaSite } from "./eea-stations.ts";
import { levelOf, MAX_AGE_MS, PHENOMENA } from "./hourly.ts";

const HOUR = 3600_000;

export async function eeaRows(zip: Buffer) {
  const bytes = unzipFirst(zip, 8 * 1024 * 1024, "E2a/data.parquet");
  const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer;
  const metadata = parquetMetadata(file);
  if (
    metadata.num_rows > 60000n ||
    metadata.row_groups.reduce((n, g) => n + g.total_byte_size, 0n) > 32n * 1024n * 1024n
  )
    throw new Error("EEA table too large");
  return parquetReadObjects({
    file,
    metadata,
    columns: [
      "Samplingpoint",
      "Pollutant",
      "Unit",
      "AggType",
      "Start",
      "End",
      "Validity",
      "Verification",
      "Value",
    ],
  });
}

/** One time per station, so an older pollutant never inherits a newer timestamp. */
export function eeaReadings(
  sites: EeaSite[],
  rows: Record<string, unknown>[],
  now: number,
): AirStation[] {
  const points = new Map<string, { site: EeaSite; code: string; from: number }>();
  for (const site of sites) {
    for (const [key, code, from] of site[4]) {
      // The register has local operating dates. Exclude the whole opening day.
      points.set(key, { site, code, from: Date.parse(from) + 24 * HOUR });
    }
  }
  const stations = new Map<string, AirStation>();
  for (const row of rows) {
    const { Samplingpoint, Pollutant, Start, End, Value, Unit, AggType, Validity, Verification } =
      row;
    if (
      typeof Samplingpoint !== "string" ||
      typeof Pollutant !== "number" ||
      Unit !== "ug.m-3" ||
      AggType !== "hour" ||
      // Flag 4 is valid ozone under CCQM.O3.2019. Flags 2 and 3 are below detection.
      (Validity !== 1 && !(Validity === 4 && Pollutant === 7)) ||
      (Verification !== 1 && Verification !== 2 && Verification !== 3) ||
      typeof Value !== "number" ||
      !Number.isFinite(Value) ||
      Value < 0 ||
      !(Start instanceof Date) ||
      !(End instanceof Date)
    )
      continue;
    const end = End.getTime() - HOUR;
    if (
      End.getTime() - Start.getTime() !== HOUR ||
      end % HOUR !== 0 ||
      end > now ||
      now - end > MAX_AGE_MS
    )
      continue;
    const point = points.get(Samplingpoint);
    if (!point || PHENOMENA[Pollutant]?.code !== point.code || end - HOUR < point.from) continue;
    const [id, name, lon, lat] = point.site;
    const measuredAt = new Date(end).toISOString();
    let station = stations.get(id);
    if (!station || measuredAt > station.measuredAt) {
      station = {
        id: `eea:${id}`,
        name,
        lon,
        lat,
        measuredAt,
        components: [],
        index: 0,
        source: "EEA",
        license: "CC BY 4.0",
        provisional: true,
      };
      stations.set(id, station);
    }
    if (station.measuredAt !== measuredAt || station.components.some((c) => c.code === point.code))
      continue;
    station.components.push({
      code: point.code,
      value: Math.round(Value * 10) / 10,
      unit: "µg/m³",
    });
    station.index = Math.max(station.index, levelOf(point.code, Value) ?? 0);
  }
  return [...stations.values()];
}
