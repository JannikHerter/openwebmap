import type { Credit } from "@openwebmap/shared/transit-attribution";

/**
 * What other websites may ask us for. Each offer has a switch that is off until the operator turns
 * it on (OWM_PLATFORM_OFFERS), because our right to *show* data in our own apps doesn't always
 * include handing it to others (docs/research/2026-12-open-platform-law.md, section 4).
 *
 * Not offered at all, for that reason: Swiss charging stations, MeteoAlarm's warnings, closures
 * of the Autobahn GmbH, aerial images. And public transport: a plan makes up to six searches of its
 * own at the router, and hundreds of publishers would have to be credited.
 */
export const OFFERS = ["search", "route"] as const;
export type Offer = (typeof OFFERS)[number];

const OSM: Credit = {
  name: "© OpenStreetMap contributors",
  licence: "ODbL",
  url: "https://www.openstreetmap.org/copyright",
};

/**
 * Who has to be named next to an answer. A site that shows the answer has to show these.
 * `site`: this server's address, which has the page with all address registers and place sources: too
 * many to name in each answer.
 */
export const credits = (site: string): Record<Offer, Credit[]> => ({
  search: [
    OSM,
    {
      name: "Overture Maps Foundation",
      licence: "CDLA-Permissive-2.0",
      url: "https://overturemaps.org",
    },
    {
      name: "Foursquare",
      licence: "Apache-2.0",
      url: `${site}/foursquare-places-notice.txt`,
    },
    {
      name: "Address registers and other sources",
      licence: "CC BY 4.0 and others",
      url: `${site}/legal-notice.html`,
    },
  ],
  route: [OSM],
});

export function parseOffers(text: string | undefined): Set<Offer> {
  const asked = (text ?? "").split(/[,\s]+/).filter(Boolean);
  const unknown = asked.filter((o) => !(OFFERS as readonly string[]).includes(o));
  if (unknown.length) throw new Error(`OWM_PLATFORM_OFFERS: unknown ${unknown.join(", ")}`);
  return new Set(asked as Offer[]);
}
