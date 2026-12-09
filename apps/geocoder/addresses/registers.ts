/**
 * Parsers for official open address registers (docs/data-sources/addresses.md): each turns one
 * line of a publisher's file into an `Address`, the one format the rest of the pipeline reads
 * (convert.ts writes them as JSONL; the geocoder's `addresses` step conflates them with OSM).
 *
 * Pure functions, no I/O. Coordinates are converted to WGS84 here (ETRS89 is close enough to
 * WGS84 for a geocoder: < 1 m in our region).
 */

export type AddressCountry = "de" | "nl" | "be" | "lu";

/** Street or place names per language; `default` is the one people use locally. */
export interface LocalNames {
  default: string;
  de?: string;
  fr?: string;
  nl?: string;
}

export interface Address {
  /** country code, lower case */
  c: AddressCountry;
  /** street (or, without streets, the hamlet the number belongs to) */
  s: LocalNames;
  /** house number with its suffix, as written ("3a", "12 B", "4-6") */
  n: string;
  pc?: string;
  /** municipality or postal town: what people type after the street */
  city: LocalNames;
  /** village or district within it, if the register names one */
  loc?: string;
  lon: number;
  lat: number;
  /** source id (e.g. "de-bw", "lu"), for statistics and attribution */
  src: string;
}

// ---- coordinates ----

/** ETRS89 / UTM (EPSG:258xx) → longitude, latitude (GRS80; Krüger series, error < 1 mm). */
export function utmToWgs84(east: number, north: number, zone: number): [number, number] {
  const a = 6378137;
  const f = 1 / 298.257222101;
  const k0 = 0.9996;
  const n = f / (2 - f);
  const A = (a / (1 + n)) * (1 + (n * n) / 4 + n ** 4 / 64);
  const beta = [
    n / 2 - (2 / 3) * n * n + (37 / 96) * n ** 3,
    (1 / 48) * n * n + (1 / 15) * n ** 3,
    (17 / 480) * n ** 3,
  ];
  const delta = [
    2 * n - (2 / 3) * n * n - 2 * n ** 3,
    (7 / 3) * n * n - (8 / 5) * n ** 3,
    (56 / 15) * n ** 3,
  ];
  const xi = north / (k0 * A);
  const eta = (east - 500000) / (k0 * A);
  let xi1 = xi;
  let eta1 = eta;
  for (let j = 1; j <= 3; j++) {
    const b = beta[j - 1] ?? 0;
    xi1 -= b * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    eta1 -= b * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const chi = Math.asin(Math.sin(xi1) / Math.cosh(eta1));
  let lat = chi;
  for (let j = 1; j <= 3; j++) lat += (delta[j - 1] ?? 0) * Math.sin(2 * j * chi);
  const lon0 = ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);
  const lon = lon0 + Math.atan(Math.sinh(eta1) / Math.cos(xi1));
  return [round7((lon * 180) / Math.PI), round7((lat * 180) / Math.PI)];
}

function round7(v: number): number {
  return Math.round(v * 1e7) / 1e7;
}

/** Inside the four countries' box (a wrong zone or swapped columns lands far outside). */
export function inRegion(lon: number, lat: number): boolean {
  return lon > 2.3 && lon < 15.2 && lat > 47.2 && lat < 55.2;
}

// ---- text ----

/**
 * Street names as people write them: some registers abbreviate ("Ückendorfer Str.",
 * "Kölnstr."); OSM and the geocoder's index spell them out.
 */
export function expandStreet(s: string): string {
  return s
    .trim()
    .replace(/\s+/g, " ")
    .replace(/(\p{L})str\.(?=\s|$|-)/gu, "$1straße")
    .replace(/(^|[\s-])Str\.(?=\s|$|-)/gu, "$1Straße")
    .replace(/(^|[\s-])Pl\.(?=\s|$)/gu, "$1Platz");
}

/** "Stadt Chemnitz" → "Chemnitz", "Gemeinde Wahlstedt" → "Wahlstedt" (Saxony's municipality names). */
export function municipalityName(s: string): string {
  return s
    .trim()
    .replace(
      /^(Stadt|Gemeinde|Markt|Große Kreisstadt|Kreisfreie Stadt|Hansestadt|Universitätsstadt)\s+/u,
      "",
    )
    .replace(/,\s*(Stadt|Gemeinde|Markt)$/u, "");
}

/**
 * House number and suffix in one string, as OSM writes them: ("3", "a") → "3a", ("18", "2")
 * → "18/2" (Baden-Württemberg's sub-numbers), ("12", "1/2") → "12 1/2".
 */
export function houseNumber(number: string, suffix = ""): string {
  const n = number.trim().replace(/^0+(?=\d)/, "");
  const s = suffix.trim();
  if (!s) return n;
  if (/^\p{L}{1,2}$/u.test(s)) return `${n}${s.toLowerCase()}`;
  if (/^\d{1,3}$/.test(s)) return `${n}/${s}`;
  return `${n} ${s}`;
}

/** "Steinenberg (Tüb.)" → "Steinenberg": registers tell same-named streets apart in brackets. */
export function stripQualifier(s: string): string {
  return s.replace(/\s*\([^)]*\)\s*$/u, "").trim() || s;
}

/** Splits one CSV line (quotes with "" escapes; no line breaks inside fields). */
export function splitCsv(line: string, sep = ","): string[] {
  if (!line.includes('"')) return line.split(sep);
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

// ---- formats ----

/** A parser keeps state between lines (the header's column positions). */
export interface Parser {
  /** one line (without its line break) → an address, or undefined to skip it */
  line(line: string): Address | undefined;
}

/**
 * HK-DE "Hauskoordinaten Deutschland" text files of the German states (AdV format, `;`
 * separated, with or without a header line): nba;oid;qua;landschl;land;regbezschl;regbez;
 * kreisschl;kreis;gmdschl;gmd;ottschl;ott;strschl;str;hnr;adz;zone;ostwert;nordwert
 * [;postplz;postonm;postonmzus;postott[;poststr]][;aud]. NRW's "Gebäudereferenzen" use the
 * same first 20 columns. Quality `qua`: A = in the building, B = on the parcel (both kept);
 * R = only approximate and C = a building without an official number (BW, NRW, RP give those
 * pseudo numbers like 17656687 or 9998, NRW also a "Pseudostraße") are skipped.
 */
export function hkDeParser(
  src: string,
  opts: { zone?: number; cityFromState?: string } = {},
): Parser {
  return {
    line(line) {
      if (line.startsWith("nba;") || line.trim() === "") return undefined;
      const f = line.split(";");
      if (f.length < 20) return undefined;
      const [, , qua, , , , , , , , gmd, , ott, , str, hnr, adz, zone, ost, nord] = f;
      // a house number is a few digits; longer ones are identifiers that leaked into the column
      if (qua !== "A" && qua !== "B") return undefined;
      if (!str || str === "Pseudostraße" || !hnr || !/^\d{1,5}$/.test(hnr.trim())) return undefined;
      const z = opts.zone ?? Number(zone);
      const e = Number(ost);
      const n = Number(nord);
      if (!(z > 0) || !Number.isFinite(e) || !Number.isFinite(n)) return undefined;
      // some states write the zone in front of the easting (32481743.29)
      const [lon, lat] = utmToWgs84(e > 1e7 ? e % 1e6 : e, n, z);
      if (!inRegion(lon, lat)) return undefined;
      const pc = f[20]?.trim();
      const postTown = f[21]?.trim();
      const city = opts.cityFromState ?? (postTown || municipalityName(gmd ?? ""));
      const district = (ott ?? "").trim();
      const a: Address = {
        c: "de",
        s: { default: stripQualifier(expandStreet(str)) },
        n: houseNumber(hnr, adz),
        city: { default: city },
        lon,
        lat,
        src,
      };
      if (pc && /^\d{5}$/.test(pc)) a.pc = pc;
      if (district && district !== city) a.loc = district;
      return a;
    },
  };
}

/**
 * Luxembourg, "Adresses géoréférencées (BD-Adresses)" CSV of the Administration du cadastre
 * et de la topographie (CC0): rue;numero;localite;code_postal;id_caclr_rue;id_caclr_bat;
 * lat_wgs84;lon_wgs84;…;commune;lau2
 */
export function luParser(src = "lu"): Parser {
  let col: Record<string, number> | undefined;
  return {
    line(line) {
      const f = splitCsv(line.replace(/^﻿/, ""), ";");
      if (!col) {
        col = Object.fromEntries(f.map((name, i) => [name.trim(), i]));
        return undefined;
      }
      const get = (k: string) => f[col?.[k] ?? -1]?.trim() ?? "";
      const street = get("rue");
      const number = get("numero");
      const lat = Number(get("lat_wgs84"));
      const lon = Number(get("lon_wgs84"));
      if (!street || !number || !inRegion(lon, lat)) return undefined;
      const a: Address = {
        c: "lu",
        s: { default: street },
        n: houseNumber(number),
        city: { default: get("localite") },
        lon: round7(lon),
        lat: round7(lat),
        src,
      };
      const pc = get("code_postal");
      if (/^\d{4}$/.test(pc)) a.pc = pc;
      const commune = get("commune");
      if (commune && commune !== a.city.default) a.loc = commune;
      return a;
    },
  };
}

/**
 * Belgium, BeST addresses as FPS BOSA's per-region CSV ("openaddress-be*.csv", CC BY 4.0):
 * EPSG:3812_x,EPSG:3812_y,EPSG:4326_lat,EPSG:4326_lon,address_id,box_number,house_number,
 * municipality_id,municipality_name_de/fr/nl,postcode,postname_fr/nl,street_id,
 * streetname_de/fr/nl,region_code,status. One line per box (flat): the caller dedupes by
 * street and number (convert.ts keeps the first). Only `current` addresses.
 */
export function bestParser(src: string): Parser {
  let col: Record<string, number> | undefined;
  return {
    line(line) {
      const f = splitCsv(line);
      if (!col) {
        col = Object.fromEntries(f.map((name, i) => [name.trim(), i]));
        return undefined;
      }
      const get = (k: string) => f[col?.[k] ?? -1]?.trim() ?? "";
      if (get("status") !== "current") return undefined;
      const region = get("region_code");
      const lat = Number(get("EPSG:4326_lat"));
      const lon = Number(get("EPSG:4326_lon"));
      const number = get("house_number");
      if (!number || !inRegion(lon, lat)) return undefined;
      const s = localNames(
        region,
        stripQualifier(get("streetname_nl")),
        stripQualifier(get("streetname_fr")),
        stripQualifier(get("streetname_de")),
      );
      const city = localNames(
        region,
        get("municipality_name_nl"),
        get("municipality_name_fr"),
        get("municipality_name_de"),
      );
      if (!s || !city) return undefined;
      const a: Address = { c: "be", s, n: houseNumber(number), city, lon, lat, src };
      const pc = get("postcode");
      if (/^\d{4}$/.test(pc)) a.pc = pc;
      // the postal name, if it is another place than the municipality (a merged village)
      const post =
        (region === "BE-VLG" ? get("postname_nl") : get("postname_fr")) || get("postname_nl");
      const loc = post.split("/").pop()?.trim();
      if (loc && norm(loc) !== norm(city.default)) a.loc = titleCase(loc);
      return a;
    },
  };
}

/** The local default of a Belgian name: Dutch in Flanders, French in Wallonia (German where only that exists), French in Brussels. */
function localNames(region: string, nl: string, fr: string, de: string): LocalNames | undefined {
  const def = region === "BE-VLG" ? nl || fr : region === "BE-WAL" ? fr || de || nl : fr || nl;
  if (!def) return undefined;
  const out: LocalNames = { default: def };
  if (nl && nl !== def) out.nl = nl;
  if (fr && fr !== def) out.fr = fr;
  if (de && de !== def) out.de = de;
  return out;
}

function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** "HERSELT" → "Herselt", "SINT-NIKLAAS" → "Sint-Niklaas" (BOSA's postal names are upper case). */
function titleCase(s: string): string {
  if (s !== s.toUpperCase()) return s;
  return s
    .toLowerCase()
    .replace(/(^|[\s\-'(])(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase());
}
