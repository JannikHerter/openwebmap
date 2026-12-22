import { RateLimiter } from "@openwebmap/shared/limits";

export { RateLimiter };

/**
 * Defaults: place cards call media, reviews and street photos once each (a person opening a
 * card a second is far below this; the second media request after an early answer is free,
 * `takeFollowUp`); map tiles come in bursts of a few hundred per view.
 * The electric car's charging stops (`/v1/charging/along`, a few per route) count on their
 * own: a trip planned after a dozen place cards (or behind a shared address) isn't refused
 * for what the cards used. The e2e tests are one client: the charging stops test failed
 * when the place cards of the tests before it had used up `lookups`.
 */
export function defaultLimits() {
  return {
    lookups: new RateLimiter(60, 1),
    tiles: new RateLimiter(1200, 20),
    charging: new RateLimiter(60, 1),
  };
}
