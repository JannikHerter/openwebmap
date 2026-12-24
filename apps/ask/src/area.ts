import type { AskCurrency } from "@openwebmap/shared/ask";
import { countryAt } from "@openwebmap/shared/countries";
import type { Holidays } from "./time.ts";

/** What differs from country to country: whose holidays count, and what money is paid with. Pure. */

const CURRENCIES: Record<string, AskCurrency> = { ch: "CHF", li: "CHF", cz: "CZK", dk: "DKK" };

export const currencyAt = (lon: number, lat: number): AskCurrency =>
  CURRENCIES[countryAt([lon, lat]) ?? ""] ?? "EUR";

/** `config`: "de" or "de/DE-BW" (src/config.ts). */
export function holidaysAt(config: string): (lon: number, lat: number) => Holidays {
  const [fallback = "de", state] = config.split("/");
  return (lon, lat) => {
    const country = countryAt([lon, lat]) ?? fallback;
    return { country, ...(state && country === fallback ? { state } : {}) };
  };
}
