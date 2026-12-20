import type { ChargeConnectors, ChargeLocation, ChargePrice, PlugType } from "@openwebmap/shared";
import { evseKey } from "./parse.ts";

/**
 * Germany's live charging data via MobiData BW's Open ChargePoint DataBase (OCPDB,
 * api.mobidata-bw.de/ocpdb). It collects the AFIR feeds that operators publish on Mobilithek
 * (DATEX II: EnBW, Tesla, Wirelane, EWE, and the roaming hubs e-clearing.net, Eco-Movement and
 * chargecloud for hundreds of smaller operators, Ionity and Allego among them) and republishes
 * them without registration, each source under its own licence.
 *
 * Pure parsers here (fixtures in test/fixtures/ocpdb-*); polling in `ocpdb-feed.ts`.
 * Feed texts are untrusted: kept as plain strings, rendered as text.
 */

export const OCPDB_BASE = "https://api.mobidata-bw.de/ocpdb/api/public";

/**
 * Whether time `a` is later than `b`. The APIs write times differently ("…:49Z" in
 * locations, "…:49.854000+00:00" in the status publication), so they're compared as instants.
 */
export function newer(a: string, b: string): boolean {
  return Date.parse(a) > Date.parse(b);
}

/** Sources we take from the OCPDB; cards name the `publisher` with its licence. */
export interface OcpdbSource {
  uid: string;
  publisher: string;
  licence: "CC0" | "CC BY 4.0" | "dl-de/by-2-0";
  /** When the OCPDB last got states from this source. */
  realtimeAt?: string;
}

interface RawSource {
  uid?: string;
  name?: string;
  attribution_license?: string | null;
  attribution_contributor?: string | null;
  realtime_status?: string;
  realtime_data_updated_at?: string | null;
}

/**
 * Sources the API states no licence for. MobiData BW publishes the OCPDB's data as a whole
 * under Datenlizenz Deutschland – Namensnennung – 2.0 (their answer to our question about these
 * five, 2026-12-15; docs/data-sources/licence-requests.md). Listed by name: a new source without
 * a licence can be one with its own terms, as `opendata_swiss` (BFE's, which we read directly).
 */
const MOBIDATA_LICENSED = new Set([
  "datex2_eulektro",
  "datex2_midorion",
  "eaaze_pbw",
  "heilbronn_neckarbogen",
  "ochp_albwerk",
]);

/**
 * The live sources with an open licence. Other sources without a stated licence are left out,
 * and so is the Bundesnetzagentur's register (we read it directly, `source: "bnetza"`).
 */
export function openSources(body: { items?: RawSource[] }): OcpdbSource[] {
  const out: OcpdbSource[] = [];
  for (const s of body.items ?? []) {
    if (!s.uid || s.uid === "bnetza_api" || s.realtime_status !== "ACTIVE") continue;
    const licence =
      s.attribution_license === "cc-zero"
        ? "CC0"
        : s.attribution_license === "cc-by/4.0"
          ? "CC BY 4.0"
          : !s.attribution_license && MOBIDATA_LICENSED.has(s.uid)
            ? "dl-de/by-2-0"
            : undefined;
    if (!licence) continue;
    // the contributor the licence asks to name ("EnBW AG"), else the source's name
    const publisher =
      clean(s.attribution_contributor ?? undefined) ??
      clean(s.name?.replace(/\s*Datex II$/i, "")) ??
      s.uid;
    const source: OcpdbSource = { uid: s.uid, publisher, licence };
    if (s.realtime_data_updated_at) source.realtimeAt = s.realtime_data_updated_at;
    out.push(source);
  }
  return out;
}

/** Words in operator names that don't tell operators apart. */
const GENERIC = new Set(
  "gmbh mbh ag co kg ohg se ug eg ev inc ltd und the de germany deutschland mobility energie charging go".split(
    " ",
  ),
);

const nameWords = (name: string | undefined) =>
  (name ?? "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !GENERIC.has(w));

/**
 * Whether two operator names are one company as feeds and the register write them: "EnBW
 * mobility+ AG und Co.KG" and "ENBW", "EWE Go GmbH" and "DE*EWE", "Tesla Germany GmbH" and
 * "Tesla, Inc.". Pure, unit-tested.
 */
export function sameOperator(a: string | undefined, b: string | undefined): boolean {
  const wa = nameWords(a);
  const wb = nameWords(b);
  if (!wa.length || !wb.length) return false;
  const ja = wa.join(" ");
  const jb = wb.join(" ");
  return wa.some((w) => jb.includes(w)) || wb.some((w) => ja.includes(w));
}

const clean = (v: unknown, max = 200) =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined;

const PLUGS: Record<string, PlugType> = {
  IEC_62196_T2: "type2",
  IEC_62196_T2_COMBO: "ccs",
  CHADEMO: "chademo",
  IEC_62196_T1: "type1",
  IEC_62196_T1_COMBO: "ccs",
};

/** EVSE states that are a live report (STATIC: the register's entry, no live data). */
const LIVE = new Set(["AVAILABLE", "CHARGING", "BLOCKED", "RESERVED", "OUTOFORDER", "INOPERATIVE"]);

/** One charge point (EVSE): its state and which connector groups of the site it has. */
export interface OcpdbEvse {
  /** EVSE id without `*` and spaces, upper case (DE*EBW*E914081*1 → DEEBWE9140811). */
  id: string;
  /** AVAILABLE, CHARGING, … (OCPI), or undefined: no live state. */
  status?: string;
  /** When the state was reported (ISO): the operator's time. */
  at?: string;
  /** The OCPDB's id of the record the state is from: status polls find it by this. */
  uid?: string;
  /** When the record last changed at the OCPDB (`modified_at`, epoch seconds). */
  modified?: number;
  /** Indexes into the site's connector groups. */
  groups: readonly number[];
}

// Most points have just the first connector group. The indices never change
// when states change, so those points can all share one immutable array.
const FIRST_GROUP = Object.freeze([0]);

export function shareConnectorGroup(evse: OcpdbEvse): void {
  if (evse.groups.length === 1 && evse.groups[0] === 0) evse.groups = FIRST_GROUP;
}

/** A location with its charge points, so status updates can recount it. */
export interface OcpdbSite {
  loc: ChargeLocation;
  evses: OcpdbEvse[];
  /**
   * Its source stopped sending states: no live count until the next snapshot (kept in the
   * cache, so a restart doesn't apply single reports either).
   */
  stopped?: true;
}

interface RawConnector {
  standard?: string;
  power_type?: string;
  max_electric_power?: number;
  tariff_ids?: string[];
}

export interface RawEvse {
  evse_id?: string;
  uid?: string;
  status?: string;
  presence?: string;
  status_last_updated?: string;
  last_updated?: string;
  modified_at?: string;
  connectors?: RawConnector[];
}

/** The state of a charge point record as the OCPDB has it now. */
export type OcpdbState = Pick<OcpdbEvse, "status" | "at" | "modified">;

/**
 * Reads a record's state. An UNKNOWN keeps the time of its report (not of an edit of the record),
 * other records without a live state have none.
 */
export function evseState(e: RawEvse): OcpdbState {
  const state: OcpdbState = {};
  const status = e.status?.toUpperCase();
  if (status && LIVE.has(status) && e.presence !== "ABSENT") state.status = status;
  const at = state.status
    ? (e.status_last_updated ?? e.last_updated)
    : status === "UNKNOWN"
      ? e.status_last_updated
      : undefined;
  if (at) state.at = at;
  const modified = Math.floor(Date.parse(e.modified_at ?? "") / 1000);
  if (modified) state.modified = modified;
  return state;
}

export interface RawLocation {
  id?: string | number;
  name?: string;
  address?: string;
  postal_code?: string;
  city?: string;
  country?: string;
  source?: string;
  coordinates?: { lat?: number | string; lon?: number | string };
  operator?: { name?: string };
  evses?: RawEvse[];
}

/**
 * One OCPDB location (`/v1/locations`, OCPI-like) as a site. Each connector counts once
 * with its charge point's state, as in the Dutch feed (when an operator models a triple
 * charger as one charge point, its CCS, CHAdeMO and Type 2 plugs share one state).
 * `tariffs`: ad-hoc prices by tariff id.
 */
export function parseOcpdbLocation(
  raw: RawLocation,
  source: OcpdbSource,
  tariffs: Map<string, ChargePrice> = new Map(),
): OcpdbSite | undefined {
  const lat = Number(raw.coordinates?.lat);
  const lon = Number(raw.coordinates?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (!lat && !lon) || raw.id === undefined)
    return undefined;
  const groups: Array<ChargeConnectors & { key: string }> = [];
  const evses: OcpdbEvse[] = [];
  // Eco-Movement lists some charge points twice in a site (one record months old, sometimes
  // with other plugs): the newer report counts. One id is one record, the one polls update
  const present = (raw.evses ?? []).filter((e) => {
    const status = e.status?.toUpperCase();
    return status !== "REMOVED" && status !== "PLANNED" && e.presence !== "ABSENT";
  });
  const reportedAt = (e: RawEvse) => e.status_last_updated ?? e.last_updated ?? "";
  const time = (e: RawEvse) => Date.parse(reportedAt(e)) || 0;
  const latest = new Map<string, RawEvse>();
  for (const e of present) {
    const id = evseKey(e.evse_id ?? e.uid ?? "");
    const seen = latest.get(id);
    if (id && (!seen || time(e) > time(seen))) latest.set(id, e);
  }
  for (const e of present) {
    const id = evseKey(e.evse_id ?? e.uid ?? "");
    if (id && latest.get(id) !== e) continue;
    const indices: number[] = [];
    const evse: OcpdbEvse = { id, ...evseState(e), groups: indices };
    if (e.uid) evse.uid = e.uid;
    const connectors = e.connectors ?? [];
    // a household socket next to a Type 2 one is no extra place to charge
    const hasPlug = connectors.some((c) => PLUGS[c.standard ?? ""]);
    for (const c of connectors) {
      const plug = PLUGS[c.standard ?? ""] ?? "other";
      if (plug === "other" && hasPlug) continue;
      const dc = c.power_type === "DC";
      const powerKw = Math.round((c.max_electric_power ?? 0) / 100) / 10;
      // several ad-hoc tariffs that disagree (Emobility East: €0.69 and €0.59): no price
      const prices = new Set(
        (c.tariff_ids ?? []).flatMap((id) => {
          const p = tariffs.get(id);
          return p ? [JSON.stringify(p)] : [];
        }),
      );
      const [only] = prices;
      const price: ChargePrice | undefined =
        prices.size === 1 && only ? JSON.parse(only) : undefined;
      const key = `${plug}:${powerKw}:${dc}:${price ? JSON.stringify(price) : ""}`;
      let i = groups.findIndex((g) => g.key === key);
      if (i < 0) {
        const group: ChargeConnectors & { key: string } = { key, plug, powerKw, dc, total: 0 };
        if (price) group.price = price;
        i = groups.push(group) - 1;
      }
      // a charge point with two identical sockets charges one car: it counts once
      if (indices.includes(i)) continue;
      (groups[i] as ChargeConnectors).total += 1;
      indices.push(i);
    }
    if (indices.length) {
      shareConnectorGroup(evse);
      // Discard spare capacity for points with other combinations of connectors.
      if (evse.groups !== FIRST_GROUP) evse.groups = indices.slice();
      evses.push(evse);
    }
  }
  if (!evses.length) return undefined;
  const loc: ChargeLocation = {
    id: `ocpdb:${String(raw.id)}`,
    lngLat: [lon, lat],
    connectors: groups.map(({ key: _key, ...g }) => g),
    source: "ocpdb",
    publisher: `${source.publisher} (${source.licence})`,
  };
  const name = clean(raw.name);
  const operator = clean(raw.operator?.name);
  if (operator) loc.operator = operator;
  // Tesla names its sites "Jettingen, Germany"; an operator's name alone says nothing new
  if (name && name !== operator) loc.name = name.replace(/, Germany$/, "");
  const street = clean(raw.address);
  const place = [clean(raw.postal_code), clean(raw.city)].filter(Boolean).join(" ");
  const address = [street, place].filter(Boolean).join(", ");
  if (address) loc.address = address;
  const site = { loc, evses: evses.slice() };
  recount(site);
  return site;
}

/**
 * Sets the free counts and the report time of a site from its charge points' states. A group
 * has a count when all of its charge points report one.
 */
export function recount(site: OcpdbSite): void {
  const free = site.loc.connectors.map(() => 0);
  const live = site.loc.connectors.map(() => false);
  // one point without a state: no count ("0 of 2 free" with one of them unknown)
  const unknown = site.loc.connectors.map(() => false);
  for (const e of site.evses) {
    if (!e.status) {
      for (const g of e.groups) unknown[g] = true;
      continue;
    }
    for (const g of e.groups) {
      live[g] = true;
      if (e.status === "AVAILABLE") free[g] = (free[g] ?? 0) + 1;
    }
  }
  site.loc.connectors.forEach((c, i) => {
    if (live[i] && !unknown[i]) c.available = Math.min(c.total, free[i] ?? 0);
    else delete c.available;
  });
  // "reported 2 min ago": the newest report behind a count shown
  let updated: string | undefined;
  for (const e of site.evses)
    if (e.at && e.status && e.groups.some((g) => site.loc.connectors[g]?.available !== undefined))
      if (!updated || newer(e.at, updated)) updated = e.at;
  if (updated) site.loc.updated = updated;
  else delete site.loc.updated;
}

/**
 * Forgets a site's states: for a source that stopped sending them (EnBW and Tesla in December
 * 2026 for days), its last counts would look live. The site keeps its plugs and prices.
 */
export function forgetStates(site: OcpdbSite): void {
  site.stopped = true;
  for (const e of site.evses) {
    delete e.status;
    delete e.at;
  }
  recount(site);
}

interface RawPriceComponent {
  type?: string;
  price?: number;
  taxes?: Array<{ name?: string; percentage?: string | number }>;
  tax_included?: boolean;
  vat?: number;
}

interface RawTariff {
  original_id?: string;
  currency?: string;
  type?: string;
  elements?: Array<{ price_components?: RawPriceComponent[]; restrictions?: object }>;
}

/**
 * Whether a tariff element always applies: no restrictions, or only ones that always hold
 * (Eco-Movement writes its normal price with `min_duration: 0`).
 */
function unrestricted(restrictions: object | undefined): boolean {
  return Object.entries(restrictions ?? {}).every(
    ([k, v]) =>
      v === null ||
      v === "" ||
      (Array.isArray(v) && !v.length) ||
      (k.startsWith("min_") && v === 0),
  );
}

/** Germany's VAT, for net prices without a rate (we only ask for German locations). */
const VAT = 19;

/** Whether a gross price is a whole number of cents, give or take a net price's third decimal. */
const wholeCents = (gross: number) => Math.abs(gross * 100 - Math.round(gross * 100)) <= 0.06;

/**
 * Above this a price per minute isn't believed: OCPDB 2.18.1 (2026-12-15) changed `TIME` prices
 * from per minute to per hour, and €0.12 a minute read as €7.14.
 */
const MAX_MINUTE = 2;

/**
 * OCPI tariffs (`/ocpi/3.0/tariffs`: 2.2 has other ids) as ad-hoc prices by the id the
 * connectors use (`tariff_ids`). Only elements that always apply count (a blocking fee after 30
 * minutes or a night price is left out), and of those the first time and session price, as
 * OCPI says. `TIME` prices are per hour. Net prices get their VAT added. Where the rate is
 * missing (e-clearing.net) it's 19 % if that makes every price of the tariff a whole number of
 * cents (0.378 → €0.45); else the tariff is left out, as some operators there seem to enter
 * gross prices (0.52 → 0.6188). Tariffs for contract customers (`type` other than ad hoc) are
 * skipped.
 */
export function parseOcpdbTariffs(body: { items?: RawTariff[] }): Map<string, ChargePrice> {
  const out = new Map<string, ChargePrice>();
  for (const t of body.items ?? []) {
    if (!t.original_id || (t.type && t.type !== "AD_HOC_PAYMENT")) continue;
    const currency = /^[A-Z]{3}$/.test(t.currency ?? "") ? (t.currency as string) : undefined;
    if (!currency) continue;
    const parts: Array<{ type: string | undefined; price: number; vat: number }> = [];
    const net: number[] = [];
    let unclear = false;
    for (const el of t.elements ?? []) {
      if (!unrestricted(el.restrictions)) continue;
      for (const pc of el.price_components ?? []) {
        if (typeof pc.price !== "number" || !Number.isFinite(pc.price) || pc.price < 0) continue;
        const price = pc.type === "TIME" ? pc.price / 60 : pc.price;
        let vat = pc.tax_included === false ? vatPercent(pc) : 0;
        if (pc.tax_included === false && !vat) {
          // no rate at all; a rate of 0 % is one we don't understand
          if (pc.taxes?.length || pc.vat !== undefined) unclear = true;
          vat = VAT;
          net.push(price);
        }
        parts.push({ type: pc.type, price, vat });
      }
    }
    if (unclear || !net.every((p) => wholeCents(p * (1 + VAT / 100)))) continue;
    const price: ChargePrice = { currency };
    const energy: number[] = [];
    let minute: number | undefined;
    let session: number | undefined;
    let tiny = false;
    for (const p of parts) {
      const gross = Math.round(p.price * (1 + p.vat / 100) * 100) / 100;
      if (p.type === "ENERGY") energy.push(gross);
      // the first one counts, a 0 too (chargecloud: "TIME 0" first, a parking fee later in
      // the list that never applies). A time fee that rounds to €0.00 (ChargePoint: €0.25 an
      // hour) would read as none: no price rather than one too low
      else if (p.type === "TIME") {
        if (minute === undefined && p.price > 0 && !gross) tiny = true;
        minute ??= gross;
      } else if (p.type === "FLAT") session ??= gross;
    }
    if (tiny || (minute ?? 0) > MAX_MINUTE) continue;
    // a time or session price of 0 says nothing ("€0.00/min"); 0 per kWh is free charging
    if (minute) price.minute = minute;
    if (session) price.session = session;
    if (energy.length) {
      price.kWh = Math.min(...energy);
      const max = Math.max(...energy);
      if (max > price.kWh) price.kWhMax = max;
    }
    if (price.kWh === undefined && price.minute === undefined && price.session === undefined)
      continue;
    out.set(t.original_id, price);
  }
  return out;
}

function vatPercent(pc: RawPriceComponent): number {
  const vat = pc.taxes?.find((x) => /vat|mwst|ust/i.test(x.name ?? ""))?.percentage ?? pc.vat;
  // some Eco-Movement tariffs write 19 % as "0.19"
  const n = Number(vat) < 1 ? Number(vat) * 100 : Number(vat);
  return Number.isFinite(n) && n >= 1 && n < 50 ? n : 0;
}
