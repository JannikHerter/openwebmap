import { existsSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChargeConnectors, ChargePrice, PlugType } from "@openwebmap/shared";
import { feedOf } from "../feeds.ts";
import { PackedLocations } from "./packed.ts";
import { evseKey, type FeedLocation } from "./parse.ts";
import type { ChargingStore } from "./store.ts";

/**
 * Belgium's charge points from Eco-Movement's AFIR API for the Belgian access point
 * (transportdata.be, "Public charging infrastructure static and dynamic dataset selected
 * CPOs"): sites, plugs, power and ad-hoc prices as DATEX II v3 JSON, CC BY 4.0 (Eco-Movement,
 * 2026-12-14). A bearer token (`PLACES_ECOMOVEMENT_TOKEN`) by e-mail from Eco-Movement.
 *
 * No live states: the API has them only per charge point (2 requests/min per charge point,
 * 1 request/10 s per IP), "one charger at a time"; there is no bulk status.
 *
 * `/datex2/v1/locations` is paged (1000 sites a page, `Link: rel="next"`; the docs say it
 * isn't) and limited to 30 requests an hour per token: the whole country (18 pages on
 * 2026-12-14, 17,100 sites, 1–14 MB a page) is walked once a day, a page every 2 minutes.
 * Each page also carries the charge points' states (`aegiEnergyInfrastructureStatusPublication`),
 * but a walk takes over half an hour: they aren't read.
 * Feed texts are untrusted (kept as plain strings).
 */
export const ECOMOVEMENT_URL = "https://nap-be.eco-movement.com/datex2/v1/locations";

/** A day between walks; the snapshot is refreshed every 24 hours. */
const EVERY_S = 86_400;
/** 30 requests an hour per token: one every 2 min, and some room. */
const PAGE_GAP_MS = 125_000;
/** A walk that fails (or a first one without a cache) is tried again after this. */
const RETRY_S = 3_600;
/** More pages than this is a loop, not Belgium. */
const MAX_PAGES = 100;
/** A saved walk is used after a restart for this long. */
const CACHE_MAX_AGE_MS = 7 * 86_400_000;

interface Texts {
  values?: Array<{ lang?: string; value?: string }>;
}

export interface RawPrice {
  priceGroupIndex?: number;
  priceType?: { value?: string };
  value?: number;
  taxIncluded?: boolean;
  taxRate?: number;
  /** A restriction (`fromMinute: 60`: a blocking fee after an hour). */
  timeBasedApplicability?: object;
  [restriction: string]: unknown;
}

export interface RawRate {
  ratePolicy?: { value?: string };
  applicableCurrency?: string[];
  energyPrice?: RawPrice[];
}

interface RawChargingPoint {
  idG?: string;
  currentType?: { value?: string };
  availableChargingPower?: number[];
  connector?: Array<{
    connectorType?: { value?: string };
    externalIdentifier?: Array<{
      identifier?: string;
      typeOfIdentifier?: { extendedValueG?: string };
    }>;
    maxPowerAtSocket?: number;
  }>;
  energyProduct?: Array<{ aegiElectricEnergy?: { energyRate?: RawRate[] } }>;
}

interface RawSite {
  idG?: string;
  brand?: Texts;
  operator?: { afacAnOrganisation?: { name?: Texts } };
  energyDistributor?: { afacAnOrganisation?: { name?: Texts } };
  entrance?: Array<{
    locAreaLocation?: {
      coordinatesForDisplay?: { latitude?: number; longitude?: number };
      locLocationExtensionG?: {
        FacilityLocation?: {
          address?: {
            postcode?: string;
            city?: Texts;
            countryCode?: string;
            addressLine?: Array<{ text?: Texts }>;
          };
        };
      };
    };
  }>;
  energyInfrastructureStation?: Array<{
    refillPoint?: Array<{ aegiElectricChargingPoint?: RawChargingPoint }>;
  }>;
}

export interface EcoMovementPage {
  aegiEnergyInfrastructureTablePublication?: {
    energyInfrastructureTable?: Array<{ energyInfrastructureSite?: RawSite[] }>;
  };
}

const PLUGS: Record<string, PlugType> = {
  iec62196T2: "type2",
  iec62196T2COMBO: "ccs",
  chademo: "chademo",
  iec62196T1: "type1",
  iec62196T1COMBO: "ccs",
};

const clean = (v: unknown, max = 200) =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined;

const text = (t: Texts | undefined) => clean(t?.values?.[0]?.value);

/**
 * The ad-hoc price of a charge point, VAT included, as `parseOcpdbTariffs` reads OCPI
 * tariffs: the prices of one `priceGroupIndex` apply together (an OCPI tariff element), and a
 * group with a restriction (a fee after an hour) is left out; of the others, the first time
 * and session price, and the lowest and highest energy price. A net price without a VAT rate
 * is no price (it would show too low). Pure, unit-tested.
 */
export function datexPrice(rates: RawRate[] | undefined): ChargePrice | undefined {
  const adHoc = (rates ?? []).filter((r) => r.ratePolicy?.value === "adHoc");
  // several ad-hoc rates that disagree: no price
  const found = new Set<string>();
  for (const r of adHoc) {
    const p = ratePrice(r);
    if (!p) return undefined;
    found.add(JSON.stringify(p));
  }
  const [only] = found;
  return found.size === 1 && only ? (JSON.parse(only) as ChargePrice) : undefined;
}

function ratePrice(rate: RawRate): ChargePrice | undefined {
  const [currency] = rate.applicableCurrency ?? [];
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return undefined;
  const prices = rate.energyPrice ?? [];
  const restricted = new Set(
    prices
      .filter((p) =>
        Object.keys(p).some(
          (k) => !["priceGroupIndex", "priceType", "value", "taxIncluded", "taxRate"].includes(k),
        ),
      )
      .map((p) => p.priceGroupIndex ?? 0),
  );
  const energy: number[] = [];
  let minute: number | undefined;
  let session: number | undefined;
  for (const p of prices) {
    if (restricted.has(p.priceGroupIndex ?? 0)) continue;
    if (typeof p.value !== "number" || !Number.isFinite(p.value) || p.value < 0) continue;
    const vat = p.taxIncluded === false ? p.taxRate : 0;
    if (typeof vat !== "number" || !Number.isFinite(vat) || vat < 0 || vat >= 50) return undefined;
    if (p.taxIncluded === false && !vat) return undefined;
    const exact = p.value * (1 + vat / 100);
    const gross = Math.round(exact * 100) / 100;
    const type = p.priceType?.value;
    if (type === "pricePerKWh") energy.push(gross);
    else if (type === "pricePerMinute") {
      // a time fee that rounds to €0.00 (€1 an hour: 0.0167/min) would read as none
      if (exact > 0 && !gross) return undefined;
      minute ??= gross;
    } else if (type === "flatRate") session ??= gross;
  }
  const price: ChargePrice = { currency };
  // a time or session price of 0 says nothing ("€0.00/min"); 0 per kWh is free charging
  if (minute) price.minute = minute;
  if (session) price.session = session;
  if (energy.length) {
    price.kWh = Math.min(...energy);
    const max = Math.max(...energy);
    if (max > price.kWh) price.kWhMax = max;
  }
  return price.kWh === undefined && price.minute === undefined && price.session === undefined
    ? undefined
    : price;
}

/**
 * One page of `/datex2/v1/locations` as locations: per site, its charge points grouped by
 * plug, power and price, each charge point counted once per group (as in the OCPDB feed).
 * Sites outside Belgium or without a plug are left out. Pure, unit-tested.
 */
export function parseEcoMovement(page: EcoMovementPage): FeedLocation[] {
  const out: FeedLocation[] = [];
  for (const table of page.aegiEnergyInfrastructureTablePublication?.energyInfrastructureTable ??
    [])
    for (const site of table.energyInfrastructureSite ?? []) {
      const loc = parseSite(site);
      if (loc) out.push(loc);
    }
  return out;
}

function parseSite(site: RawSite): FeedLocation | undefined {
  const entrance = site.entrance?.[0]?.locAreaLocation;
  const lat = entrance?.coordinatesForDisplay?.latitude;
  const lon = entrance?.coordinatesForDisplay?.longitude;
  if (!site.idG || typeof lat !== "number" || typeof lon !== "number") return undefined;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (!lat && !lon)) return undefined;
  const address = entrance?.locLocationExtensionG?.FacilityLocation?.address;
  if (address?.countryCode && address.countryCode !== "BE") return undefined;
  const indigo = new Set<string>();
  const groups: Array<ChargeConnectors & { key: string }> = [];
  for (const station of site.energyInfrastructureStation ?? [])
    for (const refill of station.refillPoint ?? []) {
      const cp = refill.aegiElectricChargingPoint;
      if (!cp) continue;
      const dc = cp.currentType?.value === "dc";
      const price = datexPrice(
        cp.energyProduct?.flatMap((p) => p.aegiElectricEnergy?.energyRate ?? []),
      );
      const counted = new Set<number>();
      const connectors = cp.connector ?? [];
      // a household socket next to a Type 2 one is no extra place to charge
      const hasPlug = connectors.some((c) => PLUGS[c.connectorType?.value ?? ""]);
      for (const c of connectors) {
        const plug = PLUGS[c.connectorType?.value ?? ""] ?? "other";
        if (plug === "other" && hasPlug) continue;
        // Keep only identifiers that can overlap the Belgian INDIGO inventory.
        if (plug === "type2" && !dc) {
          for (const ref of c.externalIdentifier ?? []) {
            if (
              ref.typeOfIdentifier?.extendedValueG !== "evseId" ||
              typeof ref.identifier !== "string"
            )
              continue;
            const key = evseKey(ref.identifier);
            if (/^BEPKGE[0-9]+$/.test(key)) indigo.add(key);
          }
        }
        const watts = c.maxPowerAtSocket ?? Math.max(0, ...(cp.availableChargingPower ?? []));
        const powerKw = Math.round(watts / 100) / 10;
        const key = `${plug}:${powerKw}:${dc}:${price ? JSON.stringify(price) : ""}`;
        let i = groups.findIndex((g) => g.key === key);
        if (i < 0) {
          const group: ChargeConnectors & { key: string } = { key, plug, powerKw, dc, total: 0 };
          if (price) group.price = price;
          i = groups.push(group) - 1;
        }
        // a charge point with two identical sockets charges one car: it counts once
        if (counted.has(i)) continue;
        counted.add(i);
        (groups[i] as ChargeConnectors).total += 1;
      }
    }
  if (!groups.length) return undefined;
  const loc: FeedLocation = {
    id: `ecomovement:${site.idG}`,
    lngLat: [lon, lat],
    connectors: groups.map(({ key: _key, ...g }) => g),
    // the credit line, "Eco-Movement (CC BY 4.0)", is the clients' for the source
    source: "ecomovement",
  };
  if (indigo.size) loc.evseIds = [...indigo].join(",");
  const operator =
    text(site.operator?.afacAnOrganisation?.name) ??
    text(site.energyDistributor?.afacAnOrganisation?.name);
  if (operator) loc.operator = operator;
  const street = clean(address?.addressLine?.[0]?.text?.values?.[0]?.value);
  // Belgian postcodes have 4 digits; some operators pad them ("07012" for Jemappes)
  const postcode = clean(address?.postcode)?.replace(/^0(\d{4})$/, "$1");
  const place = [postcode, text(address?.city)].filter(Boolean).join(" ");
  const full = [street, place].filter(Boolean).join(", ");
  if (full) loc.address = full;
  // the brand is often the operator and the address ("ENGIE Vianeo - Wetteren , Lindenlaan
  // 59"): a name only when it says more than those
  const name = text(site.brand);
  if (name && name !== operator && !(street && name.toLowerCase().includes(street.toLowerCase())))
    loc.name = name;
  return loc;
}

/** The next page's address from a `Link` header, only on Eco-Movement's own API. */
export function nextPage(link: string | null): string | undefined {
  const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(link ?? "");
  if (!m?.[1]) return undefined;
  try {
    const url = new URL(m[1], ECOMOVEMENT_URL);
    return url.origin === new URL(ECOMOVEMENT_URL).origin ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Walks the pages once a day and hands the whole country to the store; a failed walk keeps
 * the last one. The last good walk is saved (`charging-ecomovement.json`, the parsed
 * locations: ~5 MB instead of ~110 MB of pages), so a restart doesn't walk again.
 */
export class EcoMovementFeed {
  private readonly status = feedOf("ecomovement");
  private readonly store: ChargingStore;
  private readonly token: string;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheDir: string | undefined;
  private readonly gapMs: number;
  /** When the last good walk ended (ms), 0: none yet. */
  private at = 0;
  count = 0;

  constructor(
    store: ChargingStore,
    token: string,
    userAgent: string,
    fetchImpl: typeof fetch = fetch,
    cacheDir?: string,
    gapMs = PAGE_GAP_MS,
  ) {
    this.store = store;
    this.token = token;
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.cacheDir = cacheDir;
    this.gapMs = gapMs;
  }

  private file(): string | undefined {
    return this.cacheDir ? join(this.cacheDir, "charging-ecomovement.json") : undefined;
  }

  loadCached(): boolean {
    const f = this.file();
    if (!f || !existsSync(f)) return false;
    try {
      const mtime = statSync(f).mtime;
      if (Date.now() - mtime.getTime() > CACHE_MAX_AGE_MS) return false;
      const locations = JSON.parse(readFileSync(f, "utf8")) as FeedLocation[];
      if (!Array.isArray(locations) || !locations.length) return false;
      this.publish(PackedLocations.of(locations), mtime.getTime());
      return true;
    } catch {
      return false;
    }
  }

  private publish(locations: PackedLocations, at: number): void {
    this.at = at;
    this.count = locations.added;
    this.store.set("ecomovement", locations, new Date(at));
    this.status.ok(locations.added, { at });
  }

  /** One page; a 429 waits as long as the API says (or a minute) and asks again, twice. */
  private async page(url: string): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchImpl(url, {
        headers: {
          "user-agent": this.userAgent,
          authorization: `Bearer ${this.token}`,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(180_000),
      });
      if (res.status !== 429 || attempt >= 2) return res;
      await res.body?.cancel();
      const after = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 3600) * 1000 : 60_000);
    }
  }

  /** All pages; the store gets them only when the walk is complete. */
  async refresh(): Promise<void> {
    const all = new PackedLocations();
    let url: string | undefined = `${ECOMOVEMENT_URL}?limit=1000`;
    for (let n = 0; url; n++) {
      if (n >= MAX_PAGES) throw new Error(`more than ${MAX_PAGES} pages`);
      if (n) await sleep(this.gapMs);
      const res = await this.page(url);
      if (!res.ok) throw new Error(`page ${n + 1}: HTTP ${res.status}`);
      for (const loc of parseEcoMovement((await res.json()) as EcoMovementPage)) all.add(loc);
      url = nextPage(res.headers.get("link"));
    }
    if (!all.added) throw new Error("no locations parsed");
    all.seal();
    const at = Date.now();
    this.publish(all, at);
    this.save(all, at);
  }

  private save(locations: PackedLocations, at: number): void {
    const f = this.file();
    if (!f) return;
    // the cache is a convenience: a read-only or full disk mustn't cost the fresh data
    try {
      const texts = Array.from(locations.order, (row) => {
        const text = locations.json(row);
        const ids = locations.evseIdsOf(row);
        return ids ? JSON.stringify({ ...JSON.parse(text), evseIds: ids.join(",") }) : text;
      });
      writeFileSync(`${f}.part`, `[${texts.join(",")}]`);
      utimesSync(`${f}.part`, new Date(at), new Date(at));
      renameSync(`${f}.part`, f);
    } catch {
      // keep going without it
    }
  }

  feeds() {
    return [this.status];
  }

  start(): void {
    const log = (msg: string) =>
      console.log(`${new Date().toISOString()} charging ecomovement: ${msg}`);
    if (this.loadCached()) log(`${this.count} sites from cache`);
    const run = (): void => {
      this.status
        .watch(() => this.refresh())
        .then(() => {
          log(`${this.count} sites`);
          setTimeout(run, EVERY_S * 1000).unref();
        })
        .catch((err: unknown) => {
          console.warn(`${new Date().toISOString()} charging ecomovement failed: ${String(err)}`);
          setTimeout(run, RETRY_S * 1000).unref();
        });
    };
    // a saved walk younger than a day: the next one when it is due, not at each restart
    const due = this.at ? Math.max(0, this.at + EVERY_S * 1000 - Date.now()) : 0;
    setTimeout(run, due).unref();
  }
}
