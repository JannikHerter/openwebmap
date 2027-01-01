import type { LngLat } from "../lib/geo.ts";

const NUM = String.raw`(-?\d{1,3}(?:[.,]\d+)?)`;

// A pair may have a caption. A match must still start at the beginning of a number.
const DMS =
  /(\d{1,3}(?:[.,]\d+)?)\s*°\s*(?:(\d{1,2})['′]\s*)?(?:(\d{1,2}(?:[.,]\d+)?)["″]\s*)?([NSEWO])(\p{L}*)/gu;
const NUMBER_PREFIX = /(?:[\d.+−]|\d,|(?:^|[^NSEWO])-)$/;

/** Hemisphere first, degrees and decimal minutes (geocaching): "N 50° 56.4 E 6° 57.5". */
const HDM = String.raw`([NSEWO])\s*(\d{1,3})°?\s+(\d{1,2}(?:[.,]\d+)?)['′]?`;

const num = (s: string) => Number(s.replace(",", "."));
const valid = (lat: number, lon: number) =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

function dms(deg: string, min = "0", sec = "0", hemi: string): number {
  const v = num(deg) + num(min) / 60 + num(sec) / 3600;
  return hemi === "S" || hemi === "W" ? -v : v;
}

/**
 * Coordinates typed into the search box, as people copy them: "52.5163, 13.3777" (latitude
 * first, like most map apps), "52,5163 13,3777", "52.5163°N 13.3777°E", "52°30′59″N
 * 13°22′40″E" or "N 50° 56.4 E 6° 57.5" (geocaching). Undefined for other searches.
 */
export function parseCoordinates(text: string): LngLat | undefined {
  const t = text.trim().toUpperCase();
  // as written first ("52.5163,13.3777", which many apps copy without a space), then with
  // decimal commas turned into points ("52,5163 13,3777")
  for (const candidate of [t, t.replace(/(\d),(\d)/g, "$1.$2")]) {
    const decimal = new RegExp(String.raw`^${NUM}\s*[,; ]\s*${NUM}$`).exec(candidate);
    if (!decimal?.[1] || !decimal[2]) continue;
    const lat = num(decimal[1]);
    const lon = num(decimal[2]);
    // both need decimals: "12 34" is more likely a house number search
    const decimals = /[.,]\d/;
    if (decimals.test(decimal[1]) && decimals.test(decimal[2]) && valid(lat, lon))
      return [lon, lat];
  }
  const parts = [...t.matchAll(DMS)];
  if (parts.length === 2) {
    let lat: number | undefined;
    let lon: number | undefined;
    for (const part of parts) {
      if (NUMBER_PREFIX.test(t.slice(0, part.index))) return undefined;
      const [, d, m, s, h, word] = part;
      // DMS also accepts "North" etc. Decimal degrees take just a compass letter.
      if (!d || !h || ((m || s || word) && /[.,]/.test(d))) return undefined;
      const v = dms(d, m, s, h);
      if (h === "N" || h === "S") lat = v;
      else lon = v;
    }
    if (lat !== undefined && lon !== undefined && valid(lat, lon)) return [lon, lat];
  }
  const hdm = new RegExp(String.raw`^${HDM}\s*[,;]?\s*${HDM}$`).exec(t);
  if (hdm) {
    let lat: number | undefined;
    let lon: number | undefined;
    for (const [h, d, m] of [
      [hdm[1], hdm[2], hdm[3]],
      [hdm[4], hdm[5], hdm[6]],
    ]) {
      if (!h || !d || !m || num(m) >= 60) return undefined;
      const v = dms(d, m, "0", h);
      if (h === "N" || h === "S") lat = v;
      else lon = v;
    }
    if (lat !== undefined && lon !== undefined && valid(lat, lon)) return [lon, lat];
  }
  return undefined;
}
