import { readStored } from "../lib/storage.ts";
import type { TransitTime } from "../state.tsx";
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

/**
 * A usable trip with any of the preferred modes. "Later" can go beyond an arrival deadline;
 * MOTIS works in whole minutes. A transitModes filter in the request would lose mixed trips
 * and alternatives. Android: TransitSearch in core/api/Transit.kt.
 */
export function usesPreferredMode(
  trip: TransitItinerary,
  { preferredModes, transitTime }: { preferredModes: VehicleKind[]; transitTime: TransitTime },
) {
  const { arriveBy, time } = transitTime;
  const minute = (ms: number) => Math.floor(ms / 60_000);
  return (
    !trip.cancelled &&
    (!arriveBy || time === undefined || minute(trip.end) <= minute(time)) &&
    trip.legs.some((leg) => leg.vehicle && preferredModes.includes(leg.vehicle))
  );
}

/** With a shared vehicle on the way. */
export const usesSharing = (it: TransitItinerary) => it.legs.some((l) => l.kind === "rental");
