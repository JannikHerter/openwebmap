import {
  parseTransitCredits,
  TRANSIT_CREDITS,
  type TransitCredits,
} from "@openwebmap/shared/transit-attribution";

let current = TRANSIT_CREDITS;

/** Whose timetables and shared vehicles the last answer was made of. */
export const transitCredits = (): TransitCredits => current;

/** Keeps the credits a plan or departure board came with (a trip's stops come without). */
export function keepTransitCredits(answer: unknown) {
  current = parseTransitCredits((answer as { credits?: unknown } | null)?.credits) ?? current;
}
