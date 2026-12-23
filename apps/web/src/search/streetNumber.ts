import { type Place, brandWords as wordsOf } from "./photon.ts";

/**
 * "Add street number" under a suggested street: the street with its town, and the cursor
 * where the number goes ("Hauptstraße |, 10827 Berlin"). The town keeps the search on this
 * street, not on the next town's of the same name. Undefined for anything but a street in a
 * known town, and once a number is typed or the cursor waits for one.
 */
export function withoutNumber(
  place: Place,
  typed: string,
): { text: string; caret: number } | undefined {
  const { city, postcode } = place.addr ?? {};
  if (place.kind !== "street" || !city) return undefined;
  const start = `${place.name} `;
  if (typed.startsWith(`${start},`)) return undefined;
  // "Hauptstr. 12a", "16 rue de la Loi"; not the 17 of "Straße des 17. Juni", nor a postcode
  const name = wordsOf(place.name);
  if (wordsOf(typed).some((w) => /^\d{1,3}[a-z]?$/.test(w) && !name.includes(w))) return undefined;
  return { text: `${start}, ${[postcode, city].filter(Boolean).join(" ")}`, caret: start.length };
}
