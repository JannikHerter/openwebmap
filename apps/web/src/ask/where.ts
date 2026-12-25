import type { AskWhere } from "@openwebmap/shared/ask";
import { fetchRoutes, type RouteOptions, type TravelMode } from "../directions/valhalla.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { isViewingLive } from "../live/LiveShare.tsx";
import { currentView } from "../map/MapView.tsx";
import type { SavedPlace } from "../place/saved.ts";
import { myLocationPlace, searchBias } from "../search/PlaceInput.tsx";
import { type Place, searchPlaces } from "../search/photon.ts";
import { type Bounds, lastPosition, PIVOT_POSITION_MAX_AGE_MS } from "../search/pivot.ts";
import type { AskedAt } from "../state.tsx";
import { alongWay, aroundView, reach, rounded } from "./around.ts";
import { ownWords, savedFor } from "./ownWords.ts";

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
  const among = savedFor(text, saved);
  if (among.length === 1 && among[0]) return among[0];
  // the search would find some bar called "Mother"
  if (among.length || ownWords(text).own) return { need: "place", text, among };
  const [found] = await searchPlaces(text, { ...searchBias(), limit: 1, signal });
  return found ?? { need: "place", text, among };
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
  where.kind === "route" ? MODES[where.mode ?? "car"] : undefined;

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

/** Turns "near me", "in Ulm" or "on the way to my mother" into a point or a line. */
export async function locate(
  where: AskWhere,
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
  const to = await findPlace(where.to, known, signal);
  if ("need" in to) return to;
  const from = where.from
    ? await findPlace(where.from, known, signal)
    : (known.picked[START] ?? (await findMe("route")));
  if (!from) return { need: "place", text: START, among: [] };
  if ("need" in from) return from;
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
