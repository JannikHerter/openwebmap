import type { PlaceContact } from "@openwebmap/shared";
import { countryName, type Place } from "../search/photon.ts";

/** What the card shows as the place's address, and where it comes from. */
export interface CardAddress {
  text: string;
  /** Set when the text is Wikidata's, not OSM's: the card names and links the source. */
  source?: { name: "Wikidata"; url: string };
}

const POSTCODE = /\b(\d{4}\s?[A-Z]{2}|[A-Z]?-?\d{4,5})\b/;

/**
 * The address the place card shows. In this order:
 * 1. the geocoder's address with a house number: the object's own `addr:*` (OSM);
 * 2. the address of the place's Wikidata item (P6375): for a museum or station mapped without
 *    `addr:*` the geocoder only knows the nearest named way, which is often the wrong street
 *    (21 of 32 checked well-known places, data/address-phone in the research notes);
 * 3. the geocoder's address as it is ("near Paulus Potterstraat, 1071 CZ Amsterdam").
 * Pure, unit-tested; mirrored by the Android app (core/place/CardAddress.kt).
 */
export function cardAddress(place: Place, contact?: PlaceContact): CardAddress | undefined {
  const own = place.addr?.housenumber ? place.address : undefined;
  if (own) return { text: own };
  const wikidata = contact?.address;
  if (wikidata) {
    const parts = [wikidata];
    const city = place.addr?.city;
    const has = (s: string) => wikidata.toLocaleLowerCase().includes(s.toLocaleLowerCase());
    // "Museumstraat 1" + "1071XX Amsterdam"; "Hachmannplatz 16, 20099 Hamburg" as it is. Not
    // the geocoder's postcode: it is the nearest street's (1071 CZ for the Rijksmuseum)
    if (!POSTCODE.test(wikidata) && !(city && has(city)))
      parts.push([contact.postcode, city].filter(Boolean).join(" "));
    else if (!POSTCODE.test(wikidata) && contact.postcode) parts.push(contact.postcode);
    const country = countryName(place.country);
    if (country && !has(country)) parts.push(country);
    return {
      text: parts.filter(Boolean).join(", "),
      source: { name: "Wikidata", url: contact.url },
    };
  }
  return place.address ? { text: place.address } : undefined;
}

/**
 * The phone numbers of the place: OSM's (`phone`, `contact:phone`, `contact:mobile`; a tag can
 * hold several, "+49 30 1234; +49 30 5678"), else its Wikidata item's.
 */
export function cardPhones(
  tags: Record<string, string>,
  contact?: PlaceContact,
): { numbers: string[]; source?: CardAddress["source"] } {
  const osm = [tags.phone, tags["contact:phone"], tags["contact:mobile"], tags.mobile]
    .flatMap((v) => (v ?? "").split(";"))
    .map((v) => v.trim())
    .filter(Boolean);
  if (osm.length) return { numbers: [...new Set(osm)].slice(0, 3) };
  if (contact?.phone)
    return { numbers: [contact.phone], source: { name: "Wikidata", url: contact.url } };
  return { numbers: [] };
}

/** "tel:" link of a number as people write it: "+31-20-674 7352" → "tel:+31206747352", "+49 (0)30 …" without the (0). */
export const telUrl = (phone: string) =>
  `tel:${phone.replace(/\(0\)/g, "").replace(/[^\d+]/g, "")}`;
