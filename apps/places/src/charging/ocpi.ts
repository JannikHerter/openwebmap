import type { ChargePrice, PlugType } from "@openwebmap/shared";
import { type OcpiDetails, ocpiDetails } from "./details.ts";
import { type PointState, timeOf } from "./live-states.ts";
import { notPublic } from "./not-public.ts";
import { sameOperator } from "./ocpdb.ts";
import { clean, MAX_AC_KW, type Plug, type Station } from "./site-collector.ts";

/**
 * Locations, states and tariffs in OCPI's shape, as Switzerland and Lithuania (2.3.0), Ireland
 * (2.2.1 with the operators around it), Greece and Finland (Digitraffic: the same names in camelCase in
 * GeoJSON) give them. Pure, fixtures in test/fixtures/ocpi-*. The OCPDB has fields and prices of its own
 * (ocpdb.ts). Feed texts are untrusted (kept as plain strings).
 */

const PLUGS: Record<string, PlugType> = {
  IEC_62196_T2: "type2",
  IEC_62196_T2_COMBO: "ccs",
  CHADEMO: "chademo",
  IEC_62196_T1: "type1",
  IEC_62196_T1_COMBO: "ccs",
};

export interface OcpiConnector {
  id?: string;
  standard?: string;
  power_type?: string;
  max_electric_power?: number | null;
  max_voltage?: number | null;
  max_amperage?: number | null;
  voltage?: number | null;
  amperage?: number | null;
  tariff_ids?: string[] | null;
  /** Greece: the tariffs themselves. */
  _openapiTariffs?: OcpiTariff[] | null;
}

export interface OcpiEvse {
  uid?: string | number;
  evse_id?: string | null;
  status?: string;
  last_updated?: string;
  connectors?: OcpiConnector[];
  capabilities?: string[] | null;
  parking_restrictions?: string[] | null;
}

export interface OcpiLocation {
  id?: string;
  country_code?: string;
  party_id?: string;
  /** false: an operator's own chargers, not to be shown. */
  publish?: boolean;
  name?: string | null;
  address?: string | null;
  postal_code?: string | null;
  city?: string | null;
  coordinates?: { latitude?: string | number; longitude?: string | number };
  operator?: { name?: string } | null;
  /** Who runs it for the operator. */
  suboperator?: { name?: string } | null;
  evses?: OcpiEvse[];
  opening_times?: OcpiDetails["opening_times"];
}

/**
 * kW of a connector; without one its voltage times its current, as OCPI says. 0 (unknown) for a Type 2
 * socket with 60 to 500 kW of AC. Tesla's older chargers do have DC on Type 2.
 */
function powerOf(c: OcpiConnector): number {
  let w = c.max_electric_power ?? 0;
  if (w <= 0) {
    const volts = c.max_voltage ?? c.voltage ?? 0;
    // the voltage of one phase (230 V) or between two (400 V)
    const phases = c.power_type === "AC_3_PHASE" ? (volts >= 380 ? Math.sqrt(3) : 3) : 1;
    w = volts * (c.max_amperage ?? c.amperage ?? 0) * phases;
  }
  if (c.standard === "IEC_62196_T2" && c.power_type !== "DC" && w > MAX_AC_KW * 1000) return 0;
  return w >= 10_000 ? Math.round(w / 1000) : Math.round(w / 100) / 10;
}

/** Fillers for an unknown address. */
const known = (text: string | undefined) =>
  text && !/^(unknown|n\/?a|null|-|\.)$/i.test(text) ? text : undefined;

/**
 * A location as a station. `idOf` names a charge point as the states do; `prices`: ad-hoc prices by
 * tariff id. Charge points that are planned or removed are left out.
 */
export function ocpiStation(
  raw: OcpiLocation,
  idOf: (evse: OcpiEvse) => string,
  prices: Pick<Prices, "get">,
): Station | undefined {
  const name = known(clean(raw.name));
  if (raw.publish === false) return undefined;
  if (name && notPublic(name)) return undefined;
  // "Migrol AG | Hauptkonto Elektro"
  const operator = known(clean(raw.operator?.name?.split(" | ")[0]));
  const station: Station = {
    owner: `${raw.party_id ?? ""}/${operator ?? ""}`,
    lngLat: [
      Number(raw.coordinates?.longitude ?? Number.NaN),
      Number(raw.coordinates?.latitude ?? Number.NaN),
    ],
    points: [],
    ...ocpiDetails(raw),
  };
  for (const e of raw.evses ?? []) {
    const id = idOf(e);
    if (!id || e.status === "REMOVED" || e.status === "PLANNED") continue;
    const plugs = (e.connectors ?? []).map((c): Plug => {
      const plug: Plug = {
        plug: PLUGS[c.standard ?? ""] ?? "other",
        powerKw: powerOf(c),
        dc: c.power_type === "DC",
      };
      const price = onlyPrice((c.tariff_ids ?? []).map((t) => prices.get(t)));
      if (price) plug.price = price;
      return plug;
    });
    station.points.push({ id, plugs });
  }
  if (operator) station.operator = operator;
  // "IKI Kupiškis | Inbalance grid", operator "In Balance grid, UAB"
  const [first, ...rest] = name?.split(" | ") ?? [];
  const last = rest.at(-1);
  const own = last && sameName(last, operator) ? [first, ...rest.slice(0, -1)].join(" | ") : name;
  if (own) station.name = own;
  const place = [known(clean(raw.postal_code)), known(clean(raw.city))].filter(Boolean).join(" ");
  // "Pramonės pr. 4e, 51326 Kaunas, Lithuania" has the city already
  const street = known(clean(raw.address));
  const has = (part: string | null | undefined) =>
    !!part?.trim() && !!street?.toLowerCase().includes(part.trim().toLowerCase());
  // (Switzerland's "Parkstrasse 6, 3906 Saas-Fee, Schweiz" has its canton as the city)
  const whole = street && (has(raw.city) || has(raw.postal_code));
  const address = whole ? street : [street, place].filter(Boolean).join(", ");
  if (address) station.address = address;
  return station;
}

const squeezed = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const sameName = (a: string, b: string | undefined) =>
  !!b && (sameOperator(a, b) || squeezed(b).includes(squeezed(a)));

/** Ad-hoc prices by tariff id; null: there is one, but not one we can name (`ocpiPrice`). */
export type Prices = Map<string, ChargePrice | null>;

/** The one ad-hoc price of a connector; none when two tariffs disagree or one isn't clear. */
export function onlyPrice(
  prices: Array<ChargePrice | null | undefined>,
): ChargePrice | null | undefined {
  const found = new Map<string, ChargePrice | null>();
  for (const p of prices) if (p !== undefined) found.set(JSON.stringify(p), p);
  return found.size > 1 ? null : [...found.values()][0];
}

/** The states of a location's charge points; `zone`: of times that don't name theirs. */
export function ocpiStates(
  evses: OcpiEvse[] | undefined,
  owner: string,
  idOf: (evse: OcpiEvse) => string,
  zone: string,
): PointState[] {
  return (evses ?? []).map((e) => ({
    id: idOf(e),
    status: e.status,
    at: timeOf(e.last_updated, zone),
    owner,
  }));
}

interface OcpiPriceComponent {
  type?: string;
  price?: number | string;
  vat?: number | string | null;
}

export interface OcpiTariff {
  id?: string;
  currency?: string;
  type?: string | null;
  /** 2.3.0: YES, NO, N/A; earlier versions don't say. */
  tax_included?: string | null;
  /** The least a session costs: a number, or with and without taxes. */
  min_price?: number | string | Record<string, unknown> | null;
  elements?: Array<{
    price_components?: OcpiPriceComponent[];
    restrictions?: Record<string, unknown> | null;
  }>;
}

const DAY_S = 86_400;

/**
 * The restrictions of a tariff element that can keep it from applying ("00:00–23:59" can't, nor
 * dates that began and don't end within a week: the tariffs are read again long before).
 */
function limits(
  restrictions: Record<string, unknown> | null | undefined,
  now: number,
): Set<string> {
  const r = restrictions ?? {};
  const out = new Set<string>();
  const time = (v: unknown) => String(v).slice(0, 5);
  for (const [key, v] of Object.entries(r)) {
    if (v === null || v === "" || (Array.isArray(v) && !v.length)) continue;
    if (key === "day_of_week" && Array.isArray(v) && new Set(v).size === 7) continue;
    if (key === "start_time" && time(v) === "00:00") {
      if (["23:59", "24:00", "00:00"].includes(time(r.end_time))) continue;
    } else if (key === "end_time" && ["23:59", "24:00", "00:00"].includes(time(v))) {
      if (time(r.start_time) === "00:00") continue;
    } else if (key.startsWith("min_") && Number(v) === 0) continue;
    else if (key === "max_duration" && Number(v) >= DAY_S) continue;
    else if (key === "start_date" && Date.parse(String(v)) <= now - DAY_S * 1000) continue;
    else if (key === "end_date" && Date.parse(String(v)) > now + 7 * DAY_S * 1000) continue;
    out.add(key);
  }
  return out;
}

/** Above this a price per minute isn't believed: a unit is wrong (as in ocpdb.ts). */
const MAX_MINUTE = 2;
/**
 * A price as the apps show it, with two decimals; undefined when that changes it by more than 5 %.
 * CHF 0.30 an hour is 0.005 a minute, and 0.01 would be double.
 */
function inCents(price: number): number | undefined {
  const shown = Math.round(price * 100) / 100;
  return Math.abs(shown - price) <= price * 0.05 + 1e-9 ? shown : undefined;
}
const wholeCents = (price: number) => Math.abs(price * 100 - Math.round(price * 100)) <= 0.06;

/**
 * What a price is with VAT, or undefined when the tariff doesn't say so for certain. OCPI's prices are
 * net, but many operators enter what the driver pays. A net price with its rate counts when that
 * makes a whole number of cents and it wasn't one before (0.1992 + 25.5 % = 0.25). Greece's EVR writes
 * 0.41, 0.50 and 0.65 with a rate of 6 %: gross prices, of which 0.50 becomes 0.53 by chance. Without
 * a rate and without "tax included" nothing is certain: ESB's €27.52 an hour is its €0.50 a minute
 * net, though its energy prices look like gross ones.
 */
function grossOf(price: number, vat: OcpiPriceComponent["vat"], included: unknown) {
  if (included === "YES" || included === true || price === 0) return price;
  const rate = vat === null || vat === undefined || vat === "" ? 0 : Number(vat);
  if (!(rate > 0 && rate < 50) || Math.abs(price * 100 - Math.round(price * 100)) < 0.001)
    return undefined;
  const gross = price * (1 + rate / 100);
  return wholeCents(gross) ? gross : undefined;
}

/**
 * A tariff as an ad-hoc price: VAT included, and only what holds for every charge. Energy prices by
 * time of day are a range. Fees that begin after a while (blocking) are left out, as for the
 * OCPDB; any other fee with a condition (€0.30 a session from the first kWh on) leaves the tariff without
 * a price (null), rather than one too low. Undefined: not an ad-hoc tariff.
 */
export function ocpiPrice(t: OcpiTariff, now = Date.now()): ChargePrice | null | undefined {
  return t.type && t.type !== "AD_HOC_PAYMENT" ? undefined : (adHocPrice(t, now) ?? null);
}

function adHocPrice(t: OcpiTariff, now: number): ChargePrice | undefined {
  if (!/^[A-Z]{3}$/.test(t.currency ?? "")) return undefined;
  // a price we can't say in a line ("at least €0.63")
  const least = t.min_price;
  const amounts = least && typeof least === "object" ? Object.values(least) : [least];
  if (amounts.some((amount) => Number(amount) > 0)) return undefined;
  const energy: number[] = [];
  let minute: number | undefined;
  let session: number | undefined;
  // OCPI: of each kind of price, the first element whose restrictions hold applies
  let energyDone = false;
  let freeAtFirst = false;
  const freeSometimes = { TIME: false, FLAT: false };
  for (const el of t.elements ?? []) {
    const limited = limits(el.restrictions, now);
    if (limited.has("reservation")) continue;
    for (const pc of el.price_components ?? []) {
      const price = Number(pc.price ?? Number.NaN);
      if (!Number.isFinite(price) || price < 0) return undefined;
      if (pc.type === "ENERGY") {
        // one that depends on the power or the amount isn't a price per time of day
        if ([...limited].some((k) => /_(kwh|power|current)$/.test(k))) return undefined;
        if (energyDone && !limited.size) continue;
        const gross = grossOf(price, pc.vat, t.tax_included);
        if (gross === undefined) return undefined;
        const shown = inCents(gross);
        // (as Evlink's 0.001 for "none of the above", which isn't free charging)
        if (shown === undefined) return undefined;
        energy.push(shown);
        if (!limited.size) energyDone = true;
      } else if (pc.type === "TIME" || pc.type === "FLAT") {
        // €0.0001 a session (Stuart Energy) is none
        const none = price < (pc.type === "TIME" ? 0.05 : 0.001);
        if (none && !limited.size) {
          if (pc.type === "TIME") minute ??= 0;
          else session ??= 0;
        }
        if (none && limited.size) {
          // free for the first hours (Switzerland), or at night, or for some amount
          if (pc.type === "TIME" && limited.size === 1 && limited.has("max_duration"))
            freeAtFirst = true;
          else freeSometimes[pc.type] = true;
        }
        if (none) continue;
        if (limited.size) {
          if (pc.type === "TIME" && limited.has("min_duration")) continue;
          return undefined;
        }
        if ((pc.type === "TIME" ? minute : session) !== undefined) continue;
        if (freeSometimes[pc.type]) return undefined;
        // the same as a fee that begins after a while
        if (pc.type === "TIME" && freeAtFirst) continue;
        const gross = grossOf(price, pc.vat, t.tax_included);
        if (gross === undefined) return undefined;
        // `TIME` is per hour
        const shown = inCents(pc.type === "TIME" ? gross / 60 : gross);
        if (!shown || (pc.type === "TIME" && shown > MAX_MINUTE)) return undefined;
        if (pc.type === "TIME") minute = shown;
        else session = shown;
      }
    }
  }
  const price: ChargePrice = { currency: t.currency as string };
  if (energy.length) {
    price.kWh = Math.min(...energy);
    const max = Math.max(...energy);
    if (max > price.kWh) price.kWhMax = max;
  }
  // a fee of 0 says nothing; 0 per kWh is free charging
  if (minute) price.minute = minute;
  if (session) price.session = session;
  return Object.keys(price).length > 1 ? price : undefined;
}

/** `maxElectricPower` → `max_electric_power`, all the way down: Digitraffic's JSON in OCPI's names. */
export function snakeKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snakeKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`),
      snakeKeys(v),
    ]),
  );
}

interface DigitrafficFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    name?: string;
    operator?: { id?: string; details?: { name?: string } | null };
    address?: { street?: string; city?: string; postalCode?: string };
    openingTimes?: {
      twentyFourSeven?: boolean | null;
      regularHours?: Array<{ weekday?: string; periodBegin?: string; periodEnd?: string }> | null;
    } | null;
    evses?: unknown[];
  };
}

const WEEKDAYS = "MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY SUNDAY".split(" ");

/** One of Digitraffic's locations (GeoJSON) as an OCPI location; `party_id` is "FI*001". */
export function digitrafficLocation(f: DigitrafficFeature): OcpiLocation {
  const { geometry, properties: p } = f;
  const [longitude, latitude] = geometry?.coordinates ?? [];
  const loc: OcpiLocation = { evses: [] };
  if (longitude !== undefined && latitude !== undefined) loc.coordinates = { longitude, latitude };
  if (p?.name) loc.name = p.name;
  if (p?.operator?.id) loc.party_id = p.operator.id;
  if (p?.operator?.details?.name) loc.operator = { name: p.operator.details.name };
  if (p?.address?.street) loc.address = p.address.street;
  if (p?.address?.city) loc.city = p.address.city;
  if (p?.address?.postalCode) loc.postal_code = p.address.postalCode;
  const open = p?.openingTimes;
  if (open)
    loc.opening_times = {
      twentyfourseven: !!open.twentyFourSeven,
      regular_hours: (open.regularHours ?? []).map((h) => ({
        weekday: WEEKDAYS.indexOf(h.weekday ?? "") + 1,
        period_begin: h.periodBegin ?? "",
        period_end: h.periodEnd ?? "",
      })),
    };
  loc.evses = (p?.evses ?? []).map((e) => {
    const { id, ...evse } = snakeKeys(e) as OcpiEvse & { id?: string };
    return { ...evse, evse_id: id ?? null };
  });
  return loc;
}
