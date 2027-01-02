import {
  type Credit,
  parseTransitCredits,
  TRANSIT_CREDITS,
  type TransitCredits,
} from "@openwebmap/shared/transit-attribution";
import type { TransitItinerary } from "./motis.ts";

let current = TRANSIT_CREDITS;

/** Whose timetables and shared vehicles the last answer was made of. */
export const transitCredits = (): TransitCredits => current;

/**
 * Whose shared vehicles these connections use, each publisher once: as their legs say, else as the
 * last answer did. Empty without a shared vehicle.
 */
export function sharingCredits(itineraries: TransitItinerary[]): Credit[] {
  const rentals = itineraries.flatMap((it) => it.legs.flatMap((l) => l.rental ?? []));
  if (rentals.some((r) => !r.credit)) return current.sharing;
  const all = rentals.flatMap((r) => r.credit ?? []);
  return [...new Map(all.map((c) => [`${c.name} ${c.licence}`, c])).values()];
}

/** Keeps the credits a plan or departure board came with (a trip's stops come without). */
export function keepTransitCredits(answer: unknown) {
  current = parseTransitCredits((answer as { credits?: unknown } | null)?.credits) ?? current;
}
