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
  licence: "CC0" | "CC BY 4.0";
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
 * The live sources with an open licence. Sources without a stated licence are left out, and
 * so is the Bundesnetzagentur's register (we read it directly, `source: "bnetza"`).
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
  /** When the state was reported (ISO). */
  at?: string;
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

interface RawEvse {
  evse_id?: string;
  uid?: string;
  status?: string;
  presence?: string;
  status_last_updated?: string;
  last_updated?: string;
  connectors?: RawConnector[];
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
    const status = e.status?.toUpperCase();
    const indices: number[] = [];
    const evse: OcpdbEvse = { id, groups: indices };
    if (status && LIVE.has(status)) evse.status = status;
    // an UNKNOWN keeps the time of its report (not of an edit of the record): a newer "don't
    // know" isn't overruled by an older "free"
    const at = evse.status ? reportedAt(e) : status === "UNKNOWN" ? e.status_last_updated : "";
    if (at) evse.at = at;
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
    shareConnectorGroup(evse);
    if (indices.length) evses.push(evse);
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
  // The number of points is final. Discard the growing array's unused slots.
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

/**
 * OCPI tariffs (`/ocpi/3.0/tariffs`: 2.2 has other ids) as ad-hoc prices by the id the
 * connectors use (`tariff_ids`). Only elements that always apply count (a blocking fee after 30
 * minutes or a night price is left out), and of those the first time and session price, as
 * OCPI says; net prices get their VAT added, and a tariff with a
 * net price but no VAT rate (e-clearing.net) is left out rather than shown too low. Tariffs for
 * contract customers (`type` other than ad hoc) are skipped.
 */
export function parseOcpdbTariffs(body: { items?: RawTariff[] }): Map<string, ChargePrice> {
  const out = new Map<string, ChargePrice>();
  for (const t of body.items ?? []) {
    if (!t.original_id || (t.type && t.type !== "AD_HOC_PAYMENT")) continue;
    const currency = /^[A-Z]{3}$/.test(t.currency ?? "") ? (t.currency as string) : undefined;
    if (!currency) continue;
    const price: ChargePrice = { currency };
    const energy: number[] = [];
    let minute: number | undefined;
    let session: number | undefined;
    let net = false;
    let tiny = false;
    for (const el of t.elements ?? []) {
      if (!unrestricted(el.restrictions)) continue;
      for (const pc of el.price_components ?? []) {
        if (typeof pc.price !== "number" || !Number.isFinite(pc.price) || pc.price < 0) continue;
        const vat = pc.tax_included === false ? vatPercent(pc) : 0;
        if (pc.tax_included === false && !vat) net = true;
        const gross = Math.round(pc.price * (1 + vat / 100) * 100) / 100;
        if (pc.type === "ENERGY") energy.push(gross);
        // the first one counts, a 0 too (chargecloud: "TIME 0" first, a parking fee later in
        // the list that never applies). The OCPDB gives time prices per minute (OCPI 2.2 says
        // per hour: chargecloud's 0.05 and the €0.10 blocking fees after 4 hours are per minute)
        // a time fee that rounds to €0.00 (ChargePoint: €0.004165/min, €0.25 an hour) would
        // read as none: no price rather than one too low
        else if (pc.type === "TIME") {
          if (minute === undefined && pc.price > 0 && !gross) tiny = true;
          minute ??= gross;
        } else if (pc.type === "FLAT") session ??= gross;
      }
    }
    // a time or session price of 0 says nothing ("€0.00/min"); 0 per kWh is free charging
    if (minute) price.minute = minute;
    if (session) price.session = session;
    if (energy.length) {
      price.kWh = Math.min(...energy);
      const max = Math.max(...energy);
      if (max > price.kWh) price.kWhMax = max;
    }
    if (net || tiny) continue;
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

/** One charge point's new state from the DATEX II status publication. */
export interface OcpdbStatus {
  id: string;
  status: string | undefined;
  at?: string;
}

const DATEX_STATUS: Record<string, string> = {
  available: "AVAILABLE",
  charging: "CHARGING",
  occupied: "CHARGING",
  blocked: "BLOCKED",
  reserved: "RESERVED",
  outOfOrder: "OUTOFORDER",
  faulted: "OUTOFORDER",
  inoperative: "INOPERATIVE",
  outOfService: "INOPERATIVE",
};

interface RawDatexStatus {
  payload?: {
    aegiEnergyInfrastructureStatusPublication?: {
      energyInfrastructureSiteStatus?: Array<{
        energyInfrastructureStationStatus?: Array<{
          refillPointStatus?: Array<{
            aegiRefillPointStatus?: {
              reference?: { idG?: string };
              lastUpdated?: string;
              status?: { value?: string };
            };
          }>;
        }>;
      }>;
    };
  };
}

/**
 * The charge point states of OCPDB's DATEX II status publication
 * (`/datex/v3.5/json/realtime`), and how many sites it had (the API sends at most `limit`).
 */
export function parseOcpdbRealtime(body: RawDatexStatus): { sites: number; states: OcpdbStatus[] } {
  const sites =
    body.payload?.aegiEnergyInfrastructureStatusPublication?.energyInfrastructureSiteStatus ?? [];
  const states: OcpdbStatus[] = [];
  for (const site of sites)
    for (const station of site.energyInfrastructureStationStatus ?? [])
      for (const p of station.refillPointStatus ?? []) {
        const s = p.aegiRefillPointStatus;
        const id = s?.reference?.idG;
        if (!id) continue;
        const state: OcpdbStatus = { id: evseKey(id), status: DATEX_STATUS[s.status?.value ?? ""] };
        if (s.lastUpdated) state.at = s.lastUpdated;
        states.push(state);
      }
  return { sites: sites.length, states };
}
