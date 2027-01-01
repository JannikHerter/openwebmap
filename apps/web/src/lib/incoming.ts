import type { StreetMode } from "../directions/travelOptions.ts";
import { parseCoordinates } from "../search/coords.ts";
import type { Place } from "../search/photon.ts";
import { findPlusCode, plusCodeSpot } from "../search/plusCode.ts";
import type { LngLat } from "./geo.ts";
import { sharedDirections, type TripImport } from "./sharedDirections.ts";

/**
 * What another app hands to the installed web app: a `geo:` link (the manifest's protocol
 * handler opens `/?geo=<uri>`) or a shared text or link (its share target opens
 * `/?share_title=…&share_text=…&share_url=…`, see `addressForShare`). Either a spot on the
 * map, or words to search for.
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

/** The shared q=lat,lon(Label) syntax of geo: and google.navigation: links. */
function labelledPoint(q: string) {
  const m = /^(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*(?:\((.*)\))?$/.exec(q);
  if (!m) return;
  const lngLat = latLon(m[1], m[2]);
  const name = m[3]?.trim();
  if (lngLat) return name ? { lngLat, name } : { lngLat };
}

export interface NavigationLink {
  mode: StreetMode | "two-wheeler";
  destination: Place | string;
}

/** Navigation URIs can arrive as text even on a browser without an Android intent handler. */
export function parseNavigationUri(text: string): NavigationLink | undefined {
  const match = /^google\.navigation:(?:\/\/)?\??(.*)$/i.exec(text.trim());
  if (!match) return;
  const params = new URLSearchParams(match[1]);
  const q = params.get("q")?.trim();
  if (!q) return;
  const code = params.get("mode");
  const mode =
    code === "b" ? "bicycle" : code === "w" ? "pedestrian" : code === "l" ? "two-wheeler" : "auto";
  const point = labelledPoint(q);
  if (!point) return { mode, destination: q.slice(0, 200) };
  const [lon, lat] = point.lngLat;
  return {
    mode,
    destination: {
      id: `pin:${lon.toFixed(6)},${lat.toFixed(6)}`,
      lngLat: point.lngLat,
      name: point.name?.slice(0, 120) ?? `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
      isPin: true,
    },
  };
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
  const point = labelledPoint(q);
  if (point) return point;
  const at = latLon(lat, lon);
  if (q) return at ? { lngLat: at, name: q } : { query: q };
  return at ? { lngLat: at } : undefined;
}

const PAIR = /^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/;

/**
 * Coordinates in a map link from another app: Google Maps (`/@lat,lon,17z`, `?q=lat,lon`,
 * `!3dlat!4dlon`), Apple Maps (`/place?coordinate=`, `ll=`), OpenStreetMap (`mlat`/`mlon`,
 * `#map=z/lat/lon`), OsmAnd (`pin=`). Short links need a server lookup: undefined.
 */
export function coordinatesInLink(link: string): LngLat | undefined {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return undefined;
  }
  const p = url.searchParams;
  const coordinate = p.get("coordinate");
  if (coordinate !== null && url.origin === "https://maps.apple.com" && url.pathname === "/place") {
    const point = PAIR.exec(coordinate);
    return point ? latLon(point[1], point[2]) : undefined;
  }
  const place = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(url.pathname);
  if (place) return latLon(place[1], place[2]);
  const at = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(url.pathname);
  if (at) return latLon(at[1], at[2]);
  for (const key of ["q", "ll", "query", "pin", "daddr", "destination"]) {
    const v = p.get(key);
    const m = v ? PAIR.exec(v) : null;
    if (m) return latLon(m[1], m[2]);
  }
  const marker = latLon(p.get("mlat") ?? undefined, p.get("mlon") ?? undefined);
  if (marker) return marker;
  const hash = /map=\d+(?:\.\d+)?\/(-?\d+\.\d+)\/(-?\d+\.\d+)/.exec(url.hash);
  if (hash) return latLon(hash[1], hash[2]);
  return undefined;
}

const URL_IN_TEXT = /https?:\/\/\S+/gi;

/** A shared title, text and link, as the share target receives them. */
export function parseShared(
  title: string,
  text: string,
  link: string,
): Incoming | { trip: TripImport } | undefined {
  const links = [link, ...(text.match(URL_IN_TEXT) ?? [])].filter(Boolean);
  for (const url of links) {
    const trip = sharedDirections(url);
    if (trip) return { trip };
  }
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
    // named by the title, or the first line ("Rijksmuseum\n9F469V5P+X3")
    const label = line.trim() === firstLine ? title.trim() : name;
    if (at) return label ? { lngLat: at, name: label } : { lngLat: at };
    return { query: line.trim().slice(0, 200) };
  }
  if (/^geo:/i.test(text.trim())) return parseGeoUri(text.trim());
  // A caption can be searched. Never send an unreadable link or its fragment to search.
  const query = (firstLine || title.replace(URL_IN_TEXT, " ").trim()).slice(0, 200);
  if (query) return { query };
  return links.length || title.trim() ? { trip: "unsupported" } : undefined;
}

const SHARE_KEYS = ["share_title", "share_text", "share_url"];

/** A link to this app's page (`origin`) among what was shared: opened as it is. */
export function ownLink(text: string, link: string, origin: string): URL | undefined {
  // a link in a sentence ("… (https://…#k=…).") ends before the punctuation: the app's links
  // (ids, keys, packed places) don't end in any
  const inText = (text.match(URL_IN_TEXT) ?? []).map((l) => l.replace(/[)\].,;:!?'"»]+$/, ""));
  for (const l of [link, ...inText]) {
    try {
      const url = new URL(l);
      if (url.origin === origin && url.pathname === "/") return url;
    } catch {
      // not a link
    }
  }
  return undefined;
}

/**
 * The address a start URL with a share (the manifest's share target) continues at, or
 * undefined if it has none. The share comes in the fragment (public/sw.js moves it there: it
 * can hold a private link's fragment, which must not reach a server), or in the query when no
 * service worker answered. A shared link of this app (`own`: a live location `?live=…#k=…`,
 * saved places `#import=…`, a place) becomes the address itself, to be opened as it is; a
 * spot becomes `?place=`, words to search for `?q=`. A navigation URI goes straight to the
 * planner, keeping the raw link out of search and browser history.
 */
export function addressForShare(
  href: string,
): { address: string; own: boolean; navigation?: NavigationLink; trip?: TripImport } | undefined {
  const url = new URL(href);
  const hash = new URLSearchParams(url.hash.slice(1));
  const from = [hash, url.searchParams].find((p) => SHARE_KEYS.some((k) => p.has(k)));
  if (!from) return undefined;
  const [title = "", text = "", link = ""] = SHARE_KEYS.map((k) => from.get(k) ?? "");
  const navigation = parseNavigationUri(link) ?? parseNavigationUri(text);
  if (navigation) return { address: "/", own: false, navigation };
  const own = ownLink(text, link, url.origin);
  if (own) return { address: `${own.pathname}${own.search}${own.hash}`, own: true };
  for (const k of SHARE_KEYS) {
    hash.delete(k);
    url.searchParams.delete(k);
  }
  const shared = parseShared(title, text, link);
  if (shared && "lngLat" in shared) {
    const [lon, lat] = shared.lngLat;
    url.searchParams.set("place", `${lon.toFixed(6)},${lat.toFixed(6)}`);
    if (shared.name) url.searchParams.set("name", shared.name);
  } else if (shared && "query" in shared) {
    url.searchParams.set("q", shared.query);
  }
  const rest = hash.toString();
  return {
    address: `${url.pathname}${url.search}${rest ? `#${rest}` : ""}`,
    own: false,
    ...(shared && "trip" in shared ? shared : {}),
  };
}

/** The incoming spot or search of a start URL's query string, if it has one. */
export function incomingFromSearch(search: string): Incoming | undefined {
  const params = new URLSearchParams(search);
  const geo = params.get("geo");
  if (geo) return parseGeoUri(geo);
  const q = params.get("q")?.trim();
  return q ? { query: q.slice(0, 200) } : undefined;
}
