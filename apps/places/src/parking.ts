import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ParkingResponse, ParkingSite, ParkingTypical } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { REGION_TIME_ZONE } from "@openwebmap/shared/week";
import { zoneAt } from "@openwebmap/shared/zone-at";
import { feedOf, VDL_DATASET } from "./feeds.ts";
import type { OccupancyHistory } from "./occupancy-history.ts";
import { cities } from "./parking/cities.ts";
import { fintraffic, utrecht } from "./parking/directories.ts";
import { ParkingPoll } from "./parking/poll.ts";

/**
 * Live free spaces in car parks. Smaller public feeds are in parking/cities.ts and parking/directories.ts.
 * - Germany: MobiData BW's ParkAPI (Baden-Württemberg and some other cities, Datenlizenz
 *   Deutschland – Namensnennung 2.0), one paged list, polled every 5 minutes.
 * - Netherlands: RDW's open parking data (SPDP, CC0): ~300 facilities publish open live
 *   counts, each at its own URL (~220 more need an account). Their locations are loaded once a day; the counts for the
 *   area someone looks at (at most every 5 minutes per facility) and, for the usual charts,
 *   all of them every 15 minutes.
 * - Belgium: Ghent's 15 city car parks (data.stad.gent, Modellicentie Gratis Hergebruik:
 *   name Mobiliteitsbedrijf Gent), one small list, polled every 5 minutes.
 * - Luxembourg City: Ville de Luxembourg (CC BY 4.0), one list every 5 minutes.
 */

const MOBIDATA = "https://api.mobidata-bw.de/park-api/api/public/v3/parking-sites";
const MOBIDATA_SOURCES = "https://api.mobidata-bw.de/park-api/api/public/v3/sources";
const RDW = "https://npropendata.rdw.nl/parkingdata/v2/";
const GENT =
  "https://data.stad.gent/api/explore/v2.1/catalog/datasets/bezetting-parkeergarages-real-time/records?limit=100";
const VDL = "https://feed.vdl.lu/circulation/parking/feed.json";
/**
 * Pages of 1000 sites read from MobiData BW per refresh. The list had ~27,500 car sites on 28
 * pages in December 2026; the ceiling only guards against a list that never ends.
 */
export const MOBIDATA_MAX_PAGES = 100;
const LIVE_TTL_MS = 5 * 60_000;
const PARALLEL = 4;
/** Facilities whose live count one request may fetch (a city view has a few dozen). */
const MAX_LIVE_PER_REQUEST = 40;

interface MobiDataSite {
  id: number;
  name?: string;
  lat?: number;
  lon?: number;
  capacity?: number;
  has_realtime_data?: boolean;
  realtime_free_capacity?: number;
  realtime_data_updated_at?: string;
  realtime_opening_status?: string;
  public_url?: string;
  purpose?: string;
  source_id?: number;
}

interface MobiDataSource {
  id: number;
  uid?: string;
  attribution_license?: string | null;
  /** Whom the licence asks to name ("Stadt Freiburg"). */
  attribution_contributor?: string | null;
}

/** Licences we may republish under (with attribution): Datenlizenz Deutschland, CC BY, CC0. */
const OPEN_LICENCE =
  /datenlizenz deutschland|dl-de\/(by|zero)|cc[ -]?by|creative commons namensnennung|cc ?0/i;

/**
 * ParkAPI aggregates 71 publishers; 50 of them state no licence (e.g. "pbw", "apcoa"). Only
 * sites of publishers with an open licence are used.
 */
export function openSources(sources: MobiDataSource[]): Set<number> {
  return new Set(
    sources
      .filter((s) => {
        const licence = s.attribution_license ?? "";
        return OPEN_LICENCE.test(licence) && !NOT_FREE.test(licence);
      })
      .map((s) => s.id),
  );
}

/** Variants that would match the pattern above but aren't free to reuse here. */
const NOT_FREE = /\b(nc|nd)\b|-n[cd]\b|non-?commercial|nicht.?kommerziell|keine bearbeitung/i;

/**
 * The same car park reported twice (MobiData BW aggregates several publishers: "Parkgarage
 * Landesbibliothek" as sites 402 and 41798): same capacity within 100 m. The one with live
 * counts is kept.
 */
export function dedupeSites(sites: ParkingSite[]): ParkingSite[] {
  const ordered = [...sites].sort(
    (a, b) => Number(b.free !== undefined) - Number(a.free !== undefined),
  );
  const kept: ParkingSite[] = [];
  for (const site of ordered) {
    const twin = kept.find(
      (k) =>
        k.capacity !== undefined &&
        k.capacity === site.capacity &&
        distanceM(k.lngLat, site.lngLat) <= 100,
    );
    if (!twin) kept.push(site);
  }
  return kept;
}

export function parseMobiData(items: MobiDataSite[]): ParkingSite[] {
  const out: ParkingSite[] = [];
  for (const s of items) {
    if (!s.has_realtime_data || s.lat === undefined || s.lon === undefined) continue;
    if (s.purpose && s.purpose !== "CAR") continue;
    const site: ParkingSite = {
      id: `mobidata-bw:${s.id}`,
      name: s.name?.trim() || "Parking",
      lngLat: [s.lon, s.lat],
      source: "mobidata-bw",
    };
    if (s.capacity !== undefined) site.capacity = s.capacity;
    if (s.realtime_free_capacity !== undefined) site.free = s.realtime_free_capacity;
    if (s.realtime_data_updated_at) site.updated = s.realtime_data_updated_at;
    if (s.realtime_opening_status === "CLOSED") site.open = false;
    if (s.public_url?.startsWith("https://")) site.url = s.public_url;
    out.push(site);
  }
  return out;
}

interface GentGarage {
  name?: string;
  lastupdate?: string;
  totalcapacity?: number;
  availablecapacity?: number;
  isopennow?: number;
  temporaryclosed?: number;
  /** The car park's page (stad.gent, the railway's, Indigo's): its only stable id. */
  id?: string;
  urllinkaddress?: string;
  location?: { lon?: number; lat?: number };
}

export function parseGent(items: GentGarage[]): ParkingSite[] {
  const out: ParkingSite[] = [];
  for (const g of items) {
    // the page's last path segment ("…/parking-sint-michiels#…" → parking-sint-michiels)
    const slug = g.id?.split(/[?#]/)[0]?.split("/").filter(Boolean).pop() ?? "";
    const { lon, lat } = g.location ?? {};
    const id = `gent:${slug}`;
    if (!/^[\w.-]{1,80}$/.test(slug) || lon === undefined || lat === undefined) continue;
    if (out.some((s) => s.id === id)) continue;
    const site: ParkingSite = {
      id,
      name: g.name?.trim() || "Parking",
      lngLat: [lon, lat],
      source: "gent",
    };
    if (g.totalcapacity) site.capacity = g.totalcapacity;
    if (g.availablecapacity !== undefined) site.free = Math.max(0, g.availablecapacity);
    const updated = Date.parse(g.lastupdate ?? "");
    if (Number.isFinite(updated)) site.updated = new Date(updated).toISOString();
    if (g.isopennow === 0 || g.temporaryclosed === 1) site.open = false;
    if (g.urllinkaddress?.startsWith("https://")) site.url = g.urllinkaddress;
    out.push(site);
  }
  return out;
}

interface LuxembourgParking {
  last_build_date?: string;
  parking?: Record<
    string,
    {
      id: number;
      titre: string;
      total: number;
      actuel: number;
      ouvert: boolean;
      complet: boolean;
      panne: boolean;
      localisation?: { latitude: number; longitude: number };
    }
  >;
}

/** The city dates the whole list. A faulty counter (panne) also reports zero free and full. */
export function parseLuxembourg(data: LuxembourgParking): ParkingSite[] {
  const at = Date.parse(data.last_build_date ?? "");
  if (!Number.isFinite(at)) return [];
  const updated = new Date(at).toISOString();
  const out: ParkingSite[] = [];
  for (const [key, p] of Object.entries(data.parking ?? {})) {
    if (p?.panne !== false || !p.localisation) continue;
    const { latitude, longitude } = p.localisation;
    if (
      !Number.isSafeInteger(p.id) ||
      p.id <= 0 ||
      String(p.id) !== key ||
      typeof p.titre !== "string" ||
      !p.titre.trim() ||
      !Number.isFinite(latitude) ||
      // City garages and the surrounding park-and-ride sites, including the airport.
      latitude < 49.5 ||
      latitude > 49.7 ||
      !Number.isFinite(longitude) ||
      longitude < 6 ||
      longitude > 6.3 ||
      !Number.isSafeInteger(p.total) ||
      p.total <= 0 ||
      !Number.isSafeInteger(p.actuel) ||
      p.actuel < 0 ||
      p.actuel > p.total ||
      typeof p.ouvert !== "boolean" ||
      typeof p.complet !== "boolean"
    )
      continue;
    out.push({
      id: `vdl:${p.id}`,
      source: "vdl",
      // Older apps also show the publisher, even without a name for the new source.
      publisher: "Ville de Luxembourg (CC BY 4.0), modified",
      url: VDL_DATASET,
      name: p.titre.trim(),
      lngLat: [longitude, latitude],
      capacity: p.total,
      free: p.actuel,
      open: p.ouvert,
      full: p.complet,
      updated,
    });
  }
  return out;
}

interface RdwStatic {
  parkingFacilityInformation?: {
    name?: string;
    accessPoints?: Array<{
      isVehicleEntrance?: boolean;
      accessPointLocation?: Array<{ latitude?: number; longitude?: number }>;
    }>;
    specifications?: Array<{ capacity?: number; chargingPointCapacity?: number }>;
  };
}

/** A facility's place: its first vehicle entrance (or any access point). */
export function parseRdwStatic(
  id: string,
  json: RdwStatic,
): (ParkingSite & { live: string }) | undefined {
  const info = json.parkingFacilityInformation;
  const points = info?.accessPoints ?? [];
  const entrance = points.find((p) => p.isVehicleEntrance) ?? points[0];
  const at = entrance?.accessPointLocation?.[0];
  if (at?.latitude === undefined || at.longitude === undefined) return undefined;
  const site: ParkingSite & { live: string } = {
    id: `rdw:${id}`,
    name: info?.name?.trim() || "Parking",
    lngLat: [at.longitude, at.latitude],
    source: "rdw",
    live: `${RDW}dynamic/${id}`,
  };
  const capacity = info?.specifications?.find((s) => s.capacity)?.capacity;
  if (capacity) site.capacity = capacity;
  return site;
}

interface RdwDynamic {
  parkingFacilityDynamicInformation?: {
    facilityActualStatus?: {
      open?: boolean;
      full?: boolean;
      parkingCapacity?: number;
      vacantSpaces?: number;
      lastUpdated?: number;
    };
  };
}

export function applyRdwDynamic(site: ParkingSite, json: RdwDynamic): ParkingSite {
  const status = json.parkingFacilityDynamicInformation?.facilityActualStatus;
  if (!status) return site;
  const next: ParkingSite = { ...site };
  if (status.parkingCapacity) next.capacity = status.parkingCapacity;
  if (status.vacantSpaces !== undefined) next.free = Math.max(0, status.vacantSpaces);
  if (status.open !== undefined) next.open = status.open;
  if (status.full) next.full = true;
  if (status.lastUpdated) next.updated = new Date(status.lastUpdated * 1000).toISOString();
  return next;
}

/** How long a facility's last count stands in when its live feed fails. */
const KEEP_FAILED_MS = 30 * 60_000;
/** A count the operator reported longer ago than this isn't "free now". */
const STALE_COUNT_MS = 2 * 3600_000;

/** The site without its live numbers when the operator's own report is old. */
export function withoutStale(site: ParkingSite, now = Date.now()): ParkingSite {
  const at = Date.parse(site.updated ?? "");
  if (!Number.isFinite(at) || now - at <= STALE_COUNT_MS) return site;
  const { free: _free, full: _full, ...rest } = site;
  return rest;
}

/** The newest of the operators' own reports (ms). */
const newestReport = (sites: ParkingSite[]) =>
  sites.reduce((max, s) => Math.max(max, Date.parse(s.updated ?? "") || 0), 0) || undefined;

export class ParkingStore {
  readonly polls = [...cities, fintraffic(), utrecht()].map((source) => new ParkingPoll(source));
  private readonly status = {
    de: feedOf("mobidata-bw"),
    nl: feedOf("rdw"),
    counts: feedOf("rdw-live"),
    gent: feedOf("gent"),
    vdl: feedOf("vdl"),
  };
  private countsNl = false;
  private de: ParkingSite[] = [];
  private nl: Array<ParkingSite & { live: string }> = [];
  private gent: ParkingSite[] = [];
  private vdl: ParkingSite[] = [];
  private counting = false;
  private readonly live = new Map<string, { at: number; okAt: number; site: ParkingSite }>();
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheDir: string | undefined;

  private readonly history: OccupancyHistory | undefined;

  constructor(
    userAgent: string,
    fetchImpl: typeof fetch = fetch,
    cacheDir?: string,
    history?: OccupancyHistory,
  ) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.cacheDir = cacheDir;
    this.history = history;
  }

  private async json<T>(url: string, timeoutMs = 20_000): Promise<T> {
    const res = await this.fetchImpl(url, {
      headers: { "user-agent": this.userAgent, accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  /** `cut`: the list went on past `MOBIDATA_MAX_PAGES`, its rest is missing. */
  async refreshGermany(): Promise<{ cut: boolean }> {
    const sources: { items?: MobiDataSource[] } = await this.json(MOBIDATA_SOURCES);
    const open = openSources(sources.items ?? []);
    // CC BY and DL-DE ask to name the publisher, per site
    const publisher = new Map(
      (sources.items ?? []).map((s) => [s.id, s.attribution_contributor?.trim() || s.uid || ""]),
    );
    // each page is parsed as it arrives: the raw sites of all 28 pages took ~30 MB, for ~60
    const sites: ParkingSite[] = [];
    let start: number | undefined;
    let page = 0;
    for (; page < MOBIDATA_MAX_PAGES; page++) {
      const url = `${MOBIDATA}?purpose=CAR&limit=1000${start !== undefined ? `&start=${start}` : ""}`;
      const data: { items?: MobiDataSite[]; next_id?: number } = await this.json(url);
      for (const raw of data.items ?? []) {
        if (raw.source_id === undefined || !open.has(raw.source_id)) continue;
        const by = publisher.get(raw.source_id);
        for (const site of parseMobiData([raw]))
          sites.push(by ? { ...site, publisher: by.slice(0, 120) } : site);
      }
      // next_path is relative to the API's root, not to /park-api: page by next_id
      if (data.next_id === undefined || data.next_id === null || !data.items?.length) break;
      start = data.next_id;
    }
    this.de = dedupeSites(sites);
    const now = Date.now();
    this.history?.record(
      this.de.map((s) => withoutStale(s, now)),
      now,
    );
    if (sites.length) this.status.de.ok(this.de.length, { dataAt: newestReport(this.de) });
    else this.status.de.fail("no car parks with live counts");
    // the loop only runs out (no break) while the list still has a next page
    return { cut: page === MOBIDATA_MAX_PAGES };
  }

  async refreshGhent(): Promise<void> {
    const data: { results?: GentGarage[] } = await this.json(GENT);
    const sites = parseGent(data.results ?? []);
    if (!sites.length) throw new Error("gent: no car parks");
    this.gent = sites;
    this.status.gent.ok(sites.length, { dataAt: newestReport(sites) });
    const now = Date.now();
    this.history?.record(
      sites.map((s) => withoutStale(s, now)),
      now,
    );
  }

  async refreshLuxembourg(): Promise<void> {
    const data = await this.json<LuxembourgParking>(VDL);
    const sites = parseLuxembourg(data);
    const at = newestReport(sites);
    const age = Date.now() - (at ?? 0);
    if (!at || age < -LIVE_TTL_MS || age > STALE_COUNT_MS)
      throw new Error("vdl: no current counts");
    // All counters share one timestamp. Don't teach the chart the same bulletin
    // again in another hour if publication stalls.
    const previous = newestReport(this.vdl) ?? 0;
    if (at < previous) throw new Error("vdl: older bulletin");
    this.vdl = sites;
    this.status.vdl.ok(sites.length, { dataAt: at });
    if (at > previous) this.history?.record(sites, at);
  }

  /** Locations of the Dutch facilities with live counts (index + one static file each). */
  async refreshNetherlands(): Promise<void> {
    const index: {
      ParkingFacilities?: Array<{
        identifier: string;
        dynamicDataUrl?: string;
        staticDataUrl: string;
        /** Its live count needs an account (HTTP 401): ~220 of ~550. */
        limitedAccess?: boolean;
      }>;
    } = await this.json(RDW, 60_000);
    const live = (index.ParkingFacilities ?? []).filter(
      (f) => f.dynamicDataUrl && !f.limitedAccess,
    );
    const sites: Array<ParkingSite & { live: string }> = [];
    let next = 0;
    const worker = async () => {
      while (next < live.length) {
        const f = live[next++];
        if (!f) break;
        const site = await this.json<RdwStatic>(f.staticDataUrl)
          .then((s) => parseRdwStatic(f.identifier, s))
          .catch(() => undefined);
        if (site) sites.push(site);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    if (!sites.length) throw new Error("rdw: no facilities");
    this.nl = sites;
    this.status.nl.ok(sites.length);
    if (this.cacheDir) {
      const file = join(this.cacheDir, "parking-rdw.json");
      writeFileSync(`${file}.part`, JSON.stringify(sites));
      renameSync(`${file}.part`, file);
    }
  }

  /**
   * A Dutch facility's current count: cached 5 minutes (`fresh`: fetched now), the last good
   * one kept a while.
   */
  private async liveSite(f: ParkingSite & { live: string }, fresh = false): Promise<ParkingSite> {
    const hit = this.live.get(f.id);
    if (!fresh && hit && Date.now() - hit.at < LIVE_TTL_MS) return hit.site;
    const { live: _live, ...site } = f;
    const now = Date.now();
    const counted = await this.json<RdwDynamic>(f.live, 10_000)
      .then((d) => applyRdwDynamic(site, d))
      .catch(() => undefined);
    // a failed refresh keeps the last count a while, not for ever (an outage must not
    // look live): up to 30 min after the last successful one
    const okAt = counted ? now : (hit?.okAt ?? 0);
    const updated = counted ?? (hit && now - okAt < KEEP_FAILED_MS ? hit.site : site);
    this.live.set(f.id, { at: now, okAt, site: updated });
    return updated;
  }

  private async liveSites(facilities: Array<ParkingSite & { live: string }>) {
    let next = 0;
    const current: ParkingSite[] = [];
    const worker = async () => {
      while (next < facilities.length) {
        const f = facilities[next++];
        if (f) current.push(await this.liveSite(f));
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    return current;
  }

  async inBbox(
    w: number,
    s: number,
    e: number,
    n: number,
    cachedOnly = false,
  ): Promise<ParkingResponse> {
    const inside = (p: ParkingSite) =>
      p.lngLat[0] >= w && p.lngLat[0] <= e && p.lngLat[1] >= s && p.lngLat[1] <= n;
    const dutch = this.nl.filter(inside);
    const current = cachedOnly
      ? dutch.map(({ live: _live, ...site }) => {
          const hit = this.live.get(site.id);
          return hit && Date.now() - hit.okAt < KEEP_FAILED_MS ? hit.site : site;
        })
      : await this.liveSites(dutch.slice(0, MAX_LIVE_PER_REQUEST));
    const now = Date.now();
    const polled = [...this.de, ...this.gent, ...this.vdl].filter(inside);
    // Both apps show the city's credit with the count. Don't list a Luxembourg garage
    // from an expired bulletin on its own, without that credit.
    const sites = [...polled, ...current].map((s) => withoutStale(s, now));
    for (const poll of this.polls) {
      for (const { site, expires } of poll.current) {
        if (expires <= now || !inside(site)) continue;
        // A national directory may pick up a local counter under a different id.
        if (poll.source.country === "NL" || poll.source.country === "DE") {
          const twin = sites.findIndex(
            (other) =>
              other.source !== "city" &&
              distanceM(site.lngLat, other.lngLat) <= 100 &&
              (other.capacity === site.capacity ||
                other.name.toLowerCase() === site.name.toLowerCase()),
          );
          if (twin !== -1) {
            if (sites[twin]?.free === undefined) sites[twin] = site;
            continue;
          }
        }
        sites.push(site);
      }
    }
    return { sites: sites.filter((s) => s.source !== "vdl" || s.free !== undefined) };
  }

  /** How full a car park usually is, from the counts recorded so far. */
  typical(id: string): ParkingTypical | undefined {
    if (!this.history) return undefined;
    // City ids are city:<feed>.<local id>. The local part can itself contain dots.
    const site = id.startsWith("city:")
      ? this.polls
          .find((p) => id.startsWith(`city:${p.source.id}.`))
          ?.current.find((c) => c.site.id === id)?.site
      : (this.de.find((s) => s.id === id) ??
        this.gent.find((s) => s.id === id) ??
        this.vdl.find((s) => s.id === id) ??
        this.nl.find((s) => s.id === id));
    // (a car park the feeds have dropped is only asked for from an old card)
    return this.history.typical(id, site ? zoneAt(site.lngLat) : REGION_TIME_ZONE);
  }

  /**
   * Counts every Dutch facility once for the history. Only these counts are learnt from, not
   * the ones fetched because someone looks: the usual chart mustn't show when people looked.
   * ~300 small files, 2 at a time.
   */
  async countNetherlands(): Promise<void> {
    // a slow RDW (10 s timeouts) can take longer than the 15 minutes between runs
    if (this.counting) return;
    this.counting = true;
    let next = 0;
    const counted: ParkingSite[] = [];
    const worker = async () => {
      while (next < this.nl.length) {
        const f = this.nl[next++];
        if (!f) continue;
        // its own count, not one a view fetched minutes ago, and not one kept after a failure
        const before = Date.now();
        const site = await this.liveSite(f, true);
        if ((this.live.get(f.id)?.okAt ?? 0) < before) continue;
        counted.push(site);
        this.history?.record([withoutStale(site)]);
      }
    };
    await Promise.all(Array.from({ length: 2 }, worker)).finally(() => {
      this.counting = false;
    });
    if (!this.nl.length) return;
    // a few facilities are always down
    if (counted.length * 2 >= this.nl.length)
      this.status.counts.ok(counted.length, { dataAt: newestReport(counted) });
    else this.status.counts.fail(`${counted.length} of ${this.nl.length} facilities answered`);
  }

  feeds() {
    const { counts, ...lists } = this.status;
    return [
      ...Object.values(lists),
      ...(this.countsNl ? [counts] : []),
      ...this.polls.map((p) => p.feed),
    ];
  }

  /** `countNl`: count all Dutch facilities every 15 minutes for the history. */
  start(log: (msg: string) => void, options: { countNl?: boolean } = {}): void {
    if (this.cacheDir) {
      const file = join(this.cacheDir, "parking-rdw.json");
      if (existsSync(file))
        try {
          this.nl = JSON.parse(readFileSync(file, "utf8")) as typeof this.nl;
          this.status.nl.ok(this.nl.length, { at: statSync(file).mtimeMs });
        } catch {
          // a broken cache is refetched below
        }
    }
    const de = () =>
      this.status.de
        .watch(() => this.refreshGermany())
        .then(({ cut }) => {
          log(`parking mobidata-bw: ${this.de.length} car parks with live counts`);
          if (cut)
            log(
              `parking mobidata-bw: the list goes on past ${MOBIDATA_MAX_PAGES} pages, the rest is left out: raise MOBIDATA_MAX_PAGES`,
            );
        })
        .catch((err: unknown) => log(`parking mobidata-bw failed: ${String(err)}`));
    const nl = () =>
      this.status.nl
        .watch(() => this.refreshNetherlands())
        .then(() => log(`parking rdw: ${this.nl.length} facilities with live counts`))
        .catch((err: unknown) => log(`parking rdw failed: ${String(err)}`));
    const pollCity = (city: "gent" | "vdl", refresh: () => Promise<void>) => {
      const poll = () =>
        this.status[city]
          .watch(refresh)
          .then(() => log(`parking ${city}: ${this[city].length} car parks with live counts`))
          .catch((err: unknown) => log(`parking ${city} failed: ${String(err)}`));
      void poll();
      setInterval(poll, 5 * 60_000).unref();
    };
    for (const poll of this.polls) {
      const refresh = () =>
        poll
          .refresh(this.fetchImpl, this.userAgent, this.history)
          .catch((err: unknown) => log(`parking ${poll.source.id} failed: ${String(err)}`));
      void refresh();
      setInterval(refresh, poll.feed.status.pollIntervalS * 1000).unref();
    }
    void de();
    void nl();
    pollCity("gent", () => this.refreshGhent());
    pollCity("vdl", () => this.refreshLuxembourg());
    setInterval(de, 5 * 60_000).unref();
    setInterval(nl, 24 * 3600_000).unref();
    this.countsNl = options.countNl ?? false;
    if (options.countNl)
      setInterval(
        () =>
          this.countNetherlands().catch((err: unknown) =>
            log(`parking rdw counts failed: ${String(err)}`),
          ),
        15 * 60_000,
      ).unref();
  }
}
