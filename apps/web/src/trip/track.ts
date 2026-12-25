import { type LngLat, lineLength } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import type { Action } from "../state.tsx";

/** Valhalla's limit for matching a track to the roads (service_limits.trace). */
export const MAX_TRACK_M = 195_000;

export const pin = (lngLat: LngLat, name: string): Place => ({
  id: `pin:${lngLat[0].toFixed(6)},${lngLat[1].toFixed(6)}`,
  name,
  lngLat,
  isPin: true,
});

/** A trip along a track, from its first point to its last; undefined without two of them. */
export function followTrack(track: LngLat[]): Action | "too-long" | undefined {
  const first = track[0];
  const last = track.at(-1);
  if (!first || !last || track.length < 2) return undefined;
  if (lineLength(track) > MAX_TRACK_M) return "too-long";
  return {
    type: "setTrack",
    track,
    waypoints: [pin(first, t("trackStart")), pin(last, t("trackEnd"))],
  };
}
