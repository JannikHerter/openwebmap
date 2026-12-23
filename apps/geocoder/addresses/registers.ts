/**
 * Parsers for official open address registers (docs/data-sources/addresses.md): each turns one
 * line of a publisher's file into an `Address`, the one format the rest of the pipeline reads
 * (convert.ts writes them as JSONL; the geocoder's `addresses` step conflates them with OSM).
 *
 * Pure functions, no I/O. Coordinates are converted to WGS84 here (ETRS89 is close enough to
 * WGS84 for a geocoder: < 1 m in our region; Austria's MGI and Switzerland's CH1903+ are
 * datum-shifted).
 */

import type { OvertureCountry } from "./overture.ts";

/** The countries with a register of their own here, and those we take from Overture. */
export type AddressCountry = "de" | "nl" | "be" | "lu" | "at" | "ch" | "li" | OvertureCountry;

/** Street or place names per language; `default` is the one people use locally. */
export interface LocalNames {
  default: string;
  de?: string;
  fr?: string;
  nl?: string;
  /** Istria's streets have a Croatian and an Italian name */
  hr?: string;
  it?: string;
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

/**
 * Inside the region's box, DE NL BE LU AT CH LI (a wrong zone or swapped columns lands far
 * outside).
 */
export function inRegion(lon: number, lat: number): boolean {
  return lon > 2.3 && lon < 17.3 && lat > 45.7 && lat < 55.2;
}

const DEG = Math.PI / 180;

/**
 * Austria's MGI / Gauss-Krüger zones (EPSG:31254 West, 31255 Central, 31256 East: central
 * meridians 10°20', 13°20', 16°20' E, false northing −5,000 km, Bessel ellipsoid) → WGS84:
 * the inverse projection, then MGI's 7-parameter shift (EPSG:1618, position vector, as
 * PROJ's towgs84). Checked against GDAL: within 0.8 m (the most west of 16°20′ in GK East).
 */
export function mgiGkToWgs84(
  east: number,
  north: number,
  epsg: number,
): [number, number] | undefined {
  const lon0 = { 31254: 10 + 1 / 3, 31255: 13 + 1 / 3, 31256: 16 + 1 / 3 }[epsg];
  if (lon0 === undefined) return undefined;
  const [lon, lat] = tmInverse(east, north + 5_000_000, lon0, 6377397.155, 1 / 299.1528128);
  return helmertToWgs84(
    lon,
    lat,
    6377397.155,
    1 / 299.1528128,
    [577.326, 90.129, 463.919, 5.137, 1.474, 5.297, 2.4232],
  );
}

/** Transverse Mercator (scale 1, false easting 0) inverse by Krüger's series, in degrees. */
function tmInverse(
  east: number,
  north: number,
  lon0: number,
  a: number,
  f: number,
): [number, number] {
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
  const xi = north / A;
  const eta = east / A;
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
  const lon = lon0 * DEG + Math.atan(Math.sinh(eta1) / Math.cos(xi1));
  return [lon / DEG, lat / DEG];
}

/**
 * Longitude, latitude on a local datum → WGS84 through geocentric coordinates: a 7-parameter
 * Helmert shift [dx, dy, dz m, rx, ry, rz arc seconds, scale ppm], position vector convention.
 */
function helmertToWgs84(
  lonDeg: number,
  latDeg: number,
  a: number,
  f: number,
  p: [number, number, number, number, number, number, number],
): [number, number] {
  const e2 = f * (2 - f);
  const lon = lonDeg * DEG;
  const lat = latDeg * DEG;
  const N = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  const x = N * Math.cos(lat) * Math.cos(lon);
  const y = N * Math.cos(lat) * Math.sin(lon);
  const z = N * (1 - e2) * Math.sin(lat);
  const sec = DEG / 3600;
  const [dx, dy, dz, rx, ry, rz, ppm] = [
    p[0],
    p[1],
    p[2],
    p[3] * sec,
    p[4] * sec,
    p[5] * sec,
    p[6] * 1e-6,
  ];
  const m = 1 + ppm;
  const X = dx + m * (x - rz * y + ry * z);
  const Y = dy + m * (rz * x + y - rx * z);
  const Z = dz + m * (-ry * x + rx * y + z);
  // geocentric → geographic on WGS84 (Bowring, then two refinements)
  const A = 6378137;
  const E2 = (1 / 298.257223563) * (2 - 1 / 298.257223563);
  const pp = Math.hypot(X, Y);
  let phi = Math.atan2(Z, pp * (1 - E2));
  for (let i = 0; i < 4; i++) {
    const Nw = A / Math.sqrt(1 - E2 * Math.sin(phi) ** 2);
    const h = pp / Math.cos(phi) - Nw;
    phi = Math.atan2(Z, pp * (1 - (E2 * Nw) / (Nw + h)));
  }
  return [round7(Math.atan2(Y, X) / DEG), round7(phi / DEG)];
}

/**
 * Switzerland's and Liechtenstein's LV95 (EPSG:2056) → WGS84 by swisstopo's approximate
 * formulas ("Approximate formulas for the transformation between Swiss projection
 * coordinates and WGS84"): within 3 m of GDAL, plenty for a geocoder.
 */
export function lv95ToWgs84(east: number, north: number): [number, number] {
  const y = (east - 2_600_000) / 1e6;
  const x = (north - 1_200_000) / 1e6;
  const lon = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y ** 3;
  const lat =
    16.9023892 +
    3.238272 * x -
    0.270978 * y * y -
    0.002528 * x * x -
    0.0447 * y * y * x -
    0.014 * x ** 3;
  return [round7((lon * 100) / 36), round7((lat * 100) / 36)];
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

/**
 * Switzerland and Liechtenstein, swisstopo's "Amtliches Verzeichnis der Gebäudeadressen"
 * CSV (OGD, source "swisstopo"): ADR_EGAID;STR_ESID;BDG_EGID;ADR_EDID;STN_LABEL;ADR_NUMBER;
 * BDG_CATEGORY;BDG_NAME;ZIP_LABEL;COM_FOSNR;COM_NAME;COM_CANTON;ADR_STATUS;ADR_OFFICIAL;
 * ADR_MODIFIED;ADR_EASTING;ADR_NORTHING (LV95). Only `real` addresses (not planned or
 * outdated), without sub-numbers ("14.1"). The town is the postal locality ("8001 Zürich"):
 * what people write, and what OSM's addr:city holds; street names are in the local language.
 */
export function swissParser(src: string, country: "ch" | "li" = "ch"): Parser {
  let col: Record<string, number> | undefined;
  return {
    line(line) {
      const f = splitCsv(line.replace(/^\uFEFF/, ""), ";");
      if (!col) {
        col = Object.fromEntries(f.map((name, i) => [name.trim(), i]));
        return undefined;
      }
      const get = (k: string) => f[col?.[k] ?? -1]?.trim() ?? "";
      if (get("ADR_STATUS") !== "real") return undefined;
      const street = get("STN_LABEL");
      const number = get("ADR_NUMBER");
      // "14.1": a further building on the plot, nine in ten a shed or garage (650,000 of
      // 720,000). The houses among them (3,600) are left out too: the search splits "14.1"
      // into two words (online and offline), so they couldn't be found by their number.
      // The same for every other number with a dot ("14.1a", "9.A1", "28."). Numbers that
      // don't start with a digit ("r1", "n/a") or are two ("4,6") are left out too (as BEV's)
      if (number.includes(".") || number.includes(",") || !/^\d/.test(number)) return undefined;
      const e = Number(get("ADR_EASTING"));
      const n = Number(get("ADR_NORTHING"));
      if (!street || !number || !(e > 2e6) || !(n > 1e6)) return undefined;
      const [lon, lat] = lv95ToWgs84(e, n);
      if (!inRegion(lon, lat)) return undefined;
      const zip = /^(\d{4})\s+(.+)$/.exec(get("ZIP_LABEL"));
      // without the post office's number: "1004 Lausanne 4" is Lausanne, "7031 Laax GR 2" Laax GR
      const town = zip?.[2]?.replace(/\s+\d+$/, "") || get("COM_NAME");
      if (!town) return undefined;
      const a: Address = {
        c: country,
        s: swissStreet(street),
        n: houseNumber(number),
        city: { default: town },
        lon,
        lat,
        src,
      };
      if (zip?.[1]) a.pc = zip[1];
      return a;
    },
  };
}

/** Lookup tables of Austria's address register (the small files of the zip), by key. */
export interface BevTables {
  /** SKZ → street name */
  streets: Map<string, string>;
  /** GKZ → municipality */
  municipalities: Map<string, string>;
  /** GKZ + OKZ → locality (Ortschaft) */
  localities: Map<string, string>;
  /**
   * SKZ → the street's qualifier where it is part of the address (SZUSADRBEST 1): one
   * municipality's two "Mühlgasse" are "Berndorf-Berndorf I" and "Berndorf-Berndorf IV".
   */
  qualifiers?: Map<string, string>;
}

/** Reads one of the register's small tables ("…";"…" lines with a header) into a map. */
export function bevTable(
  text: string,
  key: (row: Record<string, string>) => string,
  value: string,
) {
  const out = new Map<string, string>();
  let head: string[] | undefined;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const f = splitCsv(raw.replace(/^\uFEFF/, ""), ";").map((v) => v.trim());
    if (!head) {
      head = f;
      continue;
    }
    const row = Object.fromEntries(head.map((h, i) => [h, f[i] ?? ""]));
    const v = row[value];
    const k = key(row);
    if (v && k) out.set(k, v);
  }
  return out;
}

/**
 * Austria, BEV "Adresse Relationale Tabellen – Stichtagsdaten" (CC BY 4.0), ADRESSE.csv:
 * ADRCD;GKZ;OKZ;PLZ;SKZ;ZAEHLSPRENGEL;HAUSNRTEXT;HAUSNRZAHL1;…;HNR_ADR_ZUSAMMEN;GNRADRESSE;
 * HOFNAME;RW;HW;EPSG;QUELLADRESSE;BESTIMMUNGSART, with the street (SKZ), municipality (GKZ)
 * and locality (GKZ + OKZ) from the other tables. Coordinates in the three MGI Gauss-Krüger
 * zones. Addresses by parcel number (GNRADRESSE 1) are no house numbers and are skipped.
 * Villages without street names number their houses per locality: the register gives them a
 * street of the locality's name (21 % of the addresses), as their address lines write it.
 */
export function bevParser(src: string, tables: BevTables): Parser {
  let col: Record<string, number> | undefined;
  return {
    line(line) {
      const f = splitCsv(line.replace(/^\uFEFF/, ""), ";");
      if (!col) {
        col = Object.fromEntries(f.map((name, i) => [name.trim(), i]));
        return undefined;
      }
      const get = (k: string) => f[col?.[k] ?? -1]?.trim() ?? "";
      if (get("GNRADRESSE") === "1") return undefined;
      const number = get("HNR_ADR_ZUSAMMEN");
      if (!number || !/^\d/.test(number)) return undefined;
      const gkz = get("GKZ");
      const municipality = tables.municipalities.get(gkz);
      const locality = tables.localities.get(`${gkz}:${get("OKZ")}`);
      const skz = get("SKZ");
      const named = bevStreet(
        (skz && tables.streets.get(skz)) || locality || "",
        locality,
        municipality,
      );
      const street = bevExpand(named.street);
      if (!street || !municipality) return undefined;
      const pos = mgiGkToWgs84(Number(get("RW")), Number(get("HW")), Number(get("EPSG")));
      if (!pos || !inRegion(pos[0], pos[1])) return undefined;
      const a: Address = {
        c: "at",
        s: { default: street },
        n: number.replace(/\s+/g, "").toLowerCase(),
        city: { default: municipality },
        lon: pos[0],
        lat: pos[1],
        src,
      };
      const pc = get("PLZ");
      if (/^\d{4}$/.test(pc)) a.pc = pc;
      // the place, unless the address line has it already (as the town or the street)
      const loc = (p: string | undefined) => !!p && p !== municipality && p !== street;
      const place = named.place ?? (locality && bevLocality(locality, municipality));
      if (loc(place)) a.loc = place;
      // the qualifier tells same-named streets of one municipality apart ("Berndorf I"; the
      // municipality's name before it is left out, and "Katastralgemeinde")
      const raw = skz ? tables.qualifiers?.get(skz) : undefined;
      const q = (raw?.startsWith(`${municipality}-`) ? raw.slice(municipality.length + 1) : raw)
        ?.replace(/^Katastralgemeinde\s+/u, "")
        .trim();
      if (loc(q)) a.loc = q;
      return a;
    },
  };
}

/** The start of a French street name ("Route de …", "Chemin du …"). */
const FRENCH_STREET =
  /^(rue|route|chemin|avenue|av\.|place|impasse|ruelle|sentier|passage|quai|boulevard|allée|promenade|clos|faubourg|esplanade|rampe|pont|carrefour|giratoire|montée|cour|square|ch\.|rte)(?![\p{L}\p{N}])/iu;

/** The end of a German street name ("Länggasse", "Höheweg"). */
const GERMAN_STREET =
  /(strasse|straße|gasse|weg|platz|allee|rain|matte|matt|feld|ring|graben|halde|stutz|steig|acker|hof)$/iu;

/** The start of an Italian or Romansh street name ("Via …", "Piazza …"). */
const ITALIAN_STREET =
  /^(via|viale|vicolo|piazza|piazzetta|strada|contrada|salita|riva|largo|sentiero|passeggiata)\b/iu;

/**
 * A bilingual street of the language border ("Orpundstrasse / Route d'Orpond", 11,000
 * addresses in Biel/Bienne, Fribourg …) with its German and French halves too: OSM often
 * names the street by one of them, and conflation compares all of a street's names.
 */
export function swissStreet(label: string): LocalNames {
  const parts = label.split(" / ").map((p) => p.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { default: label };
  let fr = parts.map((p) => FRENCH_STREET.test(p));
  if (fr[0] === fr[1] && !fr[0]) {
    // "Höheweg / La Haute-Route": then the half with a German street's ending is the German one
    // (not an Italian or Romansh one: "Via Cantonale / Kantonsstrasse")
    const de = parts.map((p) => GERMAN_STREET.test(p));
    if (!parts.some((p) => ITALIAN_STREET.test(p))) fr = de.map((d) => !d);
  }
  if (fr[0] === fr[1]) return { default: label };
  const [de, fra] = fr[0] ? [parts[1], parts[0]] : [parts[0], parts[1]];
  return { default: label, de, fr: fra };
}

/**
 * A BEV street name without the place written into it, which OSM's street name doesn't
 * have: "Welten, Hauptstraße" (394 streets), "Steinweg, Niederau" (Wildschönau writes the
 * place second) and "Dorfstraße (Drasendorf)". The place is the side that names the
 * address's locality or municipality; when neither does, the first ("Welten, …"). Names
 * whose comma is part of them stay whole ("Südostautobahn bei km 27,6", "A9 Pyhrn Autobahn,
 * km 161,").
 */
export function bevStreet(
  name: string,
  locality = "",
  municipality = "",
): { street: string; place?: string } {
  const comma = /^([^,()]+),\s*([^,()]+)$/u.exec(name);
  const a = comma?.[1]?.trim();
  const b = comma?.[2]?.trim();
  if (a && b && !/\d$/u.test(a) && !/^km\b/iu.test(b) && !/^\d+$/u.test(b)) {
    const places = [locality, bevLocality(locality, municipality), municipality]
      .map(placeKey)
      .filter(Boolean);
    const isPlace = (s: string) => {
      const k = placeKey(s);
      return places.some((p) => p === k || p.startsWith(`${k} `));
    };
    if (isPlace(b) && !isPlace(a)) return { street: a, place: b };
    return { street: b, place: a };
  }
  const back = /^(.*\S)\s*\(([^)]+)\)$/u.exec(name);
  if (back?.[1] && back[2]) return { street: back[1], place: back[2].trim() };
  return { street: name };
}

function placeKey(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * A BEV street name spelled out ("Fridtjof-Nansen-Str.", "Anton Dreherg.", "Robert
 * Stolz-Siedlg."), as OSM and the index have it. "…g." only at the end: "Evang.
 * Kirchenplatz", "Kleing. Hochau" (Kleingarten) are no lanes.
 */
export function bevExpand(s: string): string {
  return expandStreet(s)
    .replace(/(^|[\s-])Siedlg\.(?=\s|$)/gu, "$1Siedlung")
    .replace(/(\p{Ll})siedlg\.(?=\s|$)/gu, "$1siedlung")
    .replace(/(\p{L}{2}\p{Ll})(?<![Ww]e)g\.$/u, "$1gasse");
}

/**
 * A city district's locality as people name it: "Wien,Donaustadt" → "Donaustadt",
 * "Graz,12.Bez.:Andritz" → "Andritz", "Klagenfurt,05.Bez.:St.Veiter Vorstadt" (in
 * Klagenfurt am Wörthersee) → "St.Veiter Vorstadt".
 */
export function bevLocality(name: string, municipality: string): string {
  const comma = name.indexOf(",");
  if (comma < 1 || !municipality.startsWith(name.slice(0, comma))) return name;
  return (
    name
      .slice(comma + 1)
      .replace(/^\d+\.\s*Bez\.\s*:\s*/u, "")
      .trim() || name
  );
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
