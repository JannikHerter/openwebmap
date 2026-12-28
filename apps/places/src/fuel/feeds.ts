import type { FuelKind, FuelPrices, FuelSource, FuelStation } from "@openwebmap/shared";
import type { PlacesFeedId } from "../feeds.ts";
import { unzipFirst } from "../zip.ts";
import { INTERNATIONAL_FEEDS } from "./international.ts";

/**
 * Open feeds of station prices (docs/data-sources/fuel.md has the licences).
 * The parsers are pure: files and a reference time in, stations out.
 */

/** A station as its feed has it. Times are local (see `wall`) unless the feed gives instants. */
export interface FeedStation {
  /** The publisher's own number. */
  id: string;
  /** Empty when the feed names neither the station nor its brand (France). */
  name: string;
  brand?: string;
  address?: string;
  lngLat: [number, number];
  prices: FuelPrices;
  /** When the station reported each of the prices. */
  times: Partial<Record<FuelKind, number>>;
  /** Fuels sold only with service at this price; the others are the self-service price. */
  served?: FuelKind[];
}

/** The ids that have a line in ../feeds.ts, as `fuel-<id>`. */
type WithStatus<Id> = Id extends `fuel-${infer Fuel}` ? Fuel : never;

/** One feed: where it is, how it is read, and what the apps need to credit and name it. */
export interface FuelFeed {
  /** `fuel-<id>` is its line in `/v1/sources` (../feeds.ts). */
  id: WithStatus<PlacesFeedId>;
  /** ISO code in lower case. */
  country: string;
  timeZone: string;
  /** Not more often than the publisher updates it. */
  everyMs: number;
  /** A shorter retry interval only for feeds where the publisher permits it. */
  retryMs?: number;
  /** A daily publisher's next edition can be due long before a day from startup. */
  nextPoll?: (now: number, dataAt: number) => number;
  source: FuelSource;
  /** Requires currency and snapshot support on both clients. */
  currency?: FuelStation["currency"];
  /** True when times include their zone, so the parser can give actual UTC instants. */
  instants?: boolean;
  maxPriceAgeMs?: number;
  /** A feed may stop updating even though individual prices can stand for weeks. */
  maxFeedAgeMs?: number;
  urls: readonly (string | ((files: Buffer[]) => string))[];
  read: (files: Buffer[], now?: number) => Iterable<FeedStation>;
}

/** "2026-12-18 10:08:17" → that wall clock as if it were UTC; the zone comes in the answer. */
function wall(y?: string, mo?: string, d?: string, h?: string, mi?: string): number | undefined {
  const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi));
  return Number.isFinite(ms) ? ms : undefined;
}

/** A pump price; stations also report 0.001 or 9.999 for "not sold". */
const pumpPrice = (v: number) => (v > 0.2 && v < 5 ? Math.round(v * 1000) / 1000 : undefined);

const squeeze = (s: string | undefined, max: number) =>
  (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function xmlText(s: string): string {
  return s
    .replace(/&#(\d{1,6});/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

const FRENCH: Record<string, FuelKind> = {
  Gazole: "diesel",
  SP95: "e5",
  E10: "e10",
  SP98: "super98",
  E85: "e85",
  GPLc: "lpg",
};

/** France: `<pdv>` elements, positions in 1/100,000 degree. */
export function* parseFrance(xml: string): Generator<FeedStation> {
  for (let at = xml.indexOf("<pdv "); at >= 0; ) {
    const next = xml.indexOf("<pdv ", at + 5);
    const body = xml.slice(at, next < 0 ? undefined : next);
    at = next;
    const head = body.slice(0, body.indexOf(">"));
    const attr = (name: string) => new RegExp(` ${name}="([^"]*)"`).exec(head)?.[1];
    const id = attr("id");
    const lat = Number(attr("latitude") || Number.NaN) / 1e5;
    const lon = Number(attr("longitude") || Number.NaN) / 1e5;
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon) || (!lat && !lon)) continue;
    const prices: FuelPrices = {};
    const times: FeedStation["times"] = {};
    for (const [, name, y, mo, d, h, mi, value] of body.matchAll(
      /<prix nom="([^"]*)" id="\d+" maj="(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)[^"]*" valeur="([\d.]+)"/g,
    )) {
      const kind = FRENCH[name ?? ""];
      const price = pumpPrice(Number(value));
      const time = wall(y, mo, d, h, mi);
      if (!kind || price === undefined || time === undefined) continue;
      prices[kind] = price;
      times[kind] = time;
    }
    const text = (tag: string) =>
      squeeze(xmlText(new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(body)?.[1] ?? ""), 100);
    const place = [attr("cp"), text("ville")].filter(Boolean).join(" ");
    const address = [text("adresse"), place].filter(Boolean).join(", ");
    yield { id, name: "", ...(address ? { address } : {}), lngLat: [lon, lat], prices, times };
  }
}

const ITALIAN: Record<string, FuelKind> = { Benzina: "e5", Gasolio: "diesel", GPL: "lpg" };

/**
 * Italy: two files, the stations and their prices, "|" between the fields. Only the plain
 * fuels: a brand's own ("Blue Diesel", "HiQ Perform+") would stand for the standard one's price.
 */
export function* parseItaly(stations: string, prices: string): Generator<FeedStation> {
  type Reported = Pick<FeedStation, "prices" | "times"> & { served: Set<FuelKind> };
  const byId = new Map<string, Reported>();
  for (const line of lines(prices)) {
    const [id = "", fuel = "", value, self, at = ""] = line.split("|");
    const kind = ITALIAN[fuel];
    const price = pumpPrice(Number(value));
    // "18/12/2026 20:00:06"
    const m = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d)/.exec(at);
    const time = m && wall(m[3], m[2], m[1], m[4], m[5]);
    if (!kind || price === undefined || !time) continue;
    let station = byId.get(id);
    if (!station) {
      station = { prices: {}, times: {}, served: new Set() };
      byId.set(id, station);
    }
    const served = self !== "1";
    // the self-service price is the one on the sign; the price with service only without it
    if (station.prices[kind] !== undefined && served && !station.served.has(kind)) continue;
    station.prices[kind] = price;
    station.times[kind] = time;
    if (served) station.served.add(kind);
    else station.served.delete(kind);
  }
  for (const line of lines(stations)) {
    const cells = line.split("|");
    const reported = byId.get(cells[0] ?? "");
    // a name may have a "|" of its own: the fields after it are counted from the end
    const [street, town, province, latitude, longitude] = cells.slice(-5);
    const lat = Number(latitude || Number.NaN);
    const lon = Number(longitude || Number.NaN);
    if (!reported || cells.length < 10 || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    // "Pompe Bianche": a station without a brand
    const brand = cells[2] === "Pompe Bianche" ? "" : squeeze(cells[2], 60);
    const where = [squeeze(town, 60), province && `(${squeeze(province, 4)})`].filter(Boolean);
    const address = [squeeze(street, 100), where.join(" ")].filter(Boolean).join(", ");
    yield {
      id: cells[0] as string,
      // many names are the company's number for the station ("PV 9342")
      name: brand || squeeze(cells[4], 100),
      ...(brand ? { brand } : {}),
      ...(address ? { address } : {}),
      lngLat: [lon, lat],
      prices: reported.prices,
      times: reported.times,
      ...(reported.served.size ? { served: [...reported.served] } : {}),
    };
  }
}

function* lines(text: string): Generator<string> {
  for (let at = 0; at < text.length; ) {
    const end = text.indexOf("\n", at);
    const stop = end < 0 ? text.length : end;
    yield text.slice(at, stop).trimEnd();
    at = stop + 1;
  }
}

/** DGEG's names. The "especial" ones have additives and cost more: left out, as Italy's. */
const PORTUGUESE: Record<string, FuelKind> = {
  "Gasolina simples 95": "e5",
  "Gasolina 98": "super98",
  "Gasóleo simples": "diesel",
  "GPL Auto": "lpg",
};

/** Portugal: one row per station and fuel. */
export function parsePortugal(json: { resultado?: unknown }): FeedStation[] {
  if (!Array.isArray(json.resultado)) return [];
  const byId = new Map<number, FeedStation>();
  for (const row of json.resultado as Array<Record<string, unknown>>) {
    const kind = PORTUGUESE[String(row.Combustivel)];
    // "1,899 €"
    const price = pumpPrice(Number(/^(\d+),(\d+)/.exec(String(row.Preco))?.slice(1).join(".")));
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)/.exec(String(row.DataAtualizacao));
    const time = m && wall(m[1], m[2], m[3], m[4], m[5]);
    const { Id: id, Latitude: lat, Longitude: lon } = row;
    if (!kind || price === undefined || !time) continue;
    if (typeof id !== "number" || typeof lat !== "number" || typeof lon !== "number") continue;
    let station = byId.get(id);
    if (!station) {
      const text = (key: string, max: number) =>
        typeof row[key] === "string" ? squeeze(row[key], max) : "";
      const brand = row.Marca === "Genérico" ? "" : text("Marca", 60);
      const place = [text("CodPostal", 10), text("Localidade", 60)].filter(Boolean).join(" ");
      const address = [text("Morada", 100), place].filter(Boolean).join(", ");
      station = {
        id: String(id),
        name: text("Nome", 100) || brand,
        ...(brand ? { brand } : {}),
        ...(address ? { address } : {}),
        lngLat: [lon, lat],
        prices: {},
        times: {},
      };
      byId.set(id, station);
    }
    station.prices[kind] = price;
    station.times[kind] = time;
  }
  return [...byId.values()];
}

/**
 * MITECO's columns. "Premium" and "Renovable" ones are other products at other prices: left out.
 * So is "Precio Gasolina 95 E10": 28 of 11,555 stations have one, and the apps' lists show E10
 * as soon as one station has it, which would hide the others' prices.
 */
const SPANISH: ReadonlyArray<readonly [column: string, kind: FuelKind]> = [
  ["Precio Gasolina 95 E5", "e5"],
  ["Precio Gasolina 98 E5", "super98"],
  ["Precio Gasoleo A", "diesel"],
  ["Precio Gases licuados del petróleo", "lpg"],
  ["Precio Gasolina 95 E85", "e85"],
];

/** A sign that names no brand: "Nº 10.935", "13344", "-", "(SIN RÓTULO)", "BLANCA" (white label), "GASOLINERA". */
const NO_SIGN =
  /^(?:N[º°.]*\s*[\d.]+|[^\p{L}]*|\(?SIN (?:R[ÓO]TULO|DETERMINAR|ASIGNAR)\)?|NINGUNO|NADA|NO(?: TIENE| HAY| R[ÓO]TULO)?|(?:ESTACI[ÓO]N )?LIBRE|GASOLINERA|GAS[OÓ]LEOS?(?: B)?|BLANCA|ES|S[IÍ]|(?:ESTACI[ÓO]N|UNIDAD)(?: DE)? SERVICIO)$/iu;

/**
 * Spain: one row per station with a column per fuel, all numbers as text with a comma. No price
 * has a time of its own: they are the ones in force when the file was made ("Fecha").
 */
export function* parseSpain(json: {
  Fecha?: unknown;
  ListaEESSPrecio?: unknown;
}): Generator<FeedStation> {
  // "25/12/2026 9:09:26"
  const m = /^(\d\d?)\/(\d\d?)\/(\d{4}) (\d\d?):(\d\d)/.exec(String(json.Fecha));
  const time = m && wall(m[3], m[2], m[1], m[4], m[5]);
  if (!time || !Array.isArray(json.ListaEESSPrecio)) return;
  for (const row of json.ListaEESSPrecio as Array<Record<string, unknown>>) {
    const text = (key: string, max: number) =>
      typeof row[key] === "string" ? squeeze(row[key], max) : "";
    const number = (key: string) => Number(text(key, 20).replace(",", ".") || Number.NaN);
    const id = text("IDEESS", 20);
    const lat = number("Latitud");
    const lon = number("Longitud (WGS84)");
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon) || (!lat && !lon)) continue;
    const prices: FuelPrices = {};
    const times: FeedStation["times"] = {};
    for (const [column, kind] of SPANISH) {
      const price = pumpPrice(number(column));
      if (price === undefined) continue;
      prices[kind] = price;
      times[kind] = time;
    }
    const sign = text("Rótulo", 60);
    const brand = NO_SIGN.test(sign) ? "" : sign;
    const place = [text("C.P.", 10), text("Localidad", 60)].filter(Boolean).join(" ");
    const address = [text("Dirección", 100), place].filter(Boolean).join(", ");
    yield {
      id,
      name: brand,
      ...(brand ? { brand } : {}),
      ...(address ? { address } : {}),
      lngLat: [lon, lat],
      prices,
      times,
    };
  }
}

const HOUR = 3600_000;
const MB = 1024 * 1024;

export const FUEL_FEEDS: readonly FuelFeed[] = [
  {
    id: "fr",
    country: "fr",
    timeZone: "Europe/Paris",
    // the file is made anew every ten minutes (1 MB)
    everyMs: HOUR / 2,
    retryMs: 10 * 60_000,
    source: {
      name: "Ministère de l’Économie, prix-carburants.gouv.fr (Licence Ouverte 2.0)",
      url: "https://www.prix-carburants.gouv.fr/rubrique/opendata/",
      names: { e5: "SP95", e10: "SP95-E10", super98: "SP98", diesel: "Gazole", lpg: "GPLc" },
    },
    urls: ["https://donnees.roulez-eco.fr/opendata/instantane"],
    read: ([zip]) => parseFrance(unzipFirst(zip as Buffer, 64 * MB).toString("latin1")),
  },
  {
    id: "it",
    country: "it",
    timeZone: "Europe/Rome",
    // once a day, around 9: the prices of the morning before
    everyMs: 3 * HOUR,
    retryMs: 10 * 60_000,
    source: {
      name: "Ministero delle Imprese e del Made in Italy (IODL 2.0)",
      url: "https://www.mimit.gov.it/it/open-data/elenco-dataset/carburanti-prezzi-praticati-e-anagrafica-degli-impianti",
      names: { e5: "Benzina", diesel: "Gasolio", lpg: "GPL" },
      served: "servito",
    },
    urls: [
      "https://www.mimit.gov.it/images/exportCSV/anagrafica_impianti_attivi.csv",
      "https://www.mimit.gov.it/images/exportCSV/prezzo_alle_8.csv",
    ],
    read: ([stations, prices]) => parseItaly(String(stations), String(prices)),
  },
  {
    id: "pt",
    country: "pt",
    timeZone: "Europe/Lisbon",
    // the file isn't compressed (5 MB), most prices change once a week
    everyMs: 3 * HOUR,
    retryMs: 10 * 60_000,
    source: {
      name: "Direção-Geral de Energia e Geologia (DGEG)",
      url: "https://precoscombustiveis.dgeg.gov.pt/",
      names: {
        e5: "Gasolina simples 95",
        super98: "Gasolina 98",
        diesel: "Gasóleo simples",
        lpg: "GPL Auto",
      },
    },
    urls: [
      "https://precoscombustiveis.dgeg.gov.pt/api/PrecoComb/PesquisarPostos?idsTiposComb=&idMarca=&idTipoPosto=&idDistrito=&idsMunicipios=&qtdPorPagina=20000&pagina=1",
    ],
    read: ([json]) => parsePortugal(JSON.parse(String(json))),
  },
  {
    id: "es",
    country: "es",
    timeZone: "Europe/Madrid",
    // made anew every half hour, but 12 MB each time: the server doesn't compress it
    everyMs: 3 * HOUR,
    retryMs: 10 * 60_000,
    source: {
      name: "Ministerio para la Transición Ecológica y el Reto Demográfico (CC BY 4.0)",
      url: "https://catalogo.datosabiertos.miteco.gob.es/catalogo/dataset/902a266d-5ba2-4735-a378-45818ba5a4f4",
      names: {
        e5: "Gasolina 95 E5",
        super98: "Gasolina 98 E5",
        diesel: "Gasóleo A",
        lpg: "GLP",
      },
    },
    urls: [
      "https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/",
    ],
    read: ([json]) => parseSpain(JSON.parse(String(json))),
  },
  ...INTERNATIONAL_FEEDS,
];
