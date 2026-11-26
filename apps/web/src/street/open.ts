import type { LngLat } from "../lib/geo.ts";

/**
 * "Show the street photos here" from anywhere (the map's context menu) without importing the
 * viewer: StreetPhotosLayer listens and opens it.
 */
type Listener = (at: LngLat) => void;
const listeners = new Set<Listener>();

export function openStreetPhotos(at: LngLat): void {
  for (const l of listeners) l(at);
}

export function onOpenStreetPhotos(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
