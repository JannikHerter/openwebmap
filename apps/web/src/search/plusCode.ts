import type { LngLat } from "../lib/geo.ts";

/*
 * Plus codes (Open Location Code): a port of the parts of Google's reference implementation
 * (github.com/google/open-location-code, js/src/openlocationcode.js) that we need: checking,
 * encoding, decoding, shortening and recovering short codes. Changed from the original: rewritten
 * in TypeScript, encoding snaps float errors (`floorExact`), finding codes in text is our own.
 * Tested against that project's test data (fixtures/plus-codes). docs/data-sources/plus-codes.md.
 *
 * The original's notice:
 *   Copyright 2014 Google Inc. All rights reserved.
 *   Licensed under the Apache License, Version 2.0 (the 'License'); you may not use this file
 *   except in compliance with the License. You may obtain a copy of the License at
 *   http://www.apache.org/licenses/LICENSE-2.0 (also in fixtures/plus-codes/LICENSE).
 *   Unless required by applicable law or agreed to in writing, software distributed under the
 *   License is distributed on an 'AS IS' BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND,
 *   either express or implied. See the License for the specific language governing permissions
 *   and limitations under the License.
 *
 * A full code is 8 digits, "+", then 2 or more ("9F4MG9WG+3V", about 14 × 9 m in Germany):
 * pairs of latitude and longitude digits in base 20, and after the 10th digit a 4 × 5 grid per
 * digit. A short code drops 2, 4 or 6 leading digits ("G9WG+3V") and is found again from a
 * place nearby ("G9WG+3V Berlin").
 */

const SEPARATOR = "+";
const SEPARATOR_POSITION = 8;
const PADDING = "0";
const ALPHABET = "23456789CFGHJMPQRVWX";
const BASE = 20;
const MAX_DIGITS = 15;
const PAIR_LENGTH = 10;
const GRID_LENGTH = MAX_DIGITS - PAIR_LENGTH;
const GRID_COLUMNS = 4;
const GRID_ROWS = 5;
const PAIR_PRECISION = BASE ** 3;
const FINAL_LAT_PRECISION = PAIR_PRECISION * GRID_ROWS ** GRID_LENGTH;
const FINAL_LNG_PRECISION = PAIR_PRECISION * GRID_COLUMNS ** GRID_LENGTH;
/** The size in degrees of digit pairs 1 to 5. */
const PAIR_RESOLUTIONS = [20, 1, 0.05, 0.0025, 0.000125];

/** The area a code stands for, in degrees, and how many digits it has. */
export interface CodeArea {
  south: number;
  west: number;
  north: number;
  east: number;
  length: number;
}

export const center = (a: CodeArea): LngLat => [
  Math.min((a.west + a.east) / 2, 180),
  Math.min((a.south + a.north) / 2, 90),
];

export function isValid(code: string): boolean {
  const sep = code.indexOf(SEPARATOR);
  if (sep === -1 || sep !== code.lastIndexOf(SEPARATOR) || code.length === 1) return false;
  if (sep > SEPARATOR_POSITION || sep % 2 === 1) return false;
  const pad = code.indexOf(PADDING);
  if (pad > -1) {
    // padding only in full codes, not first, one even run of at most 6, nothing after "+"
    if (sep < SEPARATOR_POSITION || pad === 0) return false;
    const runs = code.match(/0+/g) ?? [];
    const run = runs[0] ?? "";
    if (runs.length > 1 || run.length % 2 === 1 || run.length > SEPARATOR_POSITION - 2)
      return false;
    if (!code.endsWith(SEPARATOR)) return false;
  }
  // one digit after "+" is not allowed
  if (code.length - sep - 1 === 1) return false;
  for (const ch of code.replace(SEPARATOR, "").replace(/0+/, "").toUpperCase())
    if (!ALPHABET.includes(ch)) return false;
  return true;
}

export function isShort(code: string): boolean {
  return isValid(code) && code.indexOf(SEPARATOR) < SEPARATOR_POSITION;
}

export function isFull(code: string): boolean {
  if (!isValid(code) || isShort(code)) return false;
  const up = code.toUpperCase();
  // the first latitude digit can't go past 90°, the first longitude digit past 180°
  if (ALPHABET.indexOf(up.charAt(0)) * BASE >= 180) return false;
  return up.length < 2 || ALPHABET.indexOf(up.charAt(1)) * BASE < 360;
}

/**
 * `x` rounded down, but a hair below a whole number counts as that number: 40.6 × 25,000,000
 * is 1014999999.9999999 in floating point, and the cell is the one at 1015000000. (The
 * reference implementation floors and lets 5 % of its encoding tests fail for this.)
 */
function floorExact(x: number): number {
  const r = Math.round(x);
  return Math.abs(x - r) < 1e-5 ? r : Math.floor(x);
}

/** A spot in the integers the code is made of: 1/25,000,000° of latitude, 1/8,192,000° of longitude. */
export function locationToIntegers(lat: number, lng: number): [number, number] {
  let latInt = floorExact(lat * FINAL_LAT_PRECISION) + 90 * FINAL_LAT_PRECISION;
  latInt = Math.min(Math.max(latInt, 0), 180 * FINAL_LAT_PRECISION - 1);
  const lngRange = 360 * FINAL_LNG_PRECISION;
  let lngInt = (floorExact(lng * FINAL_LNG_PRECISION) + 180 * FINAL_LNG_PRECISION) % lngRange;
  if (lngInt < 0) lngInt += lngRange;
  return [latInt, lngInt];
}

/** The code of a spot, 10 digits by default (2 to 15, even below 10). */
export function encode(lat: number, lng: number, length = PAIR_LENGTH): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lng))
    throw new RangeError(`can't encode ${lat},${lng}`);
  return encodeIntegers(...locationToIntegers(lat, lng), length);
}

export function encodeIntegers(latitude: number, longitude: number, length: number): string {
  const digits = Math.min(MAX_DIGITS, length);
  if (digits < 2 || (digits < PAIR_LENGTH && digits % 2 === 1))
    throw new RangeError(`a plus code can't have ${length} digits`);
  let latInt = latitude;
  let lngInt = longitude;
  const code: string[] = new Array(MAX_DIGITS + 1).fill("");
  code[SEPARATOR_POSITION] = SEPARATOR;
  if (digits > PAIR_LENGTH) {
    for (let i = GRID_LENGTH; i >= 1; i--) {
      code[SEPARATOR_POSITION + 2 + i] = ALPHABET.charAt(
        (latInt % GRID_ROWS) * GRID_COLUMNS + (lngInt % GRID_COLUMNS),
      );
      latInt = Math.floor(latInt / GRID_ROWS);
      lngInt = Math.floor(lngInt / GRID_COLUMNS);
    }
  } else {
    latInt = Math.floor(latInt / GRID_ROWS ** GRID_LENGTH);
    lngInt = Math.floor(lngInt / GRID_COLUMNS ** GRID_LENGTH);
  }
  code[SEPARATOR_POSITION + 1] = ALPHABET.charAt(latInt % BASE);
  code[SEPARATOR_POSITION + 2] = ALPHABET.charAt(lngInt % BASE);
  latInt = Math.floor(latInt / BASE);
  lngInt = Math.floor(lngInt / BASE);
  for (let i = PAIR_LENGTH / 2 + 1; i >= 0; i -= 2) {
    code[i] = ALPHABET.charAt(latInt % BASE);
    code[i + 1] = ALPHABET.charAt(lngInt % BASE);
    latInt = Math.floor(latInt / BASE);
    lngInt = Math.floor(lngInt / BASE);
  }
  if (digits >= SEPARATOR_POSITION) return code.slice(0, digits + 1).join("");
  return `${code.slice(0, digits).join("")}${PADDING.repeat(SEPARATOR_POSITION - digits)}+`;
}

/** The area of a full code. Throws for anything else. */
export function decode(fullCode: string): CodeArea {
  if (!isFull(fullCode)) throw new RangeError(`not a full plus code: ${fullCode}`);
  const code = fullCode.replace(SEPARATOR, "").replace(/0/g, "").toUpperCase();
  let lat = -90 * PAIR_PRECISION;
  let lng = -180 * PAIR_PRECISION;
  let pv = BASE ** (PAIR_LENGTH / 2 - 1);
  const pairDigits = Math.min(code.length, PAIR_LENGTH);
  for (let i = 0; i < pairDigits; i += 2) {
    lat += ALPHABET.indexOf(code.charAt(i)) * pv;
    lng += ALPHABET.indexOf(code.charAt(i + 1)) * pv;
    if (i < pairDigits - 2) pv /= BASE;
  }
  let latSize = pv / PAIR_PRECISION;
  let lngSize = pv / PAIR_PRECISION;
  let gridLat = 0;
  let gridLng = 0;
  if (code.length > PAIR_LENGTH) {
    let rowPv = GRID_ROWS ** (GRID_LENGTH - 1);
    let colPv = GRID_COLUMNS ** (GRID_LENGTH - 1);
    const digits = Math.min(code.length, MAX_DIGITS);
    for (let i = PAIR_LENGTH; i < digits; i++) {
      const v = ALPHABET.indexOf(code.charAt(i));
      gridLat += Math.floor(v / GRID_COLUMNS) * rowPv;
      gridLng += (v % GRID_COLUMNS) * colPv;
      if (i < digits - 1) {
        rowPv /= GRID_ROWS;
        colPv /= GRID_COLUMNS;
      }
    }
    latSize = rowPv / FINAL_LAT_PRECISION;
    lngSize = colPv / FINAL_LNG_PRECISION;
  }
  const south = lat / PAIR_PRECISION + gridLat / FINAL_LAT_PRECISION;
  const west = lng / PAIR_PRECISION + gridLng / FINAL_LNG_PRECISION;
  return {
    south,
    west,
    north: south + latSize,
    east: west + lngSize,
    length: Math.min(code.length, MAX_DIGITS),
  };
}

const clipLat = (lat: number) => Math.min(90, Math.max(-90, lat));
const normalizeLng = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180;

/** The full code a short code stands for: the one nearest to the reference spot. */
export function recoverNearest(shortCode: string, refLat: number, refLng: number): string {
  if (!isShort(shortCode)) {
    if (isFull(shortCode)) return shortCode.toUpperCase();
    throw new RangeError(`not a plus code: ${shortCode}`);
  }
  const lat0 = clipLat(refLat);
  const lng0 = normalizeLng(refLng);
  const code = shortCode.toUpperCase();
  const padding = SEPARATOR_POSITION - code.indexOf(SEPARATOR);
  // the size of the area the missing digits would name, and half of it
  const resolution = BASE ** (2 - padding / 2);
  const half = resolution / 2;
  const area = decode(encode(lat0, lng0).slice(0, padding) + code);
  let [lng, lat] = center(area);
  // the nearest of the neighbouring areas with the same short code
  if (lat0 + half < lat && lat - resolution >= -90) lat -= resolution;
  else if (lat0 - half > lat && lat + resolution <= 90) lat += resolution;
  if (lng0 + half < lng) lng -= resolution;
  else if (lng0 - half > lng) lng += resolution;
  return encode(lat, lng, area.length);
}

/** A full code without the leading digits the reference spot makes clear, as far as it can. */
export function shorten(fullCode: string, refLat: number, refLng: number): string {
  if (!isFull(fullCode)) throw new RangeError(`not a full plus code: ${fullCode}`);
  if (fullCode.includes(PADDING)) throw new RangeError(`can't shorten a padded code: ${fullCode}`);
  const code = fullCode.toUpperCase();
  const area = decode(code);
  if (area.length < 6) throw new RangeError(`too short to shorten: ${fullCode}`);
  const [lng, lat] = center(area);
  const range = Math.max(Math.abs(lat - clipLat(refLat)), Math.abs(lng - normalizeLng(refLng)));
  for (let i = PAIR_RESOLUTIONS.length - 2; i >= 1; i--)
    if (range < (PAIR_RESOLUTIONS[i] ?? 0) * 0.3) return code.slice((i + 1) * 2);
  return code;
}

/**
 * A plus code standing alone in text: no letter, digit or "+" right before or after it. No
 * lookbehind (Safari 16.4 and later only), the same pattern as the Android app's.
 */
const CODE_IN_TEXT =
  /(?:^|[^\p{L}\p{N}+])([23456789CFGHJMPQRVWX0]{2,8}\+[23456789CFGHJMPQRVWX]*)(?![\p{L}\p{N}+])/iu;

/**
 * A plus code typed into the search box or found in shared text, as Google Maps and others
 * write them: a full code ("9F4MG9WG+3V", "9F4MG9WG+"), or a short one with the place it is
 * near ("G9WG+3V Berlin", "Berlin, G9WG+3V") or without (then near what the map shows). Short
 * codes need 4 digits before "+" here: "22+33" is more likely something else.
 * `near`: the rest of the text, the town to find the short code from.
 */
export function findPlusCode(
  text: string,
): { code: string; full: true } | { code: string; full: false; near: string } | undefined {
  const m = CODE_IN_TEXT.exec(text);
  const code = m?.[1]?.toUpperCase();
  if (!m || !code) return undefined;
  if (isFull(code)) return { code, full: true };
  if (!isShort(code) || code.indexOf(SEPARATOR) < 4) return undefined;
  const start = m.index + m[0].length - code.length;
  const rest = `${text.slice(0, start)} ${text.slice(start + code.length)}`;
  // what's left around the town: the code's brackets, quotes, commas
  const near = rest
    .replace(/[([]\s*[)\]]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[^\p{L}\p{N}([]+|[^\p{L}\p{N})\]]+$/gu, "");
  // one letter is no town to look for ("9V5P+X3 A" while typing)
  return { code, full: false, near: near.length >= 2 ? near : "" };
}

/** The middle of the spot a full code stands for, or of a short code near `ref`. */
export function plusCodeSpot(code: string, ref?: LngLat): LngLat | undefined {
  if (isFull(code)) return center(decode(code));
  if (!ref || !isShort(code)) return undefined;
  return center(decode(recoverNearest(code, ref[1], ref[0])));
}

/** The 10-digit code (about 14 × 9 m here) shown on place cards. */
export const plusCodeOf = ([lng, lat]: LngLat): string => encode(lat, lng);
