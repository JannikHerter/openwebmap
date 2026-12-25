import type { PlacesFeedId } from "../feeds.ts";
import type { TideMoment, TideStation } from "./near.ts";

/**
 * The publishers of predictions for tide gauges: their formats, as pure functions, and what to ask
 * them. Norway's answers for a place instead (kartverket.ts). docs/data-sources/tides.md
 */

const DAY = 86_400_000;

/** Gets an address (with a JSON body: posts it); null for an empty answer. */
export type GetJson = (url: string, body?: unknown) => Promise<unknown>;

export interface TideSource {
  feed: PlacesFeedId;
  /** Read while the map has one of these. */
  countries: readonly string[];
  datum: string;
  /** The credit in the apps. */
  credit: string;
  /** How often it is asked: predictions are made a year ahead, Germany's API has six days. */
  everyMs: number;
  load(get: GetJson, now: number): Promise<TideStation[]>;
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const nameOf = (v: unknown) => String(v ?? "").slice(0, 120);
/** A number, also one written as text; null for anything else (an empty text too). */
const numberOf = (v: unknown): number | null =>
  (typeof v === "number" || (typeof v === "string" && v.trim())) && Number.isFinite(Number(v))
    ? Number(v)
    : null;

/** Only stations with a place and a time, their events in order and each once. */
function clean(stations: Iterable<TideStation>): TideStation[] {
  const out: TideStation[] = [];
  for (const s of stations) {
    if (!Number.isFinite(s.lon) || !Number.isFinite(s.lat) || !s.name) continue;
    const events = s.events.filter(([t]) => Number.isFinite(t)).sort((a, b) => a[0] - b[0]);
    s.events = events.filter((e, i) => e[0] !== events[i - 1]?.[0]);
    if (s.events.length) out.push(s);
  }
  return out;
}

// --- Germany: Bundesamt für Seeschifffahrt und Hydrographie ------------------------------------

const BSH_URL =
  "https://gdi.bsh.de/ldproxy/rest/services/WaterLevelForecast/collections/waterlevelforecastdata/items?f=json&lang=en&limit=1000&region=north_sea";

interface BshFeature {
  id?: string;
  geometry?: { coordinates?: number[] };
  properties?: {
    gauge_label?: string;
    chartdatum_relative_to_gaugezero?: number;
    high_water_low_water?: Array<{
      event_timestamp?: string;
      event?: string;
      tidal_prediction_value?: string | number;
    }>;
  };
}

/** The heights come from the gauge's own zero: from the chart's, where the publisher has it. */
export function parseBsh(answer: unknown): TideStation[] {
  return clean(
    list((answer as { features?: unknown })?.features).map((feature) => {
      const { id, geometry, properties: p } = feature as BshFeature;
      const zero = numberOf(p?.chartdatum_relative_to_gaugezero);
      return {
        id: `bsh:${id}`,
        name: nameOf(p?.gauge_label),
        lon: Number(geometry?.coordinates?.[0]),
        lat: Number(geometry?.coordinates?.[1]),
        events: list(p?.high_water_low_water)
          .map((e) => e as NonNullable<NonNullable<typeof p>["high_water_low_water"]>[number])
          .filter((e) => e.event === "HW" || e.event === "NW")
          .map((e): TideMoment => {
            const h = numberOf(e.tidal_prediction_value);
            return [
              // "2026-12-25 12:46:00+01:00"
              Date.parse(String(e.event_timestamp).replace(" ", "T")),
              e.event === "HW",
              h === null || zero === null ? null : h - zero,
            ];
          }),
      };
    }),
  );
}

// --- The Netherlands: Rijkswaterstaat ----------------------------------------------------------

const RWS = "https://ddapi20-waterwebservices.rijkswaterstaat.nl";
/** Highs and lows computed from the harmonic analysis ("getijextreem berekend"). */
const RWS_COMPUTED = "GETETBRKD2";

interface RwsCatalogue {
  AquoMetadataLijst?: Array<{
    AquoMetadata_MessageID?: number;
    Grootheid?: { Code?: string };
    Groepering?: { Code?: string };
    Hoedanigheid?: { Code?: string };
    ProcesType?: string;
  }>;
  AquoMetadataLocatieLijst?: Array<{
    AquoMetaData_MessageID?: number;
    Locatie_MessageID?: number;
  }>;
  LocatieLijst?: Array<{
    Locatie_MessageID?: number;
    Code?: string;
    Naam?: string;
    Lat?: number;
    Lon?: number;
  }>;
}

export interface RwsLocation {
  code: string;
  name: string;
  lon: number;
  lat: number;
}

/** The locations with predicted highs and lows above NAP, from the catalogue. */
export function parseRwsLocations(catalogue: unknown): RwsLocation[] {
  const c = catalogue as RwsCatalogue;
  const wanted = new Set(
    list(c?.AquoMetadataLijst)
      .map((m) => m as NonNullable<RwsCatalogue["AquoMetadataLijst"]>[number])
      .filter(
        (m) =>
          m.Grootheid?.Code === "WATHTE" &&
          m.Groepering?.Code === RWS_COMPUTED &&
          m.Hoedanigheid?.Code === "NAP" &&
          m.ProcesType === "astronomisch",
      )
      .map((m) => m.AquoMetadata_MessageID),
  );
  const at = new Set(
    list(c?.AquoMetadataLocatieLijst)
      .map((l) => l as NonNullable<RwsCatalogue["AquoMetadataLocatieLijst"]>[number])
      .filter((l) => wanted.has(l.AquoMetaData_MessageID))
      .map((l) => l.Locatie_MessageID),
  );
  return list(c?.LocatieLijst)
    .map((l) => l as NonNullable<RwsCatalogue["LocatieLijst"]>[number])
    .filter((l) => at.has(l.Locatie_MessageID) && l.Code)
    .map((l) => ({
      code: String(l.Code),
      name: nameOf(l.Naam),
      lon: Number(l.Lon),
      lat: Number(l.Lat),
    }));
}

interface RwsSeries {
  AquoMetadata?: {
    Typering?: { Code?: string };
    Grootheid?: { Code?: string };
    Hoedanigheid?: { Code?: string };
  };
  MetingenLijst?: Array<{
    Tijdstip?: string;
    Meetwaarde?: { Waarde_Alfanumeriek?: string; Waarde_Numeriek?: number };
    WaarnemingMetadata?: { Kwaliteitswaardecode?: string };
  }>;
}

/** Two series: whether each is a high ("hoogwater") or a low ("laagwater"), and its height. */
export function parseRws({ code, name, lon, lat }: RwsLocation, answer: unknown): TideStation {
  const heights = new Map<string, number | null>();
  const events: TideMoment[] = [];
  const series = list(
    (answer as { WaarnemingenLijst?: unknown })?.WaarnemingenLijst,
  ) as RwsSeries[];
  const points = (which: (m: NonNullable<RwsSeries["AquoMetadata"]>) => boolean) =>
    series
      .filter((s) => s.AquoMetadata && which(s.AquoMetadata))
      .flatMap((s) => s.MetingenLijst ?? [])
      // 99: no value
      .filter((p) => p.WaarnemingMetadata?.Kwaliteitswaardecode !== "99");
  for (const p of points((m) => m.Grootheid?.Code === "WATHTE" && m.Hoedanigheid?.Code === "NAP"))
    heights.set(String(p.Tijdstip), numberOf(p.Meetwaarde?.Waarde_Numeriek));
  for (const p of points((m) => m.Typering?.Code === "GETETTPE")) {
    const kind = p.Meetwaarde?.Waarde_Alfanumeriek;
    if (kind !== "hoogwater" && kind !== "laagwater") continue;
    const time = String(p.Tijdstip);
    events.push([Date.parse(time), kind === "hoogwater", heights.get(time) ?? null]);
  }
  return { id: `rws:${code}`, name, lon, lat, events };
}

async function loadRws(get: GetJson, now: number): Promise<TideStation[]> {
  const locations = parseRwsLocations(
    await get(`${RWS}/METADATASERVICES/OphalenCatalogus`, {
      CatalogusFilter: {
        Grootheden: true,
        Groeperingen: true,
        Hoedanigheden: true,
        ProcesTypes: true,
      },
    }),
  );
  const stations: TideStation[] = [];
  // one after the other: a hundred small requests a week
  for (const location of locations) {
    const answer = await get(`${RWS}/ONLINEWAARNEMINGENSERVICES/OphalenWaarnemingen`, {
      Locatie: { Code: location.code },
      AquoPlusWaarnemingMetadata: {
        AquoMetadata: { Groepering: { Code: RWS_COMPUTED }, ProcesType: "astronomisch" },
      },
      Periode: {
        Begindatumtijd: new Date(now - DAY).toISOString().replace("Z", "+00:00"),
        Einddatumtijd: new Date(now + AHEAD).toISOString().replace("Z", "+00:00"),
      },
    });
    // (nothing for some: listed, but not predicted any more)
    if (answer) stations.push(parseRws(location, answer));
  }
  return clean(stations);
}

// --- Ireland: Marine Institute -----------------------------------------------------------------

/** The rows of an ERDDAP table; the heights are above Ordnance Datum Malin, in metres. */
export function parseMarineInstitute(answer: unknown): TideStation[] {
  const table = (answer as { table?: { columnNames?: string[]; rows?: unknown[][] } })?.table;
  const column = (name: string) => table?.columnNames?.indexOf(name) ?? -1;
  const [id, lon, lat, time, kind, level] = [
    "stationID",
    "longitude",
    "latitude",
    "time",
    "tide_time_category",
    "Water_Level_ODMalin",
  ].map(column) as [number, number, number, number, number, number];
  const stations = new Map<string, TideStation>();
  for (const row of list(table?.rows) as unknown[][]) {
    const code = String(row[id] ?? "");
    if (!code || (row[kind] !== "HIGH" && row[kind] !== "LOW")) continue;
    let station = stations.get(code);
    if (!station) {
      station = {
        id: `mi:${code}`,
        name: nameOf(code.replaceAll("_", " ")),
        lon: Number(row[lon]),
        lat: Number(row[lat]),
        events: [],
      };
      stations.set(code, station);
    }
    const metres = numberOf(row[level]);
    station.events.push([
      Date.parse(String(row[time])),
      row[kind] === "HIGH",
      metres === null ? null : metres * 100,
    ]);
  }
  return clean(stations.values());
}

// --- Denmark and the Faroes: Danmarks Meteorologiske Institut ----------------------------------

const DMI = "https://opendataapi.dmi.dk/v2/oceanObs/collections";
/** Denmark and the Faroes; the API has Greenland's too. */
const DMI_BOX = "-8,54,16,63";

interface DmiFeature {
  geometry?: { coordinates?: number[] };
  properties?: {
    stationId?: string;
    name?: string;
    lowAstronomicalTide?: number;
    predictionType?: string;
    predictionTime?: string;
    value?: number;
  };
}

/**
 * The heights and the lowest astronomical tide are measured from the same level, which the API
 * doesn't name: the difference is the height above the lowest tide.
 */
export function parseDmi(stations: unknown, predictions: unknown): TideStation[] {
  const features = (answer: unknown) =>
    list((answer as { features?: unknown })?.features) as DmiFeature[];
  const known = new Map<string, TideStation & { lowest: number | null }>();
  for (const { geometry, properties: p } of features(stations))
    known.set(String(p?.stationId), {
      id: `dmi:${p?.stationId}`,
      name: nameOf(p?.name),
      lon: Number(geometry?.coordinates?.[0]),
      lat: Number(geometry?.coordinates?.[1]),
      lowest: numberOf(p?.lowAstronomicalTide),
      events: [],
    });
  for (const { properties: p } of features(predictions)) {
    const station = known.get(String(p?.stationId));
    if (!station || (p?.predictionType !== "maximum" && p?.predictionType !== "minimum")) continue;
    const h = numberOf(p.value);
    station.events.push([
      Date.parse(String(p.predictionTime)),
      p.predictionType === "maximum",
      h === null || station.lowest === null ? null : h - station.lowest,
    ]);
  }
  return clean([...known.values()].map(({ lowest: _, ...station }) => station));
}

/** How far ahead a weekly answer goes. */
const AHEAD = 30 * DAY;
const WEEK = 7 * DAY;

export const TIDE_SOURCES: readonly TideSource[] = [
  {
    feed: "tides-de",
    countries: ["de"],
    datum: "CD",
    credit: "Bundesamt für Seeschifffahrt und Hydrographie (CC BY 4.0)",
    everyMs: DAY / 2,
    load: async (get) => parseBsh(await get(BSH_URL)),
  },
  {
    feed: "tides-nl",
    countries: ["nl"],
    datum: "NAP",
    credit: "Rijkswaterstaat",
    everyMs: WEEK,
    load: loadRws,
  },
  {
    feed: "tides-ie",
    countries: ["ie"],
    datum: "OD Malin",
    credit: "Marine Institute (CC BY 4.0)",
    everyMs: WEEK,
    load: async (get, now) => {
      const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
      return parseMarineInstitute(
        await get(
          `https://erddap.marine.ie/erddap/tabledap/IMI_TidePrediction_HighLow.json?stationID,longitude,latitude,time,tide_time_category,Water_Level_ODMalin&time%3E=${day(now - DAY)}&time%3C=${day(now + AHEAD)}`,
        ),
      );
    },
  },
  {
    feed: "tides-dk",
    countries: ["dk", "fo"],
    datum: "LAT",
    credit: "Danmarks Meteorologiske Institut (CC BY 4.0)",
    everyMs: WEEK,
    load: async (get, now) => {
      const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+/, "");
      const query = `bbox=${DMI_BOX}&limit=300000`;
      return parseDmi(
        await get(`${DMI}/tidewaterstation/items?${query}`),
        await get(
          `${DMI}/tidewater/items?${query}&predictionType=minimum_maximum&datetime=${iso(now - DAY)}/${iso(now + AHEAD)}`,
        ),
      );
    },
  },
];
