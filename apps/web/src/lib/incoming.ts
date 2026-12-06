import { parseCoordinates } from "../search/coords.ts";
import { findPlusCode, plusCodeSpot } from "../search/plusCode.ts";
import type { LngLat } from "./geo.ts";

/**
 * What another app hands to the installed web app: a `geo:` link (the manifest's protocol
 * handler opens `/?geo=<uri>`) or a shared text or link (its share target opens
 * `/?share_title=…&share_text=…&share_url=…`). Either a spot on the map, or words to search for.
 */
export type Incoming = { lngLat: LngLat; name?: string } | { query: string };

const valid = (lat: number, lon: number) =>
  Number.isFinite(lat) &&
  Number.isFinite(lon) &&
  Math.abs(lat) <= 90 &&
  Math.abs(lon) <= 180 &&
  !(lat === 0 && lon === 0);

function latLon(lat: string | undefined, lon: string | undefined): LngLat | undefined {
  if (lat === undefined || lon === undefined || !lat.trim() || !lon.trim()) return undefined;
  const a = Number(lat);
  const o = Number(lon);
  return valid(a, o) ? [o, a] : undefined;
}

/** `geo:52.37,4.89`, `geo:0,0?q=52.37,4.89(Dam)`, `geo:0,0?q=Damrak 1 Amsterdam` (RFC 5870 + Android). */
export function parseGeoUri(uri: string): Incoming | undefined {
  const m = /^geo:([^?]*)(?:\?(.*))?$/i.exec(uri.trim());
  if (!m) return undefined;
  const [coords = "", query = ""] = [m[1], m[2]];
  const [lat, lon] = (coords.split(";")[0] ?? "").split(",");
  let q = "";
  try {
    q = new URLSearchParams(query).get("q")?.trim() ?? "";
  } catch {
    // a malformed query: only the coordinates count
  }
  // "q=lat,lon(Label)": the spot and its name
  const labelled = /^(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*(?:\((.*)\))?$/.exec(q);
  if (labelled) {
    const at = latLon(labelled[1], labelled[2]);
    if (at) return labelled[3]?.trim() ? { lngLat: at, name: labelled[3].trim() } : { lngLat: at };
  }
  const at = latLon(lat, lon);
  if (q) return at ? { lngLat: at, name: q } : { query: q };
  return at ? { lngLat: at } : undefined;
}

/**
 * Coordinates in a map link from another app: Google Maps (`/@lat,lon,17z`, `?q=lat,lon`,
 * `!3dlat!4dlon`), Apple Maps (`ll=`), OpenStreetMap (`mlat`/`mlon`, `#map=z/lat/lon`), OsmAnd
 * (`pin=`). Short links (maps.app.goo.gl) can't be read without asking their server: undefined.
 */
export function coordinatesInLink(link: string): LngLat | undefined {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return undefined;
  }
  const p = url.searchParams;
  const place = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(url.pathname);
  if (place) return latLon(place[1], place[2]);
  const at = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(url.pathname);
  if (at) return latLon(at[1], at[2]);
  for (const key of ["q", "ll", "query", "pin", "daddr", "destination"]) {
    const v = p.get(key);
    const m = v ? /^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/.exec(v) : null;
    if (m) return latLon(m[1], m[2]);
  }
  const marker = latLon(p.get("mlat") ?? undefined, p.get("mlon") ?? undefined);
  if (marker) return marker;
  const hash = /map=\d+(?:\.\d+)?\/(-?\d+\.\d+)\/(-?\d+\.\d+)/.exec(url.hash);
  if (hash) return latLon(hash[1], hash[2]);
  return undefined;
}

const URL_IN_TEXT = /\bhttps?:\/\/\S+/gi;

/** A shared title, text and link, as the share target receives them. */
export function parseShared(title: string, text: string, link: string): Incoming | undefined {
  const links = [link, ...(text.match(URL_IN_TEXT) ?? [])].filter(Boolean);
  const words = text.replace(URL_IN_TEXT, " ");
  // the first line is the name in what map apps share ("Kölner Dom\nDomkloster 4, …\nhttps://…")
  const firstLine =
    words
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  const name = (title.trim() || firstLine).slice(0, 120);
  for (const l of links) {
    if (/^geo:/i.test(l)) {
      const geo = parseGeoUri(l);
      if (geo) return geo;
    }
    const at = coordinatesInLink(l);
    if (at) return name ? { lngLat: at, name } : { lngLat: at };
  }
  const typed = parseCoordinates(words.trim());
  if (typed) return title.trim() ? { lngLat: typed, name: title.trim() } : { lngLat: typed };
  // a plus code: a full one is the spot, a short one ("9V5P+X3 Amsterdam") is searched for
  // with its line, which names the town it is near
  for (const line of words.split("\n")) {
    const plus = findPlusCode(line);
    if (!plus) continue;
    const at = plus.full ? plusCodeSpot(plus.code) : undefined;
    // named by the title, or the line above ("Rijksmuseum\n9F469V5P+X3")
    const label = line.trim() === firstLine ? title.trim() : name;
    if (at) return label ? { lngLat: at, name: label } : { lngLat: at };
    return { query: line.trim().slice(0, 200) };
  }
  if (/^geo:/i.test(text.trim())) return parseGeoUri(text.trim());
  // only a link we can't read (a short link): shown in the search box, which says "no
  // results", rather than an app that opens as if nothing was shared
  const query = (firstLine || title.trim() || links[0] || "").slice(0, 200);
  return query ? { query } : undefined;
}

/** The incoming spot or search of a start URL's query string, if it has one. */
export function incomingFromSearch(search: string): Incoming | undefined {
  const params = new URLSearchParams(search);
  const geo = params.get("geo");
  if (geo) return parseGeoUri(geo);
  if (params.has("share_text") || params.has("share_url") || params.has("share_title"))
    return parseShared(
      params.get("share_title") ?? "",
      params.get("share_text") ?? "",
      params.get("share_url") ?? "",
    );
  const q = params.get("q")?.trim();
  return q ? { query: q.slice(0, 200) } : undefined;
}
