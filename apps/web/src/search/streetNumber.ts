import { normalize, type Place } from "./photon.ts";

/**
 * "Add street number" under a suggested street: the street with its town, and the cursor
 * where the number goes ("Hauptstraße |, 10827 Berlin"). The town keeps the search on this
 * street, not on the next town's of the same name. Undefined for anything but a street in a
 * known town, and once a number or its place follows the street's name in what is typed.
 */
export function withoutNumber(
  place: Place,
  typed: string,
): { text: string; caret: number } | undefined {
  const { city, postcode } = place.addr ?? {};
  if (place.kind !== "street" || !city) return undefined;
  const name = normalize(place.name);
  const query = normalize(typed.trimStart());
  // (four digits and more: a postcode)
  if (query.startsWith(name) && /^\s+(,|\d{1,3}(?!\d))/.test(query.slice(name.length)))
    return undefined;
  const start = `${place.name} `;
  return { text: `${start}, ${[postcode, city].filter(Boolean).join(" ")}`, caret: start.length };
}
