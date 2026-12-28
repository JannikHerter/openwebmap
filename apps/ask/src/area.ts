import type { AskCurrency } from "@openwebmap/shared/ask";
import { countryAt } from "@openwebmap/shared/countries";
import type { Holidays } from "./time.ts";

/** What differs from country to country: whose holidays count, and what money is paid with. Pure. */

/** Every country of the map (packages/shared/src/region.ts): one that is missing has no money we know. */
const PAID_IN: Partial<Record<AskCurrency, string>> = {
  EUR: "ad at be bg cy de ee es fi fr gr hr ie it lt lu lv mc me mt nl pt si sk sm va xk",
  CHF: "ch li",
  CZK: "cz",
  DKK: "dk fo",
  // (the pounds of Gibraltar and the islands are worth one)
  GBP: "gb gg gi im je",
  SEK: "se",
  NOK: "no",
  ISK: "is",
  PLN: "pl",
  HUF: "hu",
  RON: "ro",
  MDL: "md",
  RSD: "rs",
  MKD: "mk",
  ALL: "al",
  BAM: "ba",
  TRY: "tr",
  GEL: "ge",
  AMD: "am",
};
const CURRENCY = new Map(
  Object.entries(PAID_IN).flatMap(([currency, countries]) =>
    countries.split(" ").map((country) => [country, currency as AskCurrency] as const),
  ),
);
export const currencyIn = (country: string): AskCurrency | undefined => CURRENCY.get(country);
export const currencyAt = (lon: number, lat: number): AskCurrency | undefined =>
  currencyIn(countryAt([lon, lat]) ?? "");

/** How prices name their money on a page or in OSM. ("ALL" is a word, too.) */
const SIGNS: Array<[AskCurrency, RegExp]> = [
  ["EUR", /€|\beuros?\b/i],
  ["GBP", /£|\bGBP\b/],
  ["CZK", /\bCZK\b|\bKč/],
  ["PLN", /\bPLN\b|\bzł(?!\p{L})/u],
  ["CHF", /\bCHF\b/],
  ...(["DKK", "SEK", "NOK", "ISK", "HUF", "MDL", "RSD", "MKD"] as const).map(
    (code): [AskCurrency, RegExp] => [code, new RegExp(`\\b${code}\\b`)],
  ),
  // (a bar has "RON ZACAPA" and a "BAM BAM BURGER")
  ["RON", /\d\s?RON\b|^RON$/],
  ["BAM", /\d\s?BAM\b|^BAM$/],
  // (and "TRY our pizza", "GEL nails")
  ["TRY", /₺|\d\s?(?:TRY|TL)\b|^TRY$/],
  ["GEL", /₾|\d\s?GEL\b|^GEL$/],
  ["AMD", /֏|\bAMD\b/],
];
/** The moneys a text names by sign or code. */
export const moneysOn = (text: string): AskCurrency[] =>
  SIGNS.flatMap(([currency, sign]) => (sign.test(text) ? [currency] : []));

/** `config`: "de" or "de/DE-BW" (src/config.ts). */
export function holidaysAt(config: string): (lon: number, lat: number) => Holidays {
  const [fallback = "de", state] = config.split("/");
  return (lon, lat) => {
    const country = countryAt([lon, lat]) ?? fallback;
    return { country, ...(state && country === fallback ? { state } : {}) };
  };
}
