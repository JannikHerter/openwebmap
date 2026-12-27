import type { FuelKind, FuelResponse, FuelStation } from "@openwebmap/shared";
import type { LngLat } from "../lib/geo.ts";
import { locale } from "../lib/i18n.ts";
import type { Span } from "./evUse.ts";
import type { CarFuel } from "./fuel.ts";

/*
 * What a trip's fuel or electricity costs: the energy estimate times one price per litre or kWh,
 * the user's own or a published one near the start (docs/data-sources/fuel.md#trip-cost). Match
 * Android's TripCost.kt.
 */

/** What is paid for: a petrol hybrid fills up with petrol. */
export type Energy = "petrol" | "diesel" | "electric";
export const energyOf = (fuel: CarFuel): Energy => (fuel === "hybrid" ? "petrol" : fuel);

export interface OwnPrice {
  /** Per litre or kWh, in `currency` (ISO 4217). */
  price: number;
  currency: string;
  /** When the user entered it (ms). */
  at: number;
}

/** On this device only (`owm:trip-prices`), never part of a link. */
export type TripPrices = Partial<Record<Energy, OwnPrice>> & { people?: number };

export const MAX_PEOPLE = 9;
/** Any currency's litre: 600 forints. */
export const MAX_PRICE = 10_000;
/** Prices move: an own one from longer ago shows its month next to the cost. */
const OLD_MS = 180 * 86_400_000;

/** The user's price, unless what is stored can't be one. */
export function ownPrice(prices: TripPrices, energy: Energy): OwnPrice | undefined {
  const own = prices[energy];
  return own &&
    own.price > 0 &&
    own.price <= MAX_PRICE &&
    /^[A-Z]{3}$/.test(own.currency) &&
    // (a time that a date can have)
    typeof own.at === "number" &&
    Math.abs(own.at) <= 8.64e15
    ? own
    : undefined;
}

export const isOld = (own: OwnPrice, now = Date.now()) => now - own.at > OLD_MS;

export function peopleOf({ people = 1 }: TripPrices): number {
  return Number.isInteger(people) && people >= 1 && people <= MAX_PEOPLE ? people : 1;
}

/** Where people don't pay in euros. */
const OTHER_CURRENCIES: Record<string, string> = {
  al: "ALL",
  am: "AMD",
  ba: "BAM",
  ch: "CHF",
  cz: "CZK",
  dk: "DKK",
  fo: "DKK",
  gb: "GBP",
  ge: "GEL",
  gg: "GBP",
  gi: "GIP",
  hu: "HUF",
  im: "GBP",
  is: "ISK",
  je: "GBP",
  li: "CHF",
  md: "MDL",
  mk: "MKD",
  no: "NOK",
  pl: "PLN",
  ro: "RON",
  rs: "RSD",
  se: "SEK",
  tr: "TRY",
};
export const CURRENCIES = ["EUR", ...new Set(Object.values(OTHER_CURRENCIES))].sort();

/** The currency to offer first: the one used before, else that of the country of the start. */
export function currencyFor(prices: TripPrices, energy: Energy, country?: string): string {
  const used = [energy, "petrol", "diesel", "electric"].map((e) => ownPrice(prices, e as Energy));
  return used.find((own) => own)?.currency ?? OTHER_CURRENCIES[country ?? ""] ?? "EUR";
}

/** A published price near the start, per litre in the local currency. */
export interface OpenPrice {
  price: number;
  currency: string;
  kind: FuelKind;
  /** The station whose price it is, or … */
  station?: FuelStation;
  /** … the country's official maximum price. */
  max?: FuelResponse["max"][number];
}

/** The box to ask for prices in, about 30 km wide. Rounded, so that it doesn't tell the start. */
export function boxAtStart([lon, lat]: LngLat): [number, number, number, number] {
  const [x, y] = [Math.round(lon * 10) / 10, Math.round(lat * 10) / 10];
  return [x - 0.15, y - 0.15, x + 0.15, y + 0.15];
}

/**
 * The middle one of the stations' own prices there, else the official maximum price. A price that
 * a station really has, not an average. Only stations of the start's country, whose publisher the
 * answer names: MTS-K's prices may only be shown with their station. Compare prices only in
 * the start country's currency. Only older euro feeds may omit the currency.
 */
export function openPrice(
  { stations, sources, max }: FuelResponse,
  energy: Energy,
  country: string | undefined,
): OpenPrice | undefined {
  if (energy === "electric" || !country) return undefined;
  const currency = OTHER_CURRENCIES[country] ?? "EUR";
  const kinds: FuelKind[] = energy === "diesel" ? ["diesel"] : ["e10", "e5", "petrol"];
  const near = stations.filter(
    (s) => s.country === country && (s.currency ?? "EUR") === currency && sources?.[s.source],
  );
  for (const kind of kinds) {
    const sold = near
      // (a price with service is dearer)
      .filter((s) => s.prices[kind] && !s.served?.includes(kind))
      .sort((a, b) => (a.prices[kind] as number) - (b.prices[kind] as number));
    const station = sold[(sold.length - 1) >> 1];
    if (station) return { price: station.prices[kind] as number, currency, kind, station };
  }
  const cap = max.find((m) => m.country === country);
  const kind = kinds.find((k) => cap?.prices[k]);
  return cap && kind
    ? { price: cap.prices[kind] as number, currency: "EUR", kind, max: cap }
    : undefined;
}

/** Two digits that count, of the most it can cost: the estimate is no better than that. */
export function costOf([low, high]: Span, price: number, people = 1): Span {
  const [least, most] = [(low * price) / people, (high * price) / people];
  const step = Math.max(0.01, 10 ** (Math.floor(Math.log10(most)) - 1));
  const round = (v: number) => Math.round(Math.round(v / step) * step * 100) / 100;
  return [round(least), round(most)];
}

/** "€11", "€7.00–9.20", "11 €", "HUF 4,500" */
export function formatCost([low, high]: Span, currency: string, lang = locale): string {
  const digits = high < 10 ? 2 : 0;
  const options = { minimumFractionDigits: digits, maximumFractionDigits: digits };
  const plain = new Intl.NumberFormat(lang, options);
  const text = new Intl.NumberFormat(lang, { ...options, style: "currency", currency }).format(
    high,
  );
  const [a, b] = [plain.format(low), plain.format(high)];
  return a === b ? text : text.replace(b, `${a}–${b}`);
}

/** "€1.789", "0,35 €": a price per litre or kWh. */
export function formatUnitPrice(price: number, currency: string, lang = locale): string {
  return new Intl.NumberFormat(lang, {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  }).format(price);
}
