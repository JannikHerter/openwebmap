import type { PlaceContact } from "@openwebmap/shared";
import { streetLine, townLine } from "@openwebmap/shared/addresses";
import { countryName, type Place } from "../search/photon.ts";

// Older saves and shared lists put the warning in the address, in the sender's language.
const roughLabels = new Set([
  "Approximate position",
  "Ungefähre Position",
  "Positie bij benadering",
  "Position approximative",
  "Yaklaşık konum",
  "موقع تقريبي",
]);
const hasRoughLabel = (place: Place) =>
  place.id.startsWith("pin:") && !!place.address && roughLabels.has(place.address);

export const isApproximate = (place: Place) => !!place.approximate || hasRoughLabel(place);

/** What the card shows as the place's address, and where it comes from. */
export interface CardAddress {
  text: string;
  /** Set when the text is Wikidata's, not OSM's: the card names and links the source. */
  source?: { name: "Wikidata"; url: string };
}

// at the start of a part: "…, 1071 XX Amsterdam", "…, L-1724 Luxembourg", not a house number
// ("Chaussée de Waterloo 1151")
const POSTCODE = /(^|,\s*)([A-Z]{1,2}-)?\d{4,5}(\s?[A-Z]{2})?(?=[\s,]|$)/;

/**
 * A place (a museum, a station; not a town, whose item can carry its town hall's address and
 * phone) that the geocoder gave an address without a house number. A place saved before the
 * card kept the address's parts has none: its stored address stands.
 */
const addressIsGuess = (place: Place) =>
  place.kind === "house" && place.addr !== undefined && !place.addr.housenumber;

// As on Android, country alone is ambiguous in BE, CH and LU.
const speechLocales = new Map([
  ["nl", "nl-NL"],
  ["de", "de-DE"],
  ["at", "de-AT"],
  ["li", "de-LI"],
]);

/** Don't speak a guessed street or append a town in the UI language ("Cologne" for Köln). */
export function pronunciation(place: Place, contact?: PlaceContact) {
  if (place.isPin || place.isMyLocation) return;
  const locale = speechLocales.get(place.country ?? "");
  const name = place.localName || place.tags?.name || place.name;
  if (!locale || !name.trim() || name === "?") return;
  const { street, housenumber } = place.addr ?? {};
  const address =
    street && housenumber
      ? streetLine(place.country, street, housenumber)
      : addressIsGuess(place)
        ? contact?.address?.trim()
        : undefined;
  return { locale, name, address: address === name ? undefined : address };
}

/**
 * The address the place card shows. In this order:
 * 1. the geocoder's address with a house number: the object's own `addr:*` (OSM);
 * 2. the address of the place's Wikidata item (P6375): for a museum or station mapped without
 *    `addr:*` the geocoder only knows the nearest named way, which is often the wrong street
 *    (21 of 32 checked well-known places, docs/data-sources/places.md);
 * 3. the geocoder's address as it is ("near Paulus Potterstraat, 1071 CZ Amsterdam").
 * Pure, unit-tested; mirrored by the Android app (core/place/CardAddress.kt).
 */
export function cardAddress(place: Place, contact?: PlaceContact): CardAddress | undefined {
  const wikidata = addressIsGuess(place) ? contact?.address : undefined;
  if (contact && wikidata) {
    const parts = [wikidata];
    const city = place.addr?.city;
    // the city or country after the street, not in it ("Bahnhofstraße 1" in Hof)
    const rest = wikidata.split(",").slice(1).join(",").toLocaleLowerCase();
    const has = (s: string) => rest.includes(s.toLocaleLowerCase());
    // "Museumstraat 1" + "1071XX Amsterdam"; "Hachmannplatz 16, 20099 Hamburg" as it is. Not
    // the geocoder's postcode: it is the nearest street's (1071 CZ for the Rijksmuseum)
    const postcode = contact.postcode;
    if (!POSTCODE.test(wikidata) && !(postcode && has(postcode)) && !(city && has(city)))
      parts.push(townLine(place.country, postcode, city));
    const country = countryName(place.country);
    if (country && !has(country)) parts.push(country);
    return {
      text: parts.filter(Boolean).join(", "),
      source: { name: "Wikidata", url: contact.url },
    };
  }
  return place.address && !hasRoughLabel(place) ? { text: place.address } : undefined;
}

/**
 * The phone numbers of the place: OSM's (`phone`, `contact:phone`, `contact:mobile`; a tag can
 * hold several, "+49 30 1234; +49 30 5678"), else its Wikidata item's, for the same places as
 * its address: not a town's (its town hall's), not a place OSM gave an address of its own (a
 * shop whose wikidata tag names its brand would get the head office's number).
 */
export function cardPhones(
  place: Place,
  contact?: PlaceContact,
): { numbers: string[]; source?: CardAddress["source"] } {
  const tags = place.tags ?? {};
  const osm = [tags.phone, tags["contact:phone"], tags["contact:mobile"], tags.mobile]
    .flatMap((v) => (v ?? "").split(";"))
    .map((v) => v.trim())
    .filter(Boolean);
  if (osm.length) return { numbers: [...new Set(osm)].slice(0, 3) };
  if (contact?.phone && addressIsGuess(place))
    return { numbers: [contact.phone], source: { name: "Wikidata", url: contact.url } };
  return { numbers: [] };
}

/** "tel:" link of a number as people write it: "+31-20-674 7352" → "tel:+31206747352", "+49 (0)30 …" without the (0). */
export const telUrl = (phone: string) =>
  `tel:${phone.replace(/\(0\)/g, "").replace(/[^\d+]/g, "")}`;
