/** No position for this long while driving: the signal is gone (a tunnel, indoors, …). */
export const GPS_WAITING_MS = 15_000;
/**
 * … and while the car stood at the last one. Some browsers send no position while the phone
 * doesn't move (Firefox on Android asks Android for one only every 0.5 m), so a red light or a
 * jam is no lost signal. Beyond this, though, the car may have driven off unseen.
 * (Not in the Android app: its own location source keeps sending while standing, and a trip
 * starts standing, so there it would only hide positions that never come for 2 minutes.)
 */
export const GPS_WAITING_STANDING_MS = 120_000;
/** Slower than this at the last position, the car stands (or is just stopping). */
export const STANDING_MPS = 2;

/** Whether `quietMs` without a position means the signal is lost, given the last speed. */
export function gpsLost(quietMs: number, lastSpeedMps: number | undefined): boolean {
  const standing = lastSpeedMps !== undefined && lastSpeedMps >= 0 && lastSpeedMps < STANDING_MPS;
  return quietMs >= (standing ? GPS_WAITING_STANDING_MS : GPS_WAITING_MS);
}
