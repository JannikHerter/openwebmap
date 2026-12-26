import { env, tell } from "../base/env.ts";
import { first } from "../base/first.ts";
import {
  type LatLngBounds,
  type LatLngBoundsLiteral,
  type LatLngLike,
  toBounds,
  toLatLng,
} from "../base/latlng.ts";
import { publish } from "../base/publish.ts";
import { answer, statusOf } from "./api.ts";
import {
  askSearch,
  type Found,
  type GeocoderResult,
  geocoderResult,
  inRegion,
  type Level,
  levelOf,
  lookUp,
} from "./photon.ts";

export interface GeocoderRequest {
  address?: string | null;
  location?: LatLngLike | null;
  /** (What `location` was called until 2013.) */
  latLng?: LatLngLike | null;
  placeId?: string | null;
  bounds?: LatLngBounds | LatLngBoundsLiteral | null;
  region?: string | null;
  language?: string | null;
  componentRestrictions?: {
    country?: string | string[];
    locality?: string;
    postalCode?: string;
    administrativeArea?: string;
    route?: string;
  } | null;
}

/** Languages the search index has names in; others get the place's own. */
const NAMES_IN = new Set(["en", "de", "fr", "nl"]);
export const searchLanguage = (language = env.language) => {
  const lang = language.slice(0, 2).toLowerCase();
  return NAMES_IN.has(lang) ? lang : undefined;
};

const COORDINATES = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

/** What contains the position, from the address to the country, as one answer each. */
export function around(features: Found[]): GeocoderResult[] {
  if (!features.length) return [];
  // a house with a number is what a site wants from a click on the map, not the bench beside it
  const house = first(features, (f) => f.properties.housenumber && f.properties.street);
  const best = house ?? (features[0] as Found);
  const p = best.properties;
  const levels: Level[] = [];
  if (levelOf(best) === "address") levels.push("address");
  if (p.street || levelOf(best) === "street") levels.push("street");
  if (p.district) levels.push("district");
  if (p.postcode) levels.push("postcode");
  if (p.city || levelOf(best) === "city") levels.push("city");
  if (p.county) levels.push("county");
  if (p.state) levels.push("state");
  if (p.countrycode) levels.push("country");
  return levels.map((level) => geocoderResult(best, level));
}

async function find(request: GeocoderRequest): Promise<GeocoderResult[]> {
  const lang = searchLanguage(request.language ?? undefined);
  let at = toLatLng(request.location ?? request.latLng);
  const address = request.address?.toString().trim();
  const id = request.placeId?.toString();
  if (id) {
    const place = await lookUp(id);
    return place ? [geocoderResult(place.found, place.level)] : [];
  }
  const typed = COORDINATES.exec(address ?? "");
  if (typed) at = toLatLng({ lat: Number(typed[1]), lng: Number(typed[2]) });

  if (at) {
    const features = await askSearch("/v0/reverse", {
      lat: at.lat(),
      lon: at.lng(),
      limit: 10,
      radius: 1,
      lang,
    });
    return around(features);
  }
  const { country, postalCode, locality, administrativeArea, route } =
    request.componentRestrictions ?? {};
  if (locality || administrativeArea || route)
    tell(
      "componentRestrictions: only country and postalCode rule places out, the rest is searched",
    );
  const countries = (Array.isArray(country) ? country : [country]).flatMap((c) =>
    c ? [c.toUpperCase()] : [],
  );
  const box = toBounds(request.bounds);
  const centre = box?.getCenter();
  const features = await askSearch("/v0/search", {
    q: [address, route, postalCode, locality, administrativeArea].filter(Boolean).join(", "),
    limit: 15,
    lang,
    ...(centre ? { lat: centre.lat(), lon: centre.lng() } : {}),
  });
  const allowed = features.filter(
    ({ properties: p }) =>
      (!countries.length || countries.includes((p.countrycode ?? "").toUpperCase())) &&
      (!postalCode || (p.postcode ?? p.name)?.replace(/\s/g, "") === postalCode.replace(/\s/g, "")),
  );
  return inRegion(allowed, request.region)
    .slice(0, 5)
    .map((f) => geocoderResult(f));
}

/** `google.maps.Geocoder` */
export class GeocoderImpl {
  _init() {}
  geocode(
    request: GeocoderRequest,
    callback?: ((results: GeocoderResult[] | null, status: string) => void) | null,
  ): Promise<{ results: GeocoderResult[] }> {
    const asked =
      request &&
      (request.address ||
        request.location ||
        request.latLng ||
        request.placeId ||
        request.componentRestrictions);
    const work = asked
      ? find(request).then(
          (results) => ({ status: results.length ? "OK" : "ZERO_RESULTS", results }),
          (error: unknown) => ({ status: statusOf(error), results: [] as GeocoderResult[] }),
        )
      : Promise.resolve({ status: "INVALID_REQUEST", results: [] as GeocoderResult[] });
    return answer(
      "Geocoding Service",
      work.then(({ status, results }) => ({
        status,
        result: { results },
        callbackResult: status === "OK" || status === "ZERO_RESULTS" ? results : null,
      })),
      callback,
    );
  }
}
export const Geocoder = publish(GeocoderImpl, "Geocoder");
