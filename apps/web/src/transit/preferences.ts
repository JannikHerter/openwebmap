import { readStored } from "../lib/storage.ts";
import type { AppState } from "../state.tsx";
import type { TransitItinerary, VehicleKind } from "./motis.ts";

export const MODE_KEY = "preferred-transit-modes";
export const MODES = [
  ["subway", "ptSubway"],
  ["tram", "ptTram"],
  ["train", "ptRail"],
  ["bus", "ptBus"],
] as const;

export function storedModes(): VehicleKind[] {
  const saved = readStored<unknown>(MODE_KEY, []);
  return MODES.map(([mode]) => mode).filter((mode) => Array.isArray(saved) && saved.includes(mode));
}

/** Pages can cross the original search time. MOTIS includes the whole requested minute. */
export function withinTransitTime(
  trip: TransitItinerary,
  { transitTime, transitRequestedAt }: AppState,
) {
  const minute = (ms: number) => Math.floor(ms / 60_000);
  const at = minute(transitTime.time ?? transitRequestedAt);
  return transitTime.arriveBy ? minute(trip.end) <= at : minute(trip.start) >= at;
}

/** A transitModes filter in the request would lose mixed trips and alternatives.
 * Android: TransitSearch in core/api/Transit.kt. */
export function usesPreferredMode(trip: TransitItinerary, state: AppState) {
  return (
    !trip.cancelled &&
    withinTransitTime(trip, state) &&
    trip.legs.some((leg) => leg.vehicle && state.preferredModes.includes(leg.vehicle))
  );
}

/** With a shared vehicle on the way. */
export const usesSharing = (it: TransitItinerary) => it.legs.some((l) => l.kind === "rental");
