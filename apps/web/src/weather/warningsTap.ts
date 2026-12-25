import type { LngLat } from "../lib/geo.ts";

/**
 * A tap on the map that nothing else takes (map/MapInteractions.tsx): zoomed out it would do
 * nothing, so the warnings layer shows what holds there. Closer in the tap opens the card of that
 * place, which has its warnings: the layer adds only their exact areas (`quiet`).
 */
type Listener = (at: LngLat, quiet: boolean) => void;
const listeners = new Set<Listener>();

export function tapWarnings(at: LngLat, quiet = false): void {
  for (const l of listeners) l(at, quiet);
}

export function onTapWarnings(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
