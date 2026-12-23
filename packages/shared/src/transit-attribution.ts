import { TIMETABLE_PUBLISHERS } from "./transit-credits.ts";

export interface Credit {
  name: string;
  licence: string;
  url: string;
}

/**
 * Whose data public transport answers are made of. The transit service sends it with every plan
 * and departure board, so an installed app names the publishers of countries added after it was
 * built. The apps' own list is only for a server that doesn't send one yet.
 */
export interface TransitCredits {
  timetables: Credit[];
  /** Shared bikes and scooters (GBFS), named when a connection uses one. */
  sharing: Credit[];
  /** A page of the server that names all publishers, when they are too many for a line. */
  page?: string;
}

export const TRANSIT_CREDITS: TransitCredits = {
  timetables: TIMETABLE_PUBLISHERS,
  sharing: [
    { name: "MobiData BW", licence: "DL-DE-BY-2.0", url: "https://mobidata-bw.de" },
    { name: "nextbike", licence: "CC0", url: "https://www.nextbike.de" },
    { name: "JCDecaux", licence: "Licence Ouverte", url: "https://developer.jcdecaux.com" },
    { name: "Donkey Republic", licence: "CC0", url: "https://www.donkey.bike" },
    { name: "esel.ac", licence: "CC BY 4.0", url: "https://esel.ac" },
  ],
};

const isCredit = (c: Partial<Credit> | null): c is Credit =>
  !!c?.name && typeof c.licence === "string" && /^https?:\/\//.test(c.url ?? "");

/** The credits of an answer; undefined when it has none that name anybody. */
export function parseTransitCredits(value: unknown): TransitCredits | undefined {
  const { timetables, sharing, page } = (value ?? {}) as Partial<TransitCredits>;
  if (!Array.isArray(timetables) || !Array.isArray(sharing)) return undefined;
  const credits: TransitCredits = {
    timetables: timetables.filter(isCredit),
    sharing: sharing.filter(isCredit),
  };
  if (typeof page === "string" && /^\/[\w/.-]+$/.test(page) && !page.startsWith("//"))
    credits.page = page;
  return credits.timetables.length || credits.page ? credits : undefined;
}
