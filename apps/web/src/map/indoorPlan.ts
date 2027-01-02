import { useSyncExternalStore } from "react";
import type { Place } from "../search/photon.ts";

// The active card supplies the whole directory, even when its list is filtered.
let plan: { level: string; places: Place[] } = { level: "0", places: [] };
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useIndoorPlan = () => useSyncExternalStore(subscribe, () => plan);

function update(change: Partial<typeof plan>) {
  plan = { ...plan, ...change };
  for (const listener of listeners) listener();
}

export function showIndoorPlaces(places: Place[]) {
  update({ places });
  return () => update({ places: [] });
}

export function requestIndoorLevel(level: string) {
  update({ level });
}
