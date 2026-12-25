import type { ReviewSummariesResponse, ReviewSummary } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { formatDecimal } from "../lib/format.ts";
import { withTimeout } from "../lib/http.ts";
import { tn } from "../lib/i18n.ts";
import { readStored, writeStored } from "../lib/storage.ts";
import type { Place } from "../search/photon.ts";
import { ratingToStars } from "./mangrove.ts";

/**
 * Ratings around the place card: which places can be reviewed, the open-review summaries of a
 * result list (from the places service's copy of Mangrove, one request per list), hotel
 * classifications from OSM, and which places this device already rated (kept on the device,
 * so a trip's end doesn't ask again).
 */

/** Towns, areas and dropped pins get no reviews: reviews are about places you visit. */
export const reviewable = (place: Place): boolean =>
  !place.isPin &&
  !place.isMyLocation &&
  !!place.name &&
  !/^(place|boundary)[:=]/.test(place.category ?? "");

/** Whether its opening hours can be reported: not a street's or a forest's. */
export const hasHours = (place: Place): boolean =>
  !!place.tags?.opening_hours ||
  (reviewable(place) && !/^(highway|natural|waterway|landuse)[:=]/.test(place.category ?? ""));

/** "node/123" for the review's metadata and lookups. */
export const osmRef = (place: Place): string | undefined =>
  place.osm ? `${place.osm.type}/${place.osm.id}` : undefined;

/** A 0–100 rating as stars with one decimal: 75 → 4. */
export const starsOf = (rating: number): number => Math.round(ratingToStars(rating) * 10) / 10;

/** "★ 4.2 (3)" for a result list, with what it means for screen readers. */
export function ratingBadge(s: ReviewSummary): { text: string; label: string } | undefined {
  if (s.average === undefined) return undefined;
  const n = formatDecimal(starsOf(s.average));
  return {
    text: `★ ${n} (${s.count})`,
    // the count picks the plural form, `n` is the stars
    label: tn("ratingInList", s.count, { n, count: s.count }),
  };
}

const HOTEL_KINDS = /^tourism=(hotel|motel|guest_house|apartment|hostel)$/;

/**
 * The official classification of a hotel (OSM `stars`: "4", "4S", "3.5"), as "4 stars
 * superior". Not a rating by visitors, and only for places to stay: on a restaurant `stars`
 * may mean anything (Michelin has its own key).
 */
export function hotelStarsLabel(category: string | undefined, stars: string | undefined) {
  if (!stars || !HOTEL_KINDS.test(category ?? "")) return undefined;
  const m = /^\s*([1-5](?:[.,]5)?)\s*(s|sup|superior)?\s*$/i.exec(stars);
  if (!m?.[1]) return undefined;
  const count = Number(m[1].replace(",", "."));
  return tn(m[2] ? "hotelStarsSuperior" : "hotelStars", count, { n: formatDecimal(count) });
}

// --- This device's ratings -------------------------------------------------------------------

const RATED = "rated-places";
const PROMPT_OFF = "review-prompt-off";

/** Whether this device published a review of the place (by its OSM object). */
export const ratedHere = (osm: string | undefined): boolean =>
  !!osm && readStored<string[]>(RATED, []).includes(osm);

export function rememberRated(osm: string | undefined): void {
  if (!osm) return;
  const list = readStored<string[]>(RATED, []).filter((x) => x !== osm);
  writeStored(RATED, [osm, ...list].slice(0, 300));
}

export const promptOff = (): boolean => readStored<boolean>(PROMPT_OFF, false);
export const turnPromptOff = (): void => void writeStored(PROMPT_OFF, true);

/**
 * Ask after a trip to this place? A reviewable place of OSM, not rated here before. Not a
 * house or a street: trips end at homes too, and a review of one would publish an address.
 */
export const askAfterArrival = (place: Place | null | undefined): place is Place =>
  !!place &&
  reviewable(place) &&
  !!place.osm &&
  !/^(building|highway)[:=]/.test(place.category ?? "") &&
  !promptOff() &&
  !ratedHere(osmRef(place));

// --- Summaries for result lists --------------------------------------------------------------

/** Answers already had, by place id: panning a list doesn't ask again. */
const known = new Map<string, ReviewSummary | null>();
const MAX_KNOWN = 2000;
/** After a review of the place was written, edited or deleted here: the next list asks again. */
export const forgetSummary = (place: Place): void => void known.delete(place.id);
const BATCH = 50;

export async function fetchReviewSummaries(
  places: Place[],
  signal?: AbortSignal,
): Promise<Map<string, ReviewSummary | null>> {
  const missing = places.filter((p) => reviewable(p) && !known.has(p.id));
  for (let i = 0; i < missing.length; i += BATCH) {
    const chunk = missing.slice(i, i + BATCH);
    const res = await fetch("/api/places/v1/reviews/summary", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        places: chunk.map((p) => ({
          // filed under the local name ("Kölner Dom"), as on the card; the shown one too
          name: p.tags?.name ?? p.name,
          ...(p.tags?.name && p.tags.name !== p.name ? { alt: p.name } : {}),
          lat: Number(p.lngLat[1].toFixed(6)),
          lon: Number(p.lngLat[0].toFixed(6)),
          ...(p.osm ? { osm: osmRef(p) } : {}),
          wikipedia: p.tags?.wikipedia,
          ...(p.city ? { city: p.city } : {}),
        })),
      }),
      signal: withTimeout(signal),
    });
    if (!res.ok) break;
    const { summaries } = (await res.json()) as ReviewSummariesResponse;
    if (known.size > MAX_KNOWN) known.clear();
    chunk.forEach((p, j) => {
      known.set(p.id, summaries[j] ?? null);
    });
  }
  return new Map(places.map((p) => [p.id, known.get(p.id) ?? null]));
}

/** Open-review summaries of the places in a list, by id (none until they are there). */
export function useReviewSummaries(places: Place[]): Map<string, ReviewSummary | null> {
  const [byId, setById] = useState<Map<string, ReviewSummary | null>>(new Map());
  const key = places.map((p) => p.id).join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` captures the places
  useEffect(() => {
    if (!places.length) return;
    const controller = new AbortController();
    fetchReviewSummaries(places, controller.signal)
      .then(setById)
      .catch(() => {});
    return () => controller.abort();
  }, [key]);
  return byId;
}
