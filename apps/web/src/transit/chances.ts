import type { Action } from "../state.tsx";
import { fetchChances, type TransitPlan, type TripChances } from "./motis.ts";

/** Asks how sure the arrivals of a plan are, once it is on screen: nobody waits for that. */
export async function loadChances(
  { chances }: Pick<TransitPlan, "chances">,
  commit: (action: Action) => void,
  signal?: AbortSignal,
) {
  if (!chances || signal?.aborted) return;
  // (without them the trips are as useful as before)
  const trips = await fetchChances(chances, signal).catch(() => new Map<string, TripChances>());
  commit({ type: "chancesLoaded", asked: chances.id, trips });
}
