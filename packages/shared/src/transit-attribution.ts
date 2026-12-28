import { REALTIME_PUBLISHERS, TIMETABLE_PUBLISHERS } from "./transit-credits.ts";

export interface Credit {
  name: string;
  /** Empty when it isn't known. */
  licence: string;
  url?: string;
}

/**
 * Whose data public transport answers are made of. The transit service sends it with every plan
 * and departure board, so an installed app names the publishers of countries added after it was
 * built. The apps' own list is only for a server that doesn't send one yet.
 */
export interface TransitCredits {
  timetables: Credit[];
  /** Their delays and alerts (GTFS-RT), whose licence can be another one (DELFI's alerts: CC BY-SA). */
  realtime: Credit[];
  /** Shared bikes and scooters (GBFS), named when a connection uses one. */
  sharing: Credit[];
  /** The server's page that names all publishers (apps/transit/src/credits.ts). */
  page?: string;
}

export const TRANSIT_CREDITS: TransitCredits = {
  timetables: TIMETABLE_PUBLISHERS,
  realtime: REALTIME_PUBLISHERS,
  sharing: [
    { name: "MobiData BW", licence: "DL-DE-BY-2.0", url: "https://mobidata-bw.de" },
    { name: "nextbike", licence: "CC0", url: "https://www.nextbike.de" },
    { name: "JCDecaux", licence: "Licence Ouverte", url: "https://developer.jcdecaux.com" },
    { name: "Donkey Republic", licence: "CC0", url: "https://www.donkey.bike" },
    { name: "esel.ac", licence: "CC BY 4.0", url: "https://esel.ac" },
  ],
  page: "/api/transit/v1/credits",
};

/** The named publishers of a list; one without a usable address stays, unlinked. */
export function namedCredits(list: unknown): Credit[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((c: Partial<Record<keyof Credit, unknown>> | null) => {
    if (typeof c?.name !== "string" || !c.name.trim()) return [];
    const credit: Credit = {
      name: c.name,
      licence: typeof c.licence === "string" ? c.licence : "",
    };
    if (typeof c.url === "string" && /^https?:\/\//.test(c.url)) credit.url = c.url;
    return [credit];
  });
}

/** The credits of an answer; undefined when it names no timetable's publisher. */
export function parseTransitCredits(value: unknown): TransitCredits | undefined {
  const sent = (value ?? {}) as Partial<Record<keyof TransitCredits, unknown>>;
  const sharing = namedCredits(sent.sharing);
  const credits: TransitCredits = {
    timetables: namedCredits(sent.timetables),
    // (a server from before this list relays the same feeds)
    realtime: sent.realtime === undefined ? TRANSIT_CREDITS.realtime : namedCredits(sent.realtime),
    sharing: sharing.length ? sharing : TRANSIT_CREDITS.sharing,
  };
  // a path on the server, not an address elsewhere
  if (typeof sent.page === "string" && /^\/[\w.-][\w/.-]*$/.test(sent.page))
    credits.page = sent.page;
  return credits.timetables.length || credits.page ? credits : undefined;
}
