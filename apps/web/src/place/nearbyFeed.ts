import { boxAround } from "../charging/charging.ts";
import type { LngLat } from "../lib/geo.ts";
import type { Place } from "../search/photon.ts";

type Box = [number, number, number, number];
type Lookup<T> = (box: Box, signal: AbortSignal) => Promise<T>;

/** Leave room for the list's padded availability lookup and the card's own box. */
export function nearbyBox([lon, lat]: LngLat, radiusKm: number): Box {
  const dLat = radiusKm / 111 + 0.003;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
}

// The coordinate pair survives tag updates on the card. Use its identity so an unrelated
// search at the same spot can't take over, and promises stay out of browser history.
const pending = new WeakMap<
  LngLat,
  { answer: Promise<unknown>; detach: () => void; abort: () => void; card?: AbortSignal }
>();

/** Search a whole area. Changing the search cancels even a single slow feed. */
export function listFeed<T>(
  places: Place[],
  lookup: Lookup<T>,
  box: Box,
  signal: AbortSignal,
): Promise<T | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  const controller = new AbortController();
  const abort = () => controller.abort();
  const detach = () => signal.removeEventListener("abort", abort);
  signal.addEventListener("abort", abort, { once: true });
  const answer = lookup(box, controller.signal)
    .catch(() => undefined)
    .finally(() => {
      detach();
      for (const { lngLat } of places) {
        if (pending.get(lngLat) === feed) pending.delete(lngLat);
      }
    });
  const feed = { answer, detach, abort };
  for (const place of places) pending.set(place.lngLat, feed);
  return answer;
}

/** Keep only this place's request alive when opening its card unmounts the list. */
export function keepFeedForCard(place: Place) {
  pending.get(place.lngLat)?.detach();
}

/** Let the covering answer reach the cache first. A failed or truncated answer isn't
 * cached, so the card still gets its own lookup. */
export async function cardFeed<T>(
  at: LngLat,
  lookup: Lookup<T>,
  radiusM: number,
  signal: AbortSignal,
): Promise<T> {
  const area = pending.get(at);
  if (area) {
    area.card = signal;
    // Updating the tags on the same card can restart its effect in the same commit.
    const close = () =>
      queueMicrotask(() => {
        if (area.card === signal) area.abort();
      });
    signal.addEventListener("abort", close);
    await area.answer;
    signal.removeEventListener("abort", close);
  }
  signal.throwIfAborted();
  const answer = await lookup(boxAround(at, radiusM), signal);
  signal.throwIfAborted();
  return answer;
}
