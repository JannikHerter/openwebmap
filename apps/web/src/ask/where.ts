import type { AskQuery, AskReach, AskTime, AskWhere } from "@openwebmap/shared/ask";
import { fetchRoutes, type RouteOptions, type TravelMode } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { loadZones } from "../lib/zone.ts";
import { isViewingLive } from "../live/LiveShare.tsx";
import { currentView } from "../map/MapView.tsx";
import { type SavedPlace, sameName } from "../place/saved.ts";
import { myLocationPlace, searchBias } from "../search/PlaceInput.tsx";
import { calledAbroad, type Place, searchPlaces } from "../search/photon.ts";
import { type Bounds, lastPosition, PIVOT_POSITION_MAX_AGE_MS } from "../search/pivot.ts";
import type { AskedAt } from "../state.tsx";
import { alongWay, aroundView, outlines, reach, rounded } from "./around.ts";
import { isEverywhere, isMeant, isNear, isRiver, isTown, ownWords, savedFor } from "./ownWords.ts";

/**
 * Where to look for the answers. It is found out here, on the device: the service that reads the
 * question gets neither the position nor what "my mother" means, and the one that answers gets
 * points and a line, no names.
 */

/** What only the user can say. */
export type Missing =
  /** `text`: their words for it, `START` for where they are; `among`: saved places it may be. */
  | { need: "place"; text: string; among: SavedPlace[] }
  /** No position for "near me". */
  | { need: "position" }
  | { need: "route"; from: Place; to: Place };

/** The start of a trip that the question doesn't name, as a key of `Asked.picked`. */
export const START = "";

interface Known {
  picked: Record<string, Place>;
  saved: SavedPlace[];
}

async function findPlace(
  text: string,
  { picked, saved }: Known,
  signal: AbortSignal,
): Promise<Place | Missing> {
  const chosen = picked[text];
  if (chosen) return chosen;
  const { among, sure } = savedFor(text, saved);
  if (sure && among.length === 1 && among[0]) return among[0];
  // the search would find some bar called "Mother"
  if (among.length || ownWords(text).own) return { need: "place", text, among };
  const { words } = ownWords(text);
  const bias = searchBias();
  const found = await searchPlaces(text, { ...bias, limit: 8, signal });
  // (what is far away has to be the first thing found)
  const [first, ...others] = found;
  const meant = first && isMeant(first, words, bias.near) ? first : undefined;
  // (nor is "the Donau" a physiotherapist of that name)
  const river = found.some((place) => isRiver(place) && sameName(place.name, words));
  const other = river
    ? undefined
    : others.find((place) => isMeant(place, words, bias.near) && isNear(place, bias.near));
  if (meant || other) return (meant ?? other) as Place;
  // ("Munich" on a German map)
  if (first && isTown(first) && !isEverywhere(words) && (await calledAbroad(first, words, signal)))
    return first;
  return { need: "place", text, among };
}

/** Where the user is; undefined if they don't say. A recent position at once, as in the search. */
async function findMe(use: "route" | "nearby"): Promise<Place | undefined> {
  const fix = lastPosition();
  if (use === "nearby" && fix && Date.now() - fix.at < PIVOT_POSITION_MAX_AGE_MS)
    return { id: "my-location", name: t("myLocation"), lngLat: fix.lngLat, isMyLocation: true };
  return myLocationPlace(use).catch(() => undefined);
}

const MODES = { car: "auto", bike: "bicycle", walk: "pedestrian", transit: "transit" } as const;
export const travelMode = (where: AskWhere): TravelMode | undefined =>
  where.kind === "route" || where.kind === "reach" ? MODES[where.mode ?? "car"] : undefined;

async function wayBetween(
  from: LngLat,
  to: LngLat,
  mode: TravelMode,
  options: RouteOptions,
  signal: AbortSignal,
): Promise<LngLat[]> {
  if (mode !== "transit")
    return (await fetchRoutes([from, to], mode, options, signal))[0]?.shape ?? [];
  const { optionsQuery, planTransit } = await import("../transit/motis.ts");
  const plan = await planTransit({ from, to, arriveBy: false, ...optionsQuery(options) }, signal);
  return (plan.itineraries[0] ?? plan.walk)?.legs.flatMap((leg) => leg.shape) ?? [];
}

/** The router's longest isochrone, and the transit service's longest trip. */
const MOST_MIN = 120;
const MOST_TRANSIT_MIN = 180;
const LEAST_TRANSIT_MIN = 10;

/** "Five hours by train" as far as we can look, so that it is said what the answer is for. */
export function withinReach(query: AskQuery): AskQuery {
  const most = <T extends AskWhere | undefined>(where: T): T => {
    if (where?.kind !== "reach") return where;
    const [min, max] =
      where.mode === "transit" ? [LEAST_TRANSIT_MIN, MOST_TRANSIT_MIN] : [1, MOST_MIN];
    return { ...where, withinMin: Math.min(max, Math.max(min, where.withinMin)) };
  };
  return {
    ...query,
    where: most(query.where),
    stops: query.stops.map((s) => (s.where ? { ...s, where: most(s.where) } : s)),
  };
}

/** What one gets to in time. (Whole minutes from a rounded start: not exactly where they are.) */
async function reachFrom(
  from: LngLat,
  where: AskWhere,
  options: RouteOptions,
  leave: number | undefined,
  signal: AbortSignal,
): Promise<AskReach> {
  if (where.kind !== "reach") return {};
  if (leave !== undefined) {
    const [lon, lat] = rounded(from);
    const q = new URLSearchParams({
      lat: String(lat),
      lon: String(lon),
      time: String(leave),
      max: String(Math.min(MOST_TRANSIT_MIN, Math.max(LEAST_TRANSIT_MIN, where.withinMin)) * 60),
    });
    const res = await fetch(`/api/transit/v1/reach?${q}`, { signal: withTimeout(signal, 60_000) });
    if (!res.ok) throw new Error(`transit/reach: HTTP ${res.status}`);
    return (await res.json()) as AskReach;
  }
  if (where.mode === "transit") return {};
  const { fetchIsochrone } = await import("../reach/isochrone.ts");
  const { features } = await fetchIsochrone(
    rounded(from),
    Math.min(MOST_MIN, where.withinMin),
    MODES[where.mode],
    options,
    signal,
  );
  return {
    rings: outlines(
      features.flatMap(({ geometry: g }) =>
        g.type === "Polygon"
          ? g.coordinates
          : g.type === "MultiPolygon"
            ? g.coordinates.flat()
            : [],
      ) as LngLat[][],
    ),
  };
}

/** The day a later stop names for itself: "a museum on Saturday, then a pool on Sunday". */
export const ownDay = ({ stops }: Pick<AskQuery, "stops">, i: number) => {
  const day = stops[i]?.time?.day;
  return day && day !== stops[0]?.time?.day ? day : undefined;
};
export const byTransit = (where: AskWhere | undefined) =>
  where?.kind === "reach" && where.mode === "transit";

/** Where all the stops are: the question's place, and those of stops that have one of their own. */
export async function locateAll(
  { where, stops }: Pick<AskQuery, "where" | "stops">,
  area: Bounds,
  options: RouteOptions,
  known: Known,
  signal: AbortSignal,
): Promise<AskedAt | Missing> {
  // (two stops in one place are looked up once)
  const found = new Map<string, Promise<AskedAt | Missing>>();
  const at = (where: AskWhere, i = 0) => {
    // (the trains of that day)
    const time = stops[ownDay({ stops }, i) ? i : 0]?.time;
    const key = JSON.stringify([where, byTransit(where) ? time : null]);
    const place = found.get(key) ?? locate(where, time, area, options, known, signal);
    found.set(key, place);
    return place;
  };
  const all = await at(where);
  if ("need" in all) return all;
  const own: Record<number, AskedAt> = {};
  for (const [i, stop] of stops.entries()) {
    const there = stop.where ?? (byTransit(where) && ownDay({ stops }, i) ? where : undefined);
    if (!there) continue;
    const place = await at(there, i);
    if ("need" in place) return place;
    own[i] = place;
  }
  return Object.keys(own).length ? { ...all, stops: own } : all;
}

/** Turns "near me", "in Ulm" or "on the way to my mother" into a point or a line. */
async function locate(
  where: AskWhere,
  time: AskTime | undefined,
  area: Bounds,
  options: RouteOptions,
  known: Known,
  signal: AbortSignal,
): Promise<AskedAt | Missing> {
  // the view follows a watched live share: its middle is where the sharer is (ADR 0009)
  if (where.kind === "map" && !isViewingLive())
    return { ...aroundView(currentView(), area), places: [] };
  if (where.kind === "map" || where.kind === "me") {
    const here = await findMe("nearby");
    return here ? { around: rounded(here.lngLat), places: [here] } : { need: "position" };
  }
  if (where.kind === "place") {
    const place = await findPlace(where.text, known, signal);
    if ("need" in place) return place;
    return {
      around: rounded(place.lngLat),
      ...(place.bbox ? { radiusM: reach(place.bbox) } : {}),
      places: [place],
    };
  }
  const to = where.kind === "route" ? await findPlace(where.to, known, signal) : undefined;
  if (to && "need" in to) return to;
  const from = where.from
    ? await findPlace(where.from, known, signal)
    : (known.picked[START] ?? (await findMe("route")));
  if (!from) return { need: "place", text: START, among: [] };
  if ("need" in from) return from;
  if (where.kind === "reach" || !to) {
    let [leave, day]: [leave?: number, day?: AskTime["day"]] = [];
    if (where.kind === "reach" && where.mode === "transit") {
      const { startOf } = await import("./dayOut.ts");
      const zone = (await loadZones([from.lngLat]))(from.lngLat);
      ({ leave, day } = startOf(time, where.withinMin, Date.now(), zone));
    }
    return {
      around: rounded(from.lngLat),
      reach: await reachFrom(from.lngLat, where, options, leave, signal),
      ...(leave === undefined ? {} : { leave }),
      ...(day ? { day } : {}),
      places: [from],
    };
  }
  const mode = travelMode(where) ?? "auto";
  const line = await wayBetween(from.lngLat, to.lngLat, mode, options, signal).catch((err) => {
    signal.throwIfAborted();
    if ((err as { noRoute?: boolean }).noRoute || (err as { tooFar?: boolean }).tooFar) return [];
    throw err;
  });
  if (line.length < 2) return { need: "route", from, to };
  return {
    around: rounded(from.lngLat),
    route: alongWay(line, mode),
    places: [from, to],
  };
}
