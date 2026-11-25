import { RateLimiter } from "@openwebmap/shared/limits";

export { RateLimiter };

/**
 * Defaults: place cards call media, reviews and street photos once each (a person opening a
 * card a second is far below this); map tiles come in bursts of a few hundred per view.
 */
export function defaultLimits() {
  return { lookups: new RateLimiter(60, 1), tiles: new RateLimiter(1200, 20) };
}
