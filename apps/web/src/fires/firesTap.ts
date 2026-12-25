import type { LngLat } from "../lib/geo.ts";

/**
 * A tap on the map that nothing else takes (map/MapInteractions.tsx): the wildfire layer shows
 * what it has there. True: it had something, and no pin is needed.
 */
type Listener = (at: LngLat, zoom: number) => boolean;
let listener: Listener | undefined;

export const tapFires: Listener = (at, zoom) => listener?.(at, zoom) ?? false;

export function onTapFires(taps: Listener): () => void {
  listener = taps;
  return () => {
    if (listener === taps) listener = undefined;
  };
}
