import { MAX_AGE_MS, POLL_MS } from "./hourly.ts";
import { type Add, concentration, localHour, type Site } from "./observations.ts";

type Get = (url: string, metadata?: boolean) => Promise<string>;

const ooe = "https://www2.land-oberoesterreich.gv.at/imm/jaxrs/";
const pollutants = new Map([
  ["PM10kont", "PM10"],
  ["PM25kont", "PM2.5"],
  ["NO2", "NO2"],
  ["O3", "O3"],
]);

interface AustrianStation {
  code: string;
  langname: string;
  geoLaenge: number;
  geoBreite: number;
}

/** ODV has a validity flag which the JSON export lacks. Request both possible
 * UTC offsets for Vienna and discard ambiguous local times at the autumn change. */
export async function upperAustria(get: Get, add: Add, now: number) {
  const { stationen } = JSON.parse(await get(`${ooe}stationen/json`, true)) as {
    stationen: AustrianStation[];
  };
  const sites = new Map<string, Site>();
  for (const s of stationen)
    sites.set(s.code, {
      id: `AT4${s.code}`,
      name: s.langname,
      lon: s.geoLaenge,
      lat: s.geoBreite,
    });
  const date = (ms: number) => `${new Date(ms).toISOString().slice(0, 13).replace("T", "%20")}:00`;
  const from = date(now - MAX_AGE_MS + POLL_MS);
  const to = date(now + 2 * POLL_MS);
  const data = await get(`${ooe}messwerte/dat?datvon=${from}&datbis=${to}`);
  const hour = localHour("Europe/Vienna");
  let site: Site | undefined;
  let code: string | undefined;
  let factor = 1;
  for (const line of data.split(/\r?\n/)) {
    if (line.startsWith(">")) {
      // Network 04, station, component, channel 01, one-hour mean, unit.
      const header = /^>04(S\d{3})(.{10})01MW1 +([mu]g\/m3) *$/.exec(line);
      site = header?.[1] ? sites.get(header[1]) : undefined;
      code = header?.[2] ? pollutants.get(header[2].trim()) : undefined;
      factor = header?.[3] === "mg/m3" ? 1000 : 1;
      continue;
    }
    // Interval end yyyyMMddHHmm, control stage 1–4, validity 3, value.
    if (!site || !code || !/^\d{10}00[1-4]3/.test(line)) continue;
    const end = hour(
      `${line.slice(0, 4)}-${line.slice(4, 6)}-${line.slice(6, 8)} ${line.slice(8, 10)}:00`,
    );
    add(site, end, code, concentration(line.slice(14)) * factor);
  }
}

const baselApi = "https://data.bs.ch/api/explore/v2.1/catalog/datasets";
const baselCodes = new Map([
  ["100048", "BS100048"],
  ["100049", "CH0017A"],
  ["100050", "CH0029A"],
]);

interface BaselDataset {
  dataset_id: string;
  title: string;
  publisher: string;
  license: string;
}

interface BaselRecord {
  datum_zeit: string;
  geo_point_2d: { lat: number; lon: number } | null;
  pm10_stundenmittelwerte_ug_m3: number | null;
  pm2_5_stundenmittelwerte_ug_m3: number | null;
  no2_stundenmittelwerte_ug_m3: number | null;
  o3_stundenmittelwerte_ug_m3: number | null;
}

/** Basel publishes one dataset per site. Only the two city sites have EoI
 * counterparts, verified against the July E2a time series. */
export async function basel(get: Get, add: Add) {
  const catalog = await get(
    baselApi +
      "?where=title%20like%20%27Luftqualit%C3%A4t%20Station%27&limit=10&select=dataset_id,title,license,publisher",
    true,
  );
  for (const dataset of (JSON.parse(catalog) as { results: BaselDataset[] }).results) {
    const id = baselCodes.get(dataset.dataset_id);
    if (
      !id ||
      dataset.license !== "CC BY 4.0" ||
      dataset.publisher !== "Amt für Umwelt und Energie"
    )
      continue;
    const name = dataset.title.replace(/^Luftqualität Station /, "");
    const url = `${baselApi}/${dataset.dataset_id}/records?order_by=datum_zeit%20desc&limit=5`;
    let rows: BaselRecord[];
    try {
      rows = (JSON.parse(await get(url)) as { results: BaselRecord[] }).results;
    } catch (error) {
      // A missing dataset need not take down its neighbours.
      if (error instanceof Error && error.cause === 404) continue;
      throw error;
    }
    for (const row of rows) {
      // timestamp_text uses a second, misleading clock even in summer.
      if (!row.geo_point_2d || !/T\d\d:00:00(?:Z|\+00:00)$/.test(row.datum_zeit)) continue;
      const end = Date.parse(row.datum_zeit);
      const site = { id, name, lon: row.geo_point_2d.lon, lat: row.geo_point_2d.lat };
      for (const [code, value] of Object.entries({
        PM10: row.pm10_stundenmittelwerte_ug_m3,
        "PM2.5": row.pm2_5_stundenmittelwerte_ug_m3,
        NO2: row.no2_stundenmittelwerte_ug_m3,
        O3: row.o3_stundenmittelwerte_ug_m3,
      }))
        if (typeof value === "number") add(site, end, code, value);
    }
  }
}
