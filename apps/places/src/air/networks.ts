import { childrenOf, parseXml, textOf } from "@openwebmap/shared/xml";
import { csvRows } from "../charging/parse.ts";
import { PHENOMENA, POLL_MS } from "./hourly.ts";
import { type Add, concentration, localHour, type Site } from "./observations.ts";

export function slovenia(xml: string, add: Add) {
  const hour = localHour("Europe/Ljubljana");
  const root = parseXml(xml).children[0];
  if (root?.name !== "arsopodatki" || root.attrs.verzija !== "1.5")
    throw new Error("unknown ARSO format");
  for (const s of childrenOf(root, "postaja")) {
    const id = s.attrs.sifra;
    const name = textOf(s, "merilno_mesto");
    const end = hour(textOf(s, "datum_do"));
    if (!id || !name || end - hour(textOf(s, "datum_od")) !== POLL_MS) continue;
    const site = {
      id,
      name,
      lon: Number(s.attrs.wgs84_dolzina),
      lat: Number(s.attrs.wgs84_sirina),
    };
    for (const code of ["PM2.5", "PM10", "NO2", "O3"]) {
      // A detection limit such as "<2" isn't a concentration.
      add(site, end, code, concentration(textOf(s, code.toLowerCase())));
    }
  }
}

interface Locality {
  Active: boolean;
  LocalityCode: string;
  Name: string;
  Localization: { LonAsNumber: number; LatAsNumber: number };
  MeasuringPrograms: {
    Measurements: {
      IdRegistration: number;
      ComponentCode: string;
      HasRealTimeData: string;
      IsAuthorized: string;
      Interval: string;
      UnitAsASCII: string;
      DateFrom: string;
      DateTo: string | null;
    }[];
  }[];
}

export function czechia(metadata: string, csv: string, add: Add) {
  const registrations = new Map<number, { site: Site; code: string; from: number }>();
  for (const l of JSON.parse(metadata).data.Localities as Locality[]) {
    if (l.Active !== true || !l.LocalityCode || !l.Localization) continue;
    const site = {
      id: l.LocalityCode,
      name: l.Name,
      lon: l.Localization.LonAsNumber,
      lat: l.Localization.LatAsNumber,
    };
    for (const p of l.MeasuringPrograms)
      for (const m of p.Measurements ?? []) {
        if (
          m.IsAuthorized !== "Ano" ||
          m.HasRealTimeData !== "Ano" ||
          m.Interval !== "1h" ||
          m.UnitAsASCII !== "ug/m^3" ||
          m.DateTo !== null
        )
          continue;
        if (registrations.has(m.IdRegistration)) throw new Error("ambiguous ČHMÚ registration");
        registrations.set(m.IdRegistration, {
          site,
          code: m.ComponentCode === "PM2_5" ? "PM2.5" : m.ComponentCode,
          from: Date.parse(m.DateFrom),
        });
      }
  }
  const [header, ...rows] = csvRows(csv, ",");
  if (header?.map((c) => c.trim()).join() !== "idRegistration,startTime,idValueType,value")
    throw new Error("unknown ČHMÚ format");
  for (const row of rows) {
    const [id, time, type, value] = row.map((c) => c.trim());
    const station = registrations.get(Number(id));
    // 8 operational, 9 verified. 10/11 are substituted below-detection values.
    if (!station || !time?.endsWith("Z") || (type !== "8" && type !== "9")) continue;
    const start = Date.parse(time);
    if (start >= station.from)
      add(station.site, start + POLL_MS, station.code, concentration(value));
  }
}

export function madrid(metadata: string, csv: string, add: Add) {
  const [columns, ...sites] = csvRows(metadata);
  const at = (column: string) => columns?.findIndex((c) => c.trim() === column) ?? -1;
  const stations = new Map<string, Site>();
  for (const row of sites) {
    const id = row[at("CODIGO")],
      name = row[at("ESTACION")];
    if (id && name)
      stations.set(id, {
        id,
        name,
        lon: Number(row[at("LONGITUD")]),
        lat: Number(row[at("LATITUD")]),
      });
  }
  const codes: Record<string, string> = { "8": "NO2", "9": "PM2.5", "10": "PM10", "14": "O3" };
  const hour = localHour("Europe/Madrid");
  const [header, ...rows] = csvRows(csv);
  if (header?.[4] !== "PUNTO_MUESTREO" || header[8] !== "H01" || header[55] !== "V24")
    throw new Error("unknown Madrid format");
  for (const row of rows) {
    const [id, kind] = row[4]?.split("_") ?? [];
    const site = stations.get(id ?? "");
    const code = codes[Number(kind)];
    if (!site || !code || Number(kind) !== Number(row[3])) continue;
    const date = row
      .slice(5, 8)
      .map((n) => n.padStart(2, "0"))
      .join("-");
    for (let i = 8; i < 56; i += 2) {
      if (row[i + 1] !== "V") continue;
      add(site, hour(`${date} ${header[i]?.slice(1)}:00`), code, concentration(row[i]));
    }
  }
}

interface ArpaeSite {
  station_id: number;
  eu_code: string | null;
  attiva: string;
  data_inizio: string;
  data_fine: string | null;
  geo_point_3d?: { lat: number; lon: number };
}
interface ArpaeReading {
  station_id: string;
  station_name: string;
  reftime: string;
  parameter_name: string;
  series_name: string;
  parameter_unit: string;
  validity: string;
  visibility_code: number;
  value: number;
}

export function emiliaRomagna(metadata: string, json: string, add: Add) {
  const sites = new Map(
    (JSON.parse(metadata) as ArpaeSite[]).map((s) => [String(s.station_id), s]),
  );
  for (const r of JSON.parse(json)._items as ArpaeReading[]) {
    const s = sites.get(r.station_id);
    // Only the active fixed regional network. Particles include daily series.
    if (
      !s?.eu_code ||
      !/^IT\d{4}[A-Z]$/.test(s.eu_code) ||
      !s.geo_point_3d ||
      s.attiva !== "SI" ||
      s.data_fine !== null ||
      !["NO2", "O3"].includes(r.parameter_name) ||
      r.series_name !== r.parameter_name ||
      r.parameter_unit !== "µg/m³" ||
      !["Non validato", "Validato"].includes(r.validity) ||
      r.visibility_code !== 2 ||
      !r.reftime.endsWith("+01:00")
    )
      continue;
    const end = Date.parse(r.reftime);
    if (end - POLL_MS >= Date.parse(s.data_inizio))
      add(
        { id: s.eu_code, name: r.station_name, ...s.geo_point_3d },
        end,
        r.parameter_name,
        r.value,
      );
  }
}

// Winter samples confirm UTC+2. The API does not say whether it advances in summer.
// While those two clocks disagree, use EEA and do not request the national feed.
const nicosia = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Nicosia",
  hour: "2-digit",
  hourCycle: "h23",
});
export function cyprusStandardTime(t: number) {
  return (
    Number.isFinite(t) && Number(nicosia.format(t)) === new Date(t + 2 * POLL_MS).getUTCHours()
  );
}

interface DliStation {
  name_en: string;
  latitude: string;
  longitude: string;
  pollutants: { date_time: string; [key: `pollutant_${string}`]: { code: string; value: string } };
}

/** The DLI catalogue names the supported station and pollutant IDs and warns that
 * other IDs in the response are unchecked. Concentrations are hourly µg/m³. */
export function cyprus(json: string, add: Add) {
  const hour = localHour("Asia/Nicosia");
  const { data } = JSON.parse(json) as { data: Record<string, DliStation> };
  for (const [key, station] of Object.entries(data)) {
    const id = /^station_(1|2|3|5|7|8|9|10|11)$/.exec(key)?.[1];
    const p = station.pollutants;
    if (!id || !p || !/^\d{4}-\d\d-\d\d \d\d:00:00$/.test(p.date_time)) continue;
    const end = hour(p.date_time.slice(0, 16));
    if (!cyprusStandardTime(end) || !cyprusStandardTime(end - POLL_MS)) continue;
    const site = {
      id,
      name: station.name_en,
      lat: Number(station.latitude),
      lon: Number(station.longitude),
    };
    for (const [number, { code }] of Object.entries(PHENOMENA)) {
      const observation = p[`pollutant_${number}`];
      if (observation?.code === number) add(site, end, code, concentration(observation.value));
    }
  }
}
