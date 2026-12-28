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
 * Whether the app names the publisher of each rental leg (`rental.credit`), whoever that is. Such an
 * app asks for its plans with `credits=1`.
 */
export const namesPublishers = (query: URLSearchParams): boolean => query.get("credits") === "1";

/**
 * The publishers that every older app and web page names under a trip with a shared vehicle. Android
 * has had this list from 0.1 to 0.9 and the web app from its first day; up to 0.8 it is all they
 * can name, and their requests are all alike. Don't add to it: those apps don't change any more.
 */
const OLD_APPS_NAME = new Set([
  "MobiData BW",
  "nextbike",
  "JCDecaux",
  "Donkey Republic",
  "esel.ac",
]);

/** The feeds whose vehicles an older app may show: it names the publisher, or CC0 asks for no name. */
export const forOldApps =
  (credits: SharingCredits) =>
  (feedId: string): boolean => {
    // (a feed list from before the credits has only the systems of these publishers)
    if (!credits.size) return true;
    const credit = credits.get(feedId);
    return !!credit && (credit.licence === "CC0" || OLD_APPS_NAME.has(credit.name));
  };

/**
 * Every rental leg gets its publisher as `rental.credit`: the apps mix the connections of several
 * answers. Returns the publishers of the vehicles in the itineraries, each once. When there are none, or
 * one isn't known (a feed list from before the credits), also those all apps name.
 */
export function creditVehicles(itineraries: MotisItinerary[], credits: SharingCredits): Credit[] {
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
  if (used.size && !unknown) return [...used.values()];
  return [
    ...new Map([...TRANSIT_CREDITS.sharing, ...used.values()].map((c) => [same(c), c])).values(),
  ];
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
  if (feeds.some((f) => f.bikes?.dublinRacks)) {
    const stands = {
      name: "Dublin City Council / Dublin Public Cycle Parking Facilities",
      licence: "CC BY 4.0",
      url: "https://data.gov.ie/en_GB/dataset/dublin-public-cycle-parking-facilities",
    };
    all.set(same(stands), stands);
  }
  return [...all.values()];
}
