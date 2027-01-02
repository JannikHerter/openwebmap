import type { FuelKind, FuelMaxPrices, FuelPrices } from "@openwebmap/shared";

/**
 * Official maximum pump prices. Belgium and Luxembourg cap what a litre may cost; most
 * stations on Luxembourg's roads charge the cap, Belgian ones often a few cents less
 * (docs/data-sources/fuel.md).
 */

/**
 * Belgium: FPS Economy sets the caps every working day (programme contract); Statbel
 * publishes its daily rates as a be.STAT view (CC BY 4.0), "Day" being the day a rate
 * applies from (the FPS PDF "valable à partir du 05/12/2026" ↔ Day "05DEC26").
 */
export const STATBEL_DAILY =
  "https://bestat.statbel.fgov.be/bestat/api/views/772cef7e-f9c5-4f88-b7bd-6b514bed4800/result/JSON";

/** Statbel's product names → our fuel kinds (the pump grades; heating oil etc. left out). */
const STATBEL_PRODUCTS: Record<string, FuelKind> = {
  "Euro Super 95 E10 (€/L)": "e10",
  "Euro Super 95 E5 (€/L)": "e5",
  "Super Plus 98 E5 (€/L)": "super98",
  "Road Diesel B7 (€/L)": "diesel",
  "Autogas LPG (at the pump) (€/L)": "lpg",
};

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "05DEC26" → "2026-12-05". */
export function statbelDay(day: string): string | undefined {
  const m = /^(\d{2})([A-Z]{3})(\d{2})$/.exec(day.trim());
  const month = m ? MONTHS.indexOf(m[2] ?? "") : -1;
  if (!m || month < 0) return undefined;
  return `20${m[3]}-${String(month + 1).padStart(2, "0")}-${m[1]}`;
}

/** 1.8250000000000064 → 1.825 */
const price = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0.2 && v < 5
    ? Math.round(v * 1000) / 1000
    : undefined;

/**
 * The newest day's caps. Days the FPS publishes ahead (a Saturday's rate on Friday) are in
 * the view already: `today` picks the one that applies now, not tomorrow's.
 */
export function parseStatbel(
  json: { facts?: Array<Record<string, unknown>> },
  today: string,
): FuelMaxPrices | undefined {
  const byDay = new Map<string, FuelPrices>();
  for (const row of json.facts ?? []) {
    const kind = STATBEL_PRODUCTS[String(row.Product ?? "")];
    const day = statbelDay(String(row.Day ?? ""));
    const value = price(row["Price incl. VAT"]);
    if (!kind || !day || value === undefined) continue;
    const prices = byDay.get(day) ?? {};
    prices[kind] = value;
    byDay.set(day, prices);
  }
  const day = [...byDay.keys()]
    .filter((d) => d <= today)
    .sort()
    .at(-1);
  const prices = day ? byDay.get(day) : undefined;
  if (!day || !prices) return undefined;
  return { country: "be", prices, validFrom: day, source: "statbel" };
}

/**
 * Luxembourg: the Ministry of the Economy sets the caps; STATEC publishes each change in its
 * LUSTAT tables "Prix maxima de l'essence" (SDMX, CC0 via data.public.lu). Guichet.lu shows
 * the same table, but its terms forbid reuse and scripts.
 */
export const STATEC_FLOWS = ["DF_E5301", "DF_E5302", "DF_E5305"].map(
  (flow) =>
    `https://lustat.statec.lu/rest/data/LU1,DSD_PRIX_ESSENCE@${flow},/all?lastNObservations=2`,
);
export const STATEC_HEADERS = {
  accept: "application/vnd.sdmx.data+csv;version=2.0.0",
  // (without one Node sends "*", and LUSTAT answers that with HTTP 500 "languageTag1")
  "accept-language": "en",
};

/** STATEC's codes → our fuel kinds. Luxembourg's "95" is E10 (MECO's own "Essence_E10"). */
const STATEC_CODES: Record<string, FuelKind> = {
  SP95: "e10",
  SP98: "super98",
  DIE: "diesel",
  LPG: "lpg",
};

/**
 * Rows of LUSTAT SDMX-CSV answers (one per flow): each fuel's newest cap that applies by
 * `today`. `validFrom` is the newest change among them.
 */
export function parseStatec(csvs: string[], today: string): FuelMaxPrices | undefined {
  const newest = new Map<FuelKind, { day: string; value: number }>();
  for (const csv of csvs) {
    const [header, ...rows] = csv.trim().split(/\r?\n/);
    const cols = (header ?? "").split(",");
    const at = (name: string) => cols.indexOf(name);
    const [code, period, value, unit] = [
      at("MOTOR_ENERGY"),
      at("TIME_PERIOD"),
      at("OBS_VALUE"),
      at("UNIT_MEASURE"),
    ];
    if (code < 0 || period < 0 || value < 0) continue;
    for (const line of rows) {
      const cells = line.split(",");
      const kind = STATEC_CODES[cells[code] ?? ""];
      const day = cells[period] ?? "";
      const v = price(Number(cells[value]));
      if (!kind || v === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today) continue;
      if (unit >= 0 && cells[unit] !== "EUR_LI") continue;
      const seen = newest.get(kind);
      if (!seen || day > seen.day) newest.set(kind, { day, value: v });
    }
  }
  if (!newest.size) return undefined;
  const prices: FuelPrices = {};
  for (const [kind, { value }] of newest) prices[kind] = value;
  const validFrom = [...newest.values()]
    .map((n) => n.day)
    .sort()
    .at(-1) as string;
  return { country: "lu", prices, validFrom, source: "statec" };
}

/** Today in Brussels/Luxembourg (both CET): the caps change at midnight local time. */
export function localDay(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels" }).format(now);
}
