/** Why there is no position: access refused, no signal, or none for a while. */
export type GpsProblem = "denied" | "unavailable" | "waiting";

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

/** Same limits as Android's LocationSource. High accuracy is a request, not a guarantee. */
export const GUIDANCE_MAX_ACCURACY_M = 200;
const GUIDANCE_MAX_AGE_MS = 10_000;

export function usablePosition(accuracyM: number, ageMs: number): boolean {
  return accuracyM <= GUIDANCE_MAX_ACCURACY_M && ageMs <= GUIDANCE_MAX_AGE_MS;
}

/**
 * The first position can be kilometres off while the phone finds GPS. Watch until a usable
 * one arrives. The browser's timeout covers getting a position, not a stream of coarse ones.
 */
export async function routePosition(): Promise<GeolocationPosition> {
  const timeout = 10_000;
  let watch: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<GeolocationPosition>((resolve, reject) => {
      const waitForBetter = () => {
        timer ??= setTimeout(() => reject(new Error("no precise position")), timeout);
      };
      watch = navigator.geolocation.watchPosition(
        (pos) => {
          if (usablePosition(pos.coords.accuracy, Date.now() - pos.timestamp)) resolve(pos);
          else waitForBetter();
        },
        (error) => {
          // A temporary loss of signal can be followed by a fix on the same watch.
          if (error.code === error.POSITION_UNAVAILABLE) waitForBetter();
          else reject(error);
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout },
      );
    });
  } finally {
    clearTimeout(timer);
    if (watch !== undefined) navigator.geolocation.clearWatch(watch);
  }
}
