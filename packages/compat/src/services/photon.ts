import { env, tell } from "../base/env.ts";
import { first } from "../base/first.ts";
import { LatLng, LatLngBounds } from "../base/latlng.ts";
import { ask } from "./api.ts";

/** What our geocoder answers with (GeoJSON in Photon's form). */
export interface Found {
  geometry: { coordinates: [number, number] };
  properties: {
    osm_type?: string;
    osm_id?: number;
    osm_key?: string;
    osm_value?: string;
    type?: string;
    name?: string;
    housenumber?: string;
    street?: string;
    postcode?: string;
    city?: string;
    district?: string;
    locality?: string;
    county?: string;
    state?: string;
    country?: string;
    countrycode?: string;
    extent?: [number, number, number, number];
    extra?: Record<string, string>;
  };
  /** Who has to be named where this is shown, as our server's answer says. */
  credits?: Credit[];
  /** The language it was asked in, if the search has names in it. */
  lang?: string | undefined;
}
interface Credit {
  name: string;
  url: string;
}

const INSTEAD: Record<string, string> = {
  "<": "‹",
  ">": "›",
  '"': "”",
  "'": "’",
  "`": "’",
  "\\": "/",
  "&": "＆",
};

/** An `&` that HTML reads as the start of a character, some without the `;` too. */
const ENTITY = "&(?=#|\\w+;|quot|lt|gt|amp)";
const LOUD = new RegExp(`[<>"'\`\\\\]|${ENTITY}`, "gi");
/**
 * Names and addresses come from a map anybody can write on, and sites put them into their page as
 * HTML (`infoWindow.setContent(place.name)`), in attributes and in inline scripts too. So nothing
 * that means something there gets out of here. One character for one: positions stay right.
 */
export const harmless = (text: string) => text.replace(LOUD, (c) => INSTEAD[c] as string);

/** An address for `href`: no `javascript:` */
function webAddress(text: string): string | undefined {
  try {
    if (/^https?:$/.test(new URL(text).protocol))
      return text.replace(LOUD, (c) => `%${c.charCodeAt(0).toString(16)}`);
  } catch {
    // "www.example.org": a link to it would lead into the site itself
  }
  return undefined;
}

function clean(f: Found): Found {
  const properties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(f.properties))
    if (value !== null) properties[key] = typeof value === "string" ? harmless(value) : value;
  const extra: Record<string, string> = {};
  for (const [key, value] of Object.entries(f.properties.extra ?? {})) {
    const text = /website|url/.test(key) ? webAddress(String(value)) : harmless(String(value));
    if (text !== undefined) extra[key] = text;
  }
  return { ...f, properties: { ...properties, extra } };
}

/** The credits as links, for `html_attributions`. */
export const creditLinks = (credits: Credit[] = []) =>
  credits.map(
    ({ name, url }) =>
      `<a href="${webAddress(url) ?? ""}" target="_blank" rel="noopener">${harmless(name)}</a>`,
  );

/** Languages the search index has names in; others get the place's own. */
const NAMES_IN = new Set(["en", "de", "fr", "nl"]);
export const searchLanguage = (language = env.language) => {
  const lang = language.slice(0, 2).toLowerCase();
  return NAMES_IN.has(lang) ? lang : undefined;
};

/** What a search found, by its id: details are answered from here, without a question. */
const seen = new Map<string, Found>();

/** Asks our search. All it finds comes in here. */
export async function askSearch(path: string, params: Parameters<typeof ask>[1]): Promise<Found[]> {
  const { features, attribution: credits = [] } = await ask<{
    features: Found[];
    attribution?: Credit[];
  }>(path, params);
  const lang = (params.lang ?? new URL(path, env.origin).searchParams.get("lang") ?? undefined) as
    | string
    | undefined;
  if (seen.size > 500) seen.clear();
  return features.map((feature) => {
    const f = { ...clean(feature), credits, lang };
    seen.set(idOf(f), f);
    return f;
  });
}

const ID =
  /^((?:(?:osm:[NWR]\d+|overture:[\w-]+)@|at:)(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?))(?::([a-z]+))?$/;

/**
 * The place an id of ours stands for, also one that a site has saved: the id has the position, and
 * there our search finds it again. The one lookup for the geocoder, the places and the routes.
 */
export async function lookUp(
  id: string,
  language?: string | null,
): Promise<{ found: Found; level: Level } | undefined> {
  const [, own = "", lat, lon, part] = ID.exec(id) ?? [];
  if (!own) {
    tell("place ids from Google can't be looked up: store the position or the address instead");
    return undefined;
  }
  const lang = searchLanguage(language ?? undefined);
  let found = seen.get(own);
  if (found?.lang !== lang) found = undefined;
  if (!found) {
    const near = await askSearch("/v0/reverse", {
      lat,
      lon,
      radius: 0.1,
      limit: 50,
      lang,
    });
    const name = own.replace(/@.*/, "");
    found = own.startsWith("at:") ? near[0] : first(near, (f) => nameOf(f) === name);
  }
  if (!found) return undefined;
  const level = part as Level | undefined;
  return { found, level: level && LEVELS.includes(level) ? level : levelOf(found) };
}

export interface AddressComponent {
  long_name: string;
  short_name: string;
  types: string[];
}

export interface GeocoderResult {
  address_components: AddressComponent[];
  formatted_address: string;
  geometry: {
    location: LatLng;
    location_type: string;
    viewport: LatLngBounds;
    bounds?: LatLngBounds;
  };
  place_id: string;
  types: string[];
  partial_match?: boolean;
}

export type Level =
  | "address"
  | "street"
  | "postcode"
  | "district"
  | "city"
  | "county"
  | "state"
  | "country";

/** Countries that write the number before the street. */
const NUMBER_FIRST = new Set([
  "US",
  "CA",
  "GB",
  "IE",
  "AU",
  "NZ",
  "FR",
  "LU",
  "MC",
  "ZA",
  "IN",
  "SG",
  "MY",
  "IL",
  "TH",
  "PH",
  "LK",
  "PK",
  "BD",
  "KE",
  "NG",
  "GH",
  "EG",
  "MA",
  "TN",
  "DZ",
]);
/** … and the town before the postcode. */
const POSTCODE_LAST = new Set(["US", "CA", "GB", "IE", "AU", "NZ", "IN", "SG", "ZA", "TH"]);

function countryName({ lang, properties }: Found): string | undefined {
  const { countrycode: code, country: fallback } = properties;
  if (!code) return fallback;
  try {
    return new Intl.DisplayNames([lang ?? env.language], { type: "region" }).of(code.toUpperCase());
  } catch {
    return fallback ?? code;
  }
}

const isStreet = (f: Found) => f.properties.type === "street" || f.properties.osm_key === "highway";

/** What kind of thing it is, in the API's words. */
export function levelOf(f: Found): Level {
  const { type, housenumber, street } = f.properties;
  if (type === "house" || housenumber) return "address";
  if (type === "street" || (isStreet(f) && street === undefined)) return "street";
  if (type === "postcode") return "postcode";
  if (type === "district" || type === "locality") return "district";
  if (type === "city") return "city";
  if (type === "county") return "county";
  if (type === "state") return "state";
  if (type === "country") return "country";
  return "address";
}

const TYPES: Record<Level, string[]> = {
  address: ["street_address"],
  street: ["route"],
  postcode: ["postal_code"],
  district: ["political", "sublocality", "sublocality_level_1"],
  city: ["locality", "political"],
  county: ["administrative_area_level_2", "political"],
  state: ["administrative_area_level_1", "political"],
  country: ["country", "political"],
};

/** From small to large. */
export const LEVELS: Level[] = [
  "address",
  "street",
  "district",
  "postcode",
  "city",
  "county",
  "state",
  "country",
];

const part = (name: string | undefined, types: string[], short = name): AddressComponent[] =>
  name ? [{ long_name: name, short_name: short ?? name, types }] : [];

/** Whether a part of an address is the one of this level. */
export const isOf = (level: Level) => (c: AddressComponent) =>
  c.types.join() === TYPES[level].join();

/** The address in parts, from `level` up. */
export function components(f: Found, level: Level): AddressComponent[] {
  const p = f.properties;
  const own = (of: Level) => (levelOf(f) === of ? p.name : undefined);
  const from = LEVELS.indexOf(level);
  const has = (l: Level) => LEVELS.indexOf(l) >= from;
  return [
    ...(has("address") ? part(p.housenumber, ["street_number"]) : []),
    ...(has("street") ? part(p.street ?? own("street"), ["route"]) : []),
    ...(has("district")
      ? part(own("district") ?? p.district, ["political", "sublocality", "sublocality_level_1"])
      : []),
    ...(has("city") ? part(own("city") ?? p.city, ["locality", "political"]) : []),
    ...(has("county")
      ? part(own("county") ?? p.county, ["administrative_area_level_2", "political"])
      : []),
    ...(has("state")
      ? part(own("state") ?? p.state, ["administrative_area_level_1", "political"])
      : []),
    ...part(countryName(f), ["country", "political"], p.countrycode?.toUpperCase()),
    ...(from <= LEVELS.indexOf("postcode")
      ? part(own("postcode") ?? p.postcode, ["postal_code"])
      : []),
  ];
}

const join = (...parts: Array<string | undefined>) => parts.filter(Boolean).join(" ");

/** One line, the way people in that country write it. */
export function formatted(f: Found, level: Level): string {
  const p = f.properties;
  const code = (p.countrycode ?? "").toUpperCase();
  const country = countryName(f);
  const own = (of: Level) => (levelOf(f) === of ? p.name : undefined);
  const from = LEVELS.indexOf(level);
  const streetName = p.street ?? own("street");
  const street =
    from === 0
      ? NUMBER_FIRST.has(code)
        ? join(p.housenumber, streetName)
        : join(streetName, p.housenumber)
      : from === 1
        ? streetName
        : undefined;
  const city = own("city") ?? p.city ?? p.locality ?? p.county;
  const postcode = own("postcode") ?? p.postcode;
  const withPostcode = from <= LEVELS.indexOf("postcode");
  const town = POSTCODE_LAST.has(code)
    ? [city, join(p.state, withPostcode ? postcode : undefined)].filter(Boolean).join(", ")
    : join(withPostcode ? postcode : undefined, city);
  const lines: Record<Level, Array<string | undefined>> = {
    address: [street, town],
    street: [street, town],
    district: [own("district") ?? p.district, town],
    postcode: [town],
    city: [town],
    county: [own("county") ?? p.county],
    state: [own("state") ?? p.state],
    country: [],
  };
  return [...new Set([...lines[level], country].filter(Boolean))].join(", ");
}

/** Half the size of the view around something without an extent, in degrees of latitude. */
const AROUND: Record<Level, number> = {
  address: 0.00135,
  street: 0.003,
  district: 0.02,
  postcode: 0.03,
  city: 0.08,
  county: 0.3,
  state: 1.5,
  country: 4,
};

export function extentOf(f: Found): LatLngBounds | undefined {
  const e = f.properties.extent;
  if (!e) return undefined;
  const [west, north, east, south] = e;
  return new LatLngBounds({
    south: Math.min(south, north),
    north: Math.max(south, north),
    west,
    east,
  });
}

export function viewportOf(f: Found, level: Level): LatLngBounds {
  const [lng, lat] = f.geometry.coordinates;
  const extent = levelOf(f) === level ? extentOf(f) : undefined;
  if (extent && level !== "address") return extent;
  const dLat = AROUND[level];
  const dLng = dLat / Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  return new LatLngBounds({
    south: lat - dLat,
    north: lat + dLat,
    west: lng - dLng,
    east: lng + dLng,
  });
}

const nameOf = ({ properties: p }: Found): string | undefined => {
  if (p.osm_type && p.osm_id) return `osm:${p.osm_type}${p.osm_id}`;
  const overture = p.extra?.["overture:id"];
  return overture && `overture:${overture}`;
};

/**
 * Ours, not Google's: `osm:N123@52.51627,13.37770`, and `…:city` for the city around it. A `place_id` a
 * site stored from Google can't be looked up, one of ours can (`lookUp`).
 */
export function idOf(f: Found, level = levelOf(f)): string {
  const [lng, lat] = f.geometry.coordinates;
  const name = nameOf(f);
  const at = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  return `${name ? `${name}@` : "at:"}${at}${level === levelOf(f) ? "" : `:${level}`}`;
}

/**
 * What a search found, with the site's country first (`region`): only another place of the same name
 * there goes before the best, so that "Paris" stays in France for a German page.
 */
export function inRegion(found: Found[], region: string | null | undefined): Found[] {
  const wanted = (region || env.region).toUpperCase().replace(/^UK$/, "GB");
  const best = found[0];
  const same = (f: Found) =>
    f.properties.countrycode?.toUpperCase() === wanted &&
    levelOf(f) === levelOf(best as Found) &&
    f.properties.name?.toLowerCase() === best?.properties.name?.toLowerCase();
  const own = wanted && first(found, same);
  return own ? [own, ...found.filter((f) => f !== own)] : found;
}

export function geocoderResult(f: Found, level = levelOf(f)): GeocoderResult {
  const p = f.properties;
  const [lng, lat] = f.geometry.coordinates;
  const own = level === levelOf(f);
  const extent = own ? extentOf(f) : undefined;
  const poi = own && level === "address" && !!p.name && !isStreet(f);
  return {
    address_components: components(f, level),
    formatted_address: formatted(f, level),
    geometry: {
      location: new LatLng(lat, lng),
      location_type:
        level === "address"
          ? p.housenumber
            ? "ROOFTOP"
            : "GEOMETRIC_CENTER"
          : level === "street"
            ? "GEOMETRIC_CENTER"
            : "APPROXIMATE",
      viewport: viewportOf(f, level),
      ...(extent && level !== "address" ? { bounds: extent } : {}),
    },
    place_id: idOf(f, level),
    types: poi
      ? p.housenumber
        ? ["street_address"]
        : ["establishment", "point_of_interest"]
      : TYPES[level],
  };
}
