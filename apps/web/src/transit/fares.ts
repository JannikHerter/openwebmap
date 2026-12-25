import { lineLength } from "../lib/geo.ts";
import type { CountryAt } from "../lib/region.ts";
import {
  type MotisMode,
  partsOf,
  type TransitItinerary,
  type TransitLeg,
  type TransitStop,
} from "./motis.ts";

/**
 * What a connection costs, as far as open data lets us say (docs/data-sources/transit.md,
 * "Fares"). None of the timetables (DELFI, OpenOV, ATP) has fare files, so this is worked out
 * from published rules, never a quote:
 * - Luxembourg: public transport is free in 2nd class (since 2020); cross-border trips aren't.
 * - Germany: local and regional transport is covered by the Deutschlandticket. Single fares
 *   of the transport associations aren't open data; for trips inside Berlin (and to Potsdam),
 *   Hamburg and Munich we know the ticket from the stops' district: its published price.
 * - Netherlands: an estimate of the full adult fare: NS' price table per fare unit for trains,
 *   base fare + a per-kilometre rate for buses, trams and metros (OV-chipkaart / OVpay).
 * Anything else (long-distance trains, ferries, trips across a border, shared bikes): nothing.
 * Kotlin port: core/api/TransitFares.kt.
 */
export type Fare =
  | { kind: "free" }
  | { kind: "deutschlandticket" }
  /** Euro cents, rounded to 10 cents. */
  | { kind: "estimate"; cents: number }
  /** A transport association's single ticket that covers the trip ("Berlin AB"), at its
   * published full fare; the Deutschlandticket covers it too. */
  | { kind: "single"; cents: number; ticket: string };

/** Lines the Deutschlandticket covers, by their class. Ferries, cable cars, on-demand buses and
 * "OTHER" are left out: whether it is valid on them differs from line to line. */
const DEUTSCHLANDTICKET_MODES: ReadonlySet<MotisMode> = new Set([
  "BUS",
  "TRAM",
  "SUBWAY",
  "METRO",
  "SUBURBAN",
  "REGIONAL_RAIL",
  "REGIONAL_FAST_RAIL",
]);

/** Long-distance trains, coaches and planes: their own fares everywhere. */
const LONG_DISTANCE_MODES: ReadonlySet<MotisMode> = new Set([
  "HIGHSPEED_RAIL",
  "LONG_DISTANCE",
  "NIGHT_RAIL",
  "COACH",
  "AIRPLANE",
]);

/**
 * The country a stop is in. DELFI's stop ids are IFOPT ids and start with the country
 * ("de:05315:11201", "pl:…"; MOTIS puts the feed's tag in front: "de_de:…"). ATP's ids start
 * with a country number: 0001, 0002 and 0009 Luxembourg, 0003 Belgium, 0004 France, 0005 Germany
 * (only Luxembourg's are of use: the Moselle villages are too close to the border). The Swiss
 * feed's stations abroad have UIC numbers: 80 Germany, 84 Netherlands, 88 Belgium, 82
 * Luxembourg ("ch_8014586" is Konstanz: MOTIS shows the Swiss copy of a German S-Bahn), its
 * German bus stops SLOIDs with the DiDok country 11 ("ch_ch:1:sloid:1100018", Schönau; a
 * platform also "…:1102158_gen:missingSLOID_pf:10", Überlingen). Otherwise where it stands
 * (`countryAt`, unknown until that is loaded), but a stop of another feed in Germany (Emmerich in
 * the Dutch one) is left unknown: the Deutschlandticket may not be valid on that line.
 * (OpenOV's station ids are IFOPT ids too: "nl_DE:S:…" is Aachen Hbf.)
 */
const UIC_COUNTRIES: Readonly<Record<string, string>> = { 80: "de", 84: "nl", 88: "be", 82: "lu" };

export function stopCountry(
  stop: Pick<TransitStop, "stopId" | "lngLat">,
  countryAt?: CountryAt,
): string | undefined {
  const id = stop.stopId ?? "";
  if (/^ch_(?:Parent)?ch:1:sloid:11\d{5}(?::|_|$)/.test(id)) return "de";
  const ifopt = /^[a-z0-9-]+_([a-z]{2}):/i.exec(id)?.[1]?.toLowerCase();
  if (ifopt)
    return ifopt === "de" || ifopt === "nl" || ifopt === "be" || ifopt === "lu" ? ifopt : undefined;
  const atp = /^lu_000(\d)/.exec(id)?.[1];
  if (atp) return atp === "1" || atp === "2" || atp === "9" ? "lu" : undefined;
  const uic = /^ch_(?:Parent)?(8\d)\d{5}(?:_|$)/.exec(id)?.[1];
  if (uic) return UIC_COUNTRIES[uic];
  const country = countryAt?.(stop.lngLat);
  return country === "de" && stop.stopId ? undefined : country;
}

/** Midnight starting `date` in Germany and the Netherlands (fares change in winter). */
const cet = (date: string) => Date.parse(`${date}T00:00:00+01:00`);

// ---- Netherlands ---------------------------------------------------------------------------

/** NS' 2026 table holds until 2027-06-01 (the 2027 rise was put off to June): no estimate after. */
const NL_FARES_UNTIL = Date.parse("2027-06-01T00:00:00+02:00");

/**
 * Buses, trams and metros (OV-chipkaart / OVpay), each from its date: the national base fare,
 * charged once per journey when changing within 35 minutes, and a per-kilometre rate (17.8 ct
 * at RET to 21.5 ct at EBS/Meerplus in 2026, about 20 in most; +4.43 % in 2027).
 */
export const NL_RATES: readonly (readonly [from: string, baseCents: number, kmCents: number])[] = [
  ["2026-01-01", 116, 20],
  ["2027-01-01", 121, 21],
];
const NL_TRANSFER_MS = 35 * 60_000;

/**
 * NS, 2nd class, full fare in 10-cent steps for 8 (and fewer) to 200 (and more) fare units
 * ("tariefeenheden"), valid 2026-01-01 until 2027-06-01 (NS Tarieven Consumenten 2026).
 */
// biome-ignore format: a table
const NS_DIMES = [
  30, 33, 35, 37, 40, 42, 44, 46, 49, 51, 53, 55, 58, 60, 62, 64, 66, 69, 71, 73,
  75, 78, 80, 82, 84, 87, 89, 91, 93, 96, 98, 100, 102, 105, 107, 109, 111, 113, 116, 118,
  120, 122, 124, 127, 129, 131, 133, 136, 138, 140, 142, 144, 147, 149, 151, 153, 157, 159, 162, 164,
  166, 168, 169, 171, 173, 175, 178, 180, 182, 184, 187, 189, 191, 193, 195, 197, 198, 200, 202, 204,
  206, 208, 210, 211, 213, 215, 216, 218, 220, 221, 223, 225, 227, 228, 230, 231, 233, 234, 236, 238,
  239, 241, 242, 244, 245, 247, 248, 250, 252, 253, 255, 256, 258, 259, 260, 261, 262, 263, 264, 265,
  266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 279, 280, 281, 282, 283, 284, 285,
  286, 287, 288, 289, 290, 291, 292, 293, 293, 294, 295, 296, 297, 298, 299, 300, 301, 302, 302, 303,
  304, 305, 306, 307, 308, 309, 310, 310, 311, 312, 313, 314, 315, 316, 317, 318, 319, 319, 320, 321,
  322, 323, 324, 325, 326, 327, 328, 328, 329, 330, 331, 332, 333,
];

/**
 * NS' fare for a train journey of `km` along the tracks. Fare units are about the distance by
 * rail: on MOTIS' shapes, units = km + 1.5 matched Schiphol to Amsterdam C (19), Leiden (29),
 * Den Haag C (44) and Utrecht C (46) exactly.
 */
export function nsFareCents(km: number): number {
  const units = Math.min(200, Math.max(8, Math.round(km + 1.5)));
  return (NS_DIMES[units - 8] ?? 0) * 10;
}

const lengthKm = (leg: TransitLeg) => lineLength(leg.shape) / 1000;

/**
 * Full adult fare of rides in the Netherlands: one NS journey per run of trains (one fare for
 * the whole run: the table gets cheaper per unit), base fare + kilometres for each bus, tram or
 * metro (the base fare once while changing within 35 minutes). Ferries and the rest: unknown.
 */
function dutchFareCents(rides: TransitLeg[], at: number): number | undefined {
  const rates = NL_RATES.findLast(([from]) => cet(from) <= at);
  if (!rates) return undefined;
  const [, baseCents, kmCents] = rates;
  let cents = 0;
  let railKm = 0;
  let localEnd: number | undefined;
  for (const leg of rides) {
    if (leg.vehicle === "train") {
      railKm += lengthKm(leg);
      localEnd = undefined;
    } else if (leg.vehicle === "bus" || leg.vehicle === "tram" || leg.vehicle === "subway") {
      if (railKm) cents += nsFareCents(railKm);
      railKm = 0;
      if (localEnd === undefined || leg.start - localEnd > NL_TRANSFER_MS) cents += baseCents;
      cents += lengthKm(leg) * kmCents;
      localEnd = leg.end;
    } else return undefined;
  }
  if (railKm) cents += nsFareCents(railKm);
  return Math.round(cents / 10) * 10;
}

// ---- Germany -------------------------------------------------------------------------------

/**
 * Single tickets, by the district part of DELFI's stop ids ("de:11000:…" is Berlin): the
 * whole city is in one fare zone (Berlin AB, Hamburg AB, Munich's zone M; Potsdam is in Berlin
 * C), so a trip that only stops there needs that ticket. Prices: the full adult fare, each from
 * its date (VBB, hvv and MVV price lists for 2026 and 2027); none after `DE_FARES_UNTIL`.
 * Trips elsewhere, or reaching beyond these districts: zones we don't have, no price.
 */
const DE_SINGLES: readonly {
  ticket: string;
  districts: readonly string[];
  prices: readonly (readonly [from: string, cents: number])[];
}[] = [
  { ticket: "Berlin AB", districts: ["11000"], prices: [["2026-01-01", 400]] },
  {
    ticket: "Berlin ABC",
    districts: ["11000", "12054"],
    prices: [
      ["2026-01-01", 500],
      ["2027-01-01", 520],
    ],
  },
  { ticket: "Hamburg AB", districts: ["02000"], prices: [["2026-01-01", 410]] },
  { ticket: "München Zone M", districts: ["09162"], prices: [["2026-01-01", 420]] },
];
const DE_FARES_UNTIL = cet("2028-01-01");

/** "11000" from "de_de:11000:900003201": the district (Kreis) a DELFI stop is in. */
const district = (stop: TransitStop) => /^[a-z0-9-]+_de:(\d{5}):/i.exec(stop.stopId ?? "")?.[1];

function germanSingle(rides: TransitLeg[], at: number): Fare | undefined {
  if (at >= DE_FARES_UNTIL) return undefined;
  const districts = new Set(rides.flatMap((l) => [district(l.from), district(l.to)]));
  // the first ticket whose districts hold every stop (Berlin AB before ABC)
  const single = DE_SINGLES.find((s) =>
    [...districts].every((d) => d !== undefined && s.districts.includes(d)),
  );
  // a trip only within Potsdam has a Potsdam ticket of its own
  if (!single || !districts.has(single.districts[0])) return undefined;
  const price = single.prices.findLast(([from]) => cet(from) <= at);
  return price && { kind: "single", cents: price[1], ticket: single.ticket };
}

// ---- Exceptions ----------------------------------------------------------------------------

/**
 * Lines with fares of their own, where the rules above are wrong: no fare at all for a trip
 * with one. The place to add a line that turns out wrong (MOTIS' mode can't tell these apart).
 */
const OWN_FARES: readonly { country: string; agency?: RegExp; line?: RegExp }[] = [
  // international and open-access trains in the Netherlands
  { country: "nl", agency: /^(ns international|govolta|eurobahn|vias|bentheimer|flix)/i },
  // a supplement between Schiphol and Rotterdam
  { country: "nl", line: /^(intercity direct|icd(?![a-z]))/i },
  // night buses: flat fares (GVB: €5.70 in 2026)
  { country: "nl", line: /^N ?\d/ },
  // heritage railways and museum trams
  { country: "nl", agency: /miljoenenlijn|museum/i },
  // buses replacing trains ("Snelbus ipv trein"): NS charges the train fare
  { country: "nl", line: /ipv trein/i },
  // mountain, island and heritage railways and museum trams the Deutschlandticket doesn't
  // cover, private buses outside the transport association (airport buses in the VRN)
  {
    country: "de",
    agency:
      /^(bayerische zugspitzbahn|harzer schmalspurbahn|chiemseebahn|autozug sylt|bahntouristikexpress|traditionsverein|private nicht im vrn)|museum|dampfeisenbahn|molli|wendelstein|brohltal/i,
  },
  // SDG's steam railways that DELFI lists under "DB-Nahverkehr"
  { country: "de", line: /^(weißeritztalbahn|lößnitzgrundbahn)$/i },
  // airport buses with fares of their own (Dortmund)
  { country: "de", line: /^airport(express|shuttle)$/i },
];

const ownFare = (leg: TransitLeg, country: string) =>
  OWN_FARES.some(
    (o) =>
      o.country === country && (o.agency?.test(leg.agency ?? "") || o.line?.test(leg.line ?? "")),
  );

// ---- Connections ---------------------------------------------------------------------------

/** All of it on local transport in Germany, as far as known. */
export function deutschlandticketCovers(it: TransitItinerary, countryAt?: CountryAt): boolean {
  const fare = itineraryFare(it, countryAt);
  return !!fare && isCovered(fare);
}
const isCovered = ({ kind }: Fare) => kind === "deutschlandticket" || kind === "single";

export function itineraryFare(it: TransitItinerary, countryAt?: CountryAt): Fare | undefined {
  if (it.sections) return fareOfSections(it, countryAt);
  // a shared bike or scooter costs money of its own: no "free"
  if (it.legs.some((l) => l.kind === "rental")) return undefined;
  const rides = it.legs.filter((l) => l.kind === "transit");
  if (!rides.length || rides.some((l) => !l.mode || LONG_DISTANCE_MODES.has(l.mode)))
    return undefined;
  const countries = new Set(
    rides.flatMap((l) => [stopCountry(l.from, countryAt), stopCountry(l.to, countryAt)]),
  );
  if (countries.size !== 1) return undefined;
  const [country] = countries;
  if (!country || rides.some((l) => ownFare(l, country))) return undefined;
  // the price of the day the first ride leaves (not of a walk before midnight)
  const at = rides[0]?.start ?? it.start;
  if (country === "lu") return { kind: "free" };
  if (country === "de")
    return rides.every((l) => l.mode && DEUTSCHLANDTICKET_MODES.has(l.mode))
      ? (germanSingle(rides, at) ?? { kind: "deutschlandticket" })
      : undefined;
  if (country === "nl" && at < NL_FARES_UNTIL) {
    const cents = dutchFareCents(rides, at);
    return cents === undefined ? undefined : { kind: "estimate", cents };
  }
  return undefined;
}

/**
 * With stops on the way: a ticket per section. Whether a single one is still valid after a stay no
 * open data says, so where the Deutschlandticket covers all, that is what is said.
 */
function fareOfSections(trip: TransitItinerary, countryAt?: CountryAt): Fare | undefined {
  const { sections: _, ...plain } = trip;
  if (trip.sections?.some((s) => s.missing)) return undefined;
  const fares = partsOf(trip)
    .filter((legs) => legs.some((l) => l.kind === "transit"))
    .map((legs) => itineraryFare({ ...plain, legs }, countryAt));
  const known = fares.filter((fare) => fare !== undefined);
  if (!known.length || known.length < fares.length) return undefined;
  if (known.every((fare) => fare.kind === "free")) return { kind: "free" };
  if (known.every(isCovered)) return { kind: "deutschlandticket" };
  const cents = known.reduce((sum, f) => sum + (f.kind === "estimate" ? f.cents : Number.NaN), 0);
  return Number.isNaN(cents) ? undefined : { kind: "estimate", cents };
}
