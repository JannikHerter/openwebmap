/**
 * The order an address is written in, by country: "12 rue de la Paix, 75002 Paris", "Calle Mayor
 * 1, 28013 Madrid", "10 Downing Street, London SW1A 2AA". n is the house number, s the street,
 * z the postcode, c the city. Only the countries that differ from `USUAL`; the geocoder's
 * engine/crates/owm-search/src/countries.json has all of them, and addresses.test.ts compares the two.
 * The Android app has a port (core/text/AddressOrder.kt).
 */
const USUAL = "s n, z c";
const ORDERS: Record<string, string> = {
  "n s, z c": "ad fr lu mc",
  "n s, c z": "gb gg gi im je mt",
  "n s, c, z": "ie",
  "s n, c, z": "lv ru ua",
};

const byCountry = new Map(
  Object.entries(ORDERS).flatMap(([order, codes]) => codes.split(" ").map((c) => [c, order])),
);

/** The country's order ("de" → "s n, z c"), by ISO code in either case. */
export const addressOrder = (country: string | undefined): string =>
  byCountry.get(country?.toLowerCase() ?? "") ?? USUAL;

/** "Calle Mayor 1", "10 Downing Street"; either part alone as it is. */
export function streetLine(country?: string, street?: string, housenumber?: string): string {
  const parts = [street, housenumber];
  if (addressOrder(country).startsWith("n")) parts.reverse();
  return parts.filter(Boolean).join(" ");
}

/** "75002 Paris", "London SW1A 2AA", "Dublin, D02 X285"; either part alone as it is. */
export function townLine(country?: string, postcode?: string, city?: string): string {
  const order = addressOrder(country);
  if (order.endsWith("z c")) return [postcode, city].filter(Boolean).join(" ");
  return [city, postcode].filter(Boolean).join(order.endsWith("c, z") ? ", " : " ");
}
