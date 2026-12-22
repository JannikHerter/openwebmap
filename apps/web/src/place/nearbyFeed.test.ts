import { expect, it, vi } from "vitest";
import type { Place } from "../search/photon.ts";
import { cardFeed, keepFeedForCard, listFeed, nearbyBox } from "./nearbyFeed.ts";

it("hands only the selected feed to the card and cancels it when the card closes", async () => {
  const place: Place = { id: "N1", name: "Garage", lngLat: [4.9, 52.37] };
  const box = nearbyBox(place.lngLat, 1);
  const list = new AbortController();
  const pending = vi.fn(
    (_box: typeof box, signal: AbortSignal) =>
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  const parking = listFeed([place], pending, box, list.signal);
  const fuel = listFeed([], pending, box, list.signal);
  keepFeedForCard(place);
  list.abort();
  await fuel;
  expect(pending.mock.calls[0]?.[1].aborted).toBe(false);
  expect(pending.mock.calls[1]?.[1].aborted).toBe(true);

  const lookup = vi.fn(async () => "unused");
  const initial = new AbortController();
  const first = cardFeed(place.lngLat, lookup, 200, initial.signal);
  // The card restarts its effect when its tags arrive.
  initial.abort();
  const current = new AbortController();
  const next = cardFeed(place.lngLat, lookup, 200, current.signal);
  await Promise.resolve();
  expect(pending.mock.calls[0]?.[1].aborted).toBe(false);
  current.abort();
  await parking;
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  await expect(next).rejects.toMatchObject({ name: "AbortError" });
  expect(lookup).not.toHaveBeenCalled();
});
