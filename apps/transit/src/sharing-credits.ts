// Whom to name for the shared bikes, scooters and cars. The systems come from dozens of publishers
// (scripts/data/sharing-feeds.jsonl), so an answer names only those whose vehicles are in it, and
// the page of all publishers (credits.ts) the rest.
import { type Credit, TRANSIT_CREDITS } from "@openwebmap/shared/transit-attribution";
import type { FeedConfig, FeedStatus } from "./gbfs/types.ts";
import type { MotisItinerary } from "./motis.ts";

export type SharingCredits = ReadonlyMap<string, Credit>;

/** Feed id → whom to name. */
export const sharingCredits = (feeds: FeedConfig[]): SharingCredits =>
  new Map(feeds.flatMap((f) => (f.credit ? [[f.id, f.credit] as const] : [])));

const same = (c: Credit) => `${c.name}\u0000${c.licence}`;

/**
 * The publishers of the vehicles in the itineraries, each once. Every rental leg gets its own as
 * `rental.credit` too: the apps mix the connections of several answers. Undefined when one isn't
 * known (a feed list from before the credits): the caller then names all it knows.
 */
export function creditVehicles(
  itineraries: MotisItinerary[],
  credits: SharingCredits,
): Credit[] | undefined {
  const used = new Map<string, Credit>();
  let unknown = false;
  for (const leg of itineraries.flatMap((it) => it.legs)) {
    if (!leg.rental) continue;
    const credit = credits.get(String(leg.rental.providerId));
    if (credit) {
      leg.rental = { ...leg.rental, credit };
      used.set(same(credit), credit);
    } else unknown = true;
  }
  return unknown || !used.size ? undefined : [...used.values()];
}

/**
 * Whom an answer without shared vehicles names. An app released before the credits were on each leg
 * (Android 0.9) puts the last answer's publishers under any trip on the screen, one from before
 * included. So also those whose licence, the ODbL, asks for the name wherever the data is shown.
 */
export function creditsWithoutVehicles(credits: SharingCredits): Credit[] {
  const odbl = new Map<string, Credit>();
  for (const c of credits.values()) if (c.licence.startsWith("ODbL")) odbl.set(same(c), c);
  return [...TRANSIT_CREDITS.sharing, ...odbl.values()];
}

export interface SharingPublisher extends Credit {
  /** ISO time of its newest data. */
  updated?: string;
}

/** All publishers once, with the time of their newest data (the Licence Ouverte asks for it). */
export function sharingPublishers(feeds: FeedConfig[], status: FeedStatus[]): SharingPublisher[] {
  const at = new Map(status.map((s) => [s.feedId, s.lastUpdate]));
  const all = new Map<string, SharingPublisher>();
  for (const f of feeds) {
    if (!f.credit) continue;
    const p = all.get(same(f.credit)) ?? { ...f.credit };
    const updated = at.get(f.id);
    if (updated && (!p.updated || updated > p.updated)) p.updated = updated;
    all.set(same(f.credit), p);
  }
  return [...all.values()];
}
