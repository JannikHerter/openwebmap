/**
 * When the radar asks for a frame again. A frame that took SLOW_MS may be DWD's alone: the
 * server gives the Swiss and Austrian data 6 s, then draws them in once they are there
 * (apps/places radar.ts). In the first COLD_MS after the radar is turned on, any frame is asked
 * for again: the server may have made it (fast, from memory) before GeoSphere's run came, and
 * an image source can't tell. Asked again after each of AGAIN_MS (GeoSphere's first answer for
 * a run takes 20–47 s).
 */
export const SLOW_MS = 5000;
export const COLD_MS = 60_000;
export const AGAIN_MS = [15_000, 60_000];

/** Whether a frame that took `tookMs` to load, `onForMs` after the radar was turned on, is asked again. */
export function asksAgain(tookMs: number, onForMs: number): boolean {
  return tookMs >= SLOW_MS || onForMs <= COLD_MS;
}
