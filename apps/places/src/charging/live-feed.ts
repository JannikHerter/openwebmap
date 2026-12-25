import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  renameSync,
  statSync,
  utimesSync,
} from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createInflateRaw } from "node:zlib";
import type { ChargeLocation } from "@openwebmap/shared";
import { type Feed, feedOf, type PlacesFeedId } from "../feeds.ts";
import { firstEntry } from "../weather/mosmix.ts";
import { inTurn } from "./in-turn.ts";
import { IrveStateParser, IrveStationParser } from "./irve.ts";
import { applyStates, type PointState, timeOf } from "./live-states.ts";
import type { OcpdbSite } from "./ocpdb.ts";
import { OcpdbSites } from "./ocpdb-sites.ts";
import {
  digitrafficLocation,
  type OcpiConnector,
  type OcpiEvse,
  type OcpiLocation,
  type OcpiTariff,
  ocpiPrice,
  ocpiStates,
  ocpiStation,
  onlyPrice,
  type Prices,
  snakeKeys,
} from "./ocpi.ts";
import { evseKey, JsonArrayItems, type PieceParser } from "./parse.ts";
import { type OnStation, SiteCollector } from "./site-collector.ts";
import { type ChargingStore, readInPieces } from "./store.ts";

/**
 * The countries that publish all operators' charge points in one place and their states in
 * another: France, Finland, Lithuania, Ireland, Greece and Switzerland
 * (docs/data-sources/charging.md). Sites are read a few times a day, states every few minutes, and
 * only while the country is on our map.
 */

/** Downloads a file into a parser, piece by piece, and returns the answer's headers. */
export type Load = (url: string, parser: PieceParser) => Promise<Headers>;

/** The sources that have lines of their own for sites and states in `/v1/sources` (../feeds.ts). */
type LiveSource = {
  [S in ChargeLocation["source"] & PlacesFeedId]: `${S}-live` extends PlacesFeedId ? S : never;
}[ChargeLocation["source"] & PlacesFeedId];

export interface LiveFeedSpec {
  source: LiveSource;
  /** ISO code, lower case. */
  country: string;
  /** Neighbours the feed has too. */
  also?: string[];
  sitesEveryS: number;
  statesEveryS: number;
  sites: (load: Load, onStation: OnStation) => Promise<void>;
  /** All states; those that came in since `since` (ms, 0: all) from a feed that has `changesOnly`. */
  states: (load: Load, onState: (state: PointState) => void, since: number) => Promise<void>;
  changesOnly?: boolean;
}

/** The items of a JSON file's array, one by one. */
const items = <T>(key: string, onItem: (item: T) => void) =>
  new JsonArrayItems(key, (text) => onItem(JSON.parse(text) as T));

const IRVE = "https://proxy.transport.data.gouv.fr/resource";
const DIGITRAFFIC = "https://afir.digitraffic.fi/api/charging-network/v1";
const LT = "https://ev.vialietuva.lt/ocpi/2.3.0";
const GREECE = "https://electrokinisi.yme.gov.gr/public/static_files/GR.IDRO";
const DXP = "https://dxp.tii.ie/ocpi";

const byEvseId = (e: OcpiEvse) => evseKey(e.evse_id ?? "");
/** Lithuania: 105 EVSE ids belong to two charge points; an operator's `uid` is unique. */
const ltId = (loc: OcpiLocation) => (e: OcpiEvse) => `${loc.party_id}:${e.uid}`;

/** What Via Lietuva gives per page at most (asked for more, it gives this many). */
const LT_PAGE = 1000;

/**
 * Lithuania's locations with their states. The pages are cut before the ones not public are taken
 * out: one of 1000 can have 131, and only the total says which is the last.
 */
async function eachLithuanian(load: Load, onLocation: (loc: OcpiLocation) => void) {
  for (let offset = 0, total = 1; offset < total; offset += LT_PAGE) {
    const headers = await load(
      `${LT}/locations?limit=${LT_PAGE}&offset=${offset}`,
      items("data", onLocation),
    );
    total = Number(headers.get("x-total-count"));
    if (!(total > 0 && total < 100_000)) throw new Error(`x-total-count: ${total}`);
  }
}

interface DxpOperator {
  idro_id?: string;
  trading_name?: string;
  locations?: OcpiLocation[];
  tariffs?: OcpiTariff[];
}

const BFE = "https://api.emobility-prod.prometheon.bfe.admin.ch/ocpi";
const bfeOwner = (o: { country_code?: string; party_id?: string }) =>
  `${o.country_code}*${o.party_id}`;

/** All of the SFOE's locations or tariffs. A page may have fewer than it was asked for. */
async function eachSwiss<T>(load: Load, what: string, onItem: (item: T) => void): Promise<void> {
  for (let offset = 0, total = 1; offset < total; ) {
    let count = 0;
    const headers = await load(
      `${BFE}/${what}?limit=1000&offset=${offset}`,
      items<T>("data", (item) => {
        count++;
        onItem(item);
      }),
    );
    total = Number(headers.get("x-total-count"));
    if (!(total > 0 && total < 1_000_000)) throw new Error(`${what}, x-total-count: ${total}`);
    if (!count) throw new Error(`${what}: nothing from ${offset} on, of ${total}`);
    offset += count;
  }
}

interface SwissState {
  country_code?: string;
  party_id?: string;
  location_id?: string;
  evse_uid?: string;
  status?: string;
  last_updated?: string;
}

/** The most states an answer has. It doesn't say that there are more. */
const BFE_STATES = 5000;
/** Enough for all states (18,600 charge points) if the SFOE should give only 500 at a time. */
const BFE_PAGES = 60;
/** How far back all states are asked for: older ones only say "out of order". */
const BFE_BACK_MS = 60 * 86_400_000;

/**
 * The states that reached the SFOE since a time, oldest first. Its time of arrival isn't in the
 * answer, only the operator's, and some are late or have a wrong clock: the next page begins a
 * minute before the median of the last hundred. It goes on until a page brings nothing new: a short
 * page can also mean that the SFOE gives fewer at a time now.
 */
async function swissStates(load: Load, onState: (state: PointState) => void, since: number) {
  let from = since ? since - 2 * 60_000 : Date.now() - BFE_BACK_MS;
  const seen = new Map<string, number>();
  for (let page = 0; page < BFE_PAGES; page++) {
    const times: number[] = [];
    let news = false;
    await load(
      `${BFE}/status?limit=${BFE_STATES}&date_from=${new Date(from).toISOString()}`,
      items<SwissState>("data", (s) => {
        const at = timeOf(s.last_updated, "UTC");
        times.push(at);
        const owner = bfeOwner(s);
        const id = `${owner}:${s.location_id}/${s.evse_uid}`;
        if (seen.get(id) !== at) news = true;
        seen.set(id, at);
        onState({ id, status: s.status, at, owner });
      }),
    );
    const full = times.length >= BFE_STATES;
    if (!news && !full) return;
    const last = times.slice(-101).filter(Number.isFinite);
    const next = (last.sort((a, b) => a - b)[last.length >> 1] ?? 0) - 60_000;
    // (a few states from the last minutes: there is nothing behind them)
    if (next <= from && !full) return;
    if (next <= from || !news)
      throw new Error(`states: no way on from ${new Date(from).toISOString()}`);
    from = next;
  }
  throw new Error(`states: no end after ${BFE_PAGES} pages`);
}

/**
 * A tariff's price, none when the tariff was written within a day: some follow the power market, and we
 * read them every six hours. In Lithuania 15 of 914 (Stuart Energy) had another price 22 minutes later, in
 * Finland 4 of the 58 that one operator (NES) writes at every full hour.
 */
function settledPrice(tariff: OcpiTariff, written: string | undefined, zone: string) {
  const price = ocpiPrice(tariff);
  const settled = Date.now() - timeOf(written, zone) > 86_400_000;
  return price && !settled ? null : price;
}

/** In the order they are asked for after a start: France's 133 MB hold up those behind it. */
export const LIVE_FEEDS: LiveFeedSpec[] = [
  {
    source: "bfe",
    country: "ch",
    also: ["li"],
    sitesEveryS: 6 * 3600,
    statesEveryS: 120,
    changesOnly: true,
    async sites(load, onStation) {
      const prices = new Map() as Prices;
      const adHoc = new Set<string>();
      type Tariff = OcpiTariff & {
        country_code?: string;
        party_id?: string;
        last_updated?: string;
      };
      await eachSwiss<Tariff>(load, "tariffs", (tariff) => {
        const price = settledPrice(tariff, tariff.last_updated, "UTC");
        if (price === undefined) return;
        const key = `${bfeOwner(tariff)}/${tariff.id}`;
        prices.set(key, price);
        if (tariff.type) adHoc.add(key);
      });
      await eachSwiss<OcpiLocation>(load, "locations", (loc) => {
        const owner = bfeOwner(loc);
        // a tariff that says it is the ad-hoc one counts before those that don't say what they are
        for (const e of loc.evses ?? [])
          for (const c of e.connectors ?? []) {
            const said = c.tariff_ids?.filter((id) => adHoc.has(`${owner}/${id}`));
            if (said?.length) c.tariff_ids = said;
          }
        // "JOYA (swisscharge)" is the operator of EWZ's and IWB's chargers too
        const operator = loc.suboperator?.name ? loc.suboperator : (loc.operator ?? null);
        const station = ocpiStation(
          { ...loc, operator },
          (e) => `${owner}:${loc.id}/${e.uid}`,
          pricesOf(prices, owner),
        );
        // the ids as before the API (2026-12): the operator's code and the position
        if (station) onStation({ ...station, owner });
      });
    },
    // what /locations says about the states is days old
    states: swissStates,
  },
  {
    source: "irve",
    country: "fr",
    // written once a night
    sitesEveryS: 86_400,
    statesEveryS: 300,
    async sites(load, onStation) {
      await load(`${IRVE}/consolidation-transport-irve-statique`, new IrveStationParser(onStation));
    },
    async states(load, onState) {
      await load(`${IRVE}/consolidation-nationale-irve-dynamique`, new IrveStateParser(onState));
    },
  },
  {
    source: "fintraffic",
    country: "fi",
    sitesEveryS: 6 * 3600,
    statesEveryS: 300,
    async sites(load, onStation) {
      const prices = new Map() as Prices;
      await load(
        `${DIGITRAFFIC}/tariffs/all`,
        items<{ countryCode?: string; partyId?: string; lastUpdated?: string }>(
          "tariffs",
          (raw) => {
            const tariff = snakeKeys(raw) as OcpiTariff;
            const price = settledPrice(tariff, raw.lastUpdated, "UTC");
            if (price !== undefined)
              prices.set(`${raw.countryCode}*${raw.partyId}/${tariff.id}`, price);
          },
        ),
      );
      await load(
        `${DIGITRAFFIC}/locations/all`,
        items<Parameters<typeof digitrafficLocation>[0]>("features", (f) => {
          const loc = digitrafficLocation(f);
          const station = ocpiStation(loc, byEvseId, pricesOf(prices, loc.party_id));
          if (station) onStation(station);
        }),
      );
    },
    async states(load, onState) {
      const parser = items<{ evseId?: string; status?: string; lastUpdatedAt?: string }>(
        "statuses",
        ({ evseId, status, lastUpdatedAt }) => {
          // "FI*001*E…": the operator is the id's beginning
          const owner = evseKey(evseId ?? "").slice(0, 5);
          const evse: OcpiEvse = { evse_id: evseId ?? null };
          if (status) evse.status = status;
          if (lastUpdatedAt) evse.last_updated = lastUpdatedAt;
          for (const s of ocpiStates([evse], owner, byEvseId, "UTC")) onState(s);
        },
      );
      await load(`${DIGITRAFFIC}/locations/statuses/all`, parser);
    },
  },
  {
    source: "vialietuva",
    country: "lt",
    sitesEveryS: 6 * 3600,
    statesEveryS: 300,
    async sites(load, onStation) {
      const prices = new Map() as Prices;
      await load(
        `${LT}/tariffs?limit=${LT_PAGE}`,
        items<OcpiTariff & { party_id?: string; last_updated?: string }>("data", (tariff) => {
          const price = settledPrice(tariff, tariff.last_updated, "Europe/Vilnius");
          if (price !== undefined) prices.set(`${tariff.party_id}/${tariff.id}`, price);
        }),
      );
      await eachLithuanian(load, (loc) => {
        const station = ocpiStation(loc, ltId(loc), pricesOf(prices, loc.party_id));
        if (station) onStation(station);
      });
    },
    async states(load, onState) {
      await eachLithuanian(load, (loc) => {
        const owner = loc.party_id ?? "";
        for (const s of ocpiStates(loc.evses, owner, ltId(loc), "Europe/Vilnius")) onState(s);
      });
    },
  },
  {
    source: "tii",
    country: "ie",
    sitesEveryS: 6 * 3600,
    statesEveryS: 300,
    async sites(load, onStation) {
      const prices = new Map() as Prices;
      await load(
        `${DXP}/tariffs`,
        items<DxpOperator>("cpo", ({ idro_id, tariffs }) => {
          for (const tariff of tariffs ?? []) {
            const price = ocpiPrice(tariff);
            if (price !== undefined) prices.set(`${idro_id}/${tariff.id}`, price);
          }
        }),
      );
      await load(
        `${DXP}/static`,
        items<DxpOperator>("cpo", ({ idro_id, trading_name, locations }) => {
          for (const loc of locations ?? []) {
            const operator = loc.operator?.name ? loc.operator : { name: trading_name ?? "" };
            const station = ocpiStation({ ...loc, operator }, byEvseId, pricesOf(prices, idro_id));
            if (station) onStation(station);
          }
        }),
      );
    },
    async states(load, onState) {
      await load(
        `${DXP}/dynamic`,
        items<DxpOperator>("cpo", ({ idro_id, locations }) => {
          for (const loc of locations ?? [])
            for (const s of ocpiStates(loc.evses, idro_id ?? "", byEvseId, "UTC")) onState(s);
        }),
      );
    },
  },
  {
    source: "yme",
    country: "gr",
    // written once a day, the states every ten minutes
    sitesEveryS: 86_400,
    statesEveryS: 600,
    async sites(load, onStation) {
      // the tariffs are in the file of the states, at each connector
      const prices = new Map() as Prices;
      const key = (e: OcpiEvse, c: OcpiConnector) => `${byEvseId(e)}/${c.id}`;
      await load(
        `${GREECE}.dynamic.data.latest.json.zip`,
        items<OcpiLocation>("Locations", ({ evses }) => {
          for (const e of evses ?? [])
            for (const c of e.connectors ?? []) {
              const price = onlyPrice((c._openapiTariffs ?? []).map(ocpiPrice));
              if (price) prices.set(key(e, c), price);
            }
        }),
      );
      await load(
        `${GREECE}.static.data.latest.json.zip`,
        items<OcpiLocation>("Locations", (loc) => {
          for (const e of loc.evses ?? [])
            for (const c of e.connectors ?? []) c.tariff_ids = [key(e, c)];
          const station = ocpiStation(loc, byEvseId, prices);
          if (station) onStation(station);
        }),
      );
    },
    async states(load, onState) {
      await load(
        `${GREECE}.dynamic.data.latest.json.zip`,
        items<OcpiLocation>("Locations", ({ party_id, evses }) => {
          // the times name no zone; they are UTC (newest 08:06:36 in a file from 08:06:51 UTC)
          for (const s of ocpiStates(evses, party_id ?? "", byEvseId, "UTC")) onState(s);
        }),
      );
    },
  },
];

/** The prices of one operator: tariff ids are only its own ("6"). */
function pricesOf(prices: Prices, party: string | undefined): Pick<Prices, "get"> {
  return { get: (id) => prices.get(`${party}/${id}`) };
}

/**
 * After a failed download of the sites: again in an hour, then in two, four … up to a day (France's file
 * is 133 MB); while there are none in ten minutes, up to an hour.
 */
const RETRY_S = 3600;
const FIRST_RETRY_S = 600;
/** Room for a download that is slow or starts late. */
const LATE_MS = 60_000;
const MAX_UNPACKED = 200 << 20;
/** Sites this old are better than none: Switzerland's file was empty for a week before we saw it. */
const SITES_MAX_AGE_MS = 30 * 86_400_000;
/** Counts stay this long without news, however often a feed is asked. */
const MIN_STATES_MAX_AGE_MS = 15 * 60_000;
/** A country where no charger has changed for this long has stopped (15 minutes happen at night). */
const NO_CHANGES_MS = 3_600_000;

export class LiveFeed {
  private readonly spec: LiveFeedSpec;
  private readonly store: ChargingStore;
  private readonly served: () => readonly string[];
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheDir: string | undefined;
  private sites: OcpdbSites | undefined;
  /** When the sites were downloaded, and when to do it again (ms). */
  private sitesAt = 0;
  private due = 0;
  private busy = false;
  private failures = 0;
  /** The last state of every charge point, of a feed that sends changes only. */
  private latest = new Map<string, PointState>();
  /** The sites that are shown with counts, and when their states were downloaded. */
  private counted: { sites: OcpdbSites; at: number; matched: number } | undefined;
  private readonly status: { sites: Feed; live: Feed };

  constructor(
    spec: LiveFeedSpec,
    store: ChargingStore,
    served: () => readonly string[],
    userAgent: string,
    fetchImpl: typeof fetch = fetch,
    cacheDir?: string,
  ) {
    this.spec = spec;
    this.status = { sites: feedOf(spec.source), live: feedOf(`${spec.source}-live`) };
    this.store = store;
    this.served = served;
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.cacheDir = cacheDir;
  }

  /**
   * Counts from a feed that stopped answering, or a file nobody writes any more, look live: they
   * go after two polls without news, but not within a quarter of an hour.
   */
  private get maxAgeMs(): number {
    return Math.max(MIN_STATES_MAX_AGE_MS, this.spec.statesEveryS * 3000 + LATE_MS);
  }

  private readonly load: Load = async (url, parser) => {
    const res = await this.fetchImpl(url, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(240_000),
    });
    if (!res.ok) throw new Error(`${new URL(url).pathname}: HTTP ${res.status}`);
    if (url.endsWith(".zip")) {
      // 1 MB for 40 MB of JSON: unpacked in pieces
      const { data, method } = firstEntry(Buffer.from(await res.arrayBuffer()), MAX_UNPACKED);
      const packed = Readable.from([data]);
      for await (const chunk of method ? packed.pipe(createInflateRaw()) : packed)
        parser.push(chunk);
    } else for await (const chunk of res.body ?? []) parser.push(chunk);
    parser.end();
    return res.headers;
  };

  /** Downloads the sites; they are shown from the next `poll` on, with their states. */
  private async refreshSites(): Promise<void> {
    const { source, country, also = [] } = this.spec;
    const collector = new SiteCollector(source, country, ...also);
    await this.spec.sites(this.load, (station) => collector.add(station));
    const sites = collector.finish();
    const before = this.sites?.added ?? 0;
    // an empty or halved list is an outage or a file cut off (a CSV has no end): the last good one
    // stays, for a month; a smaller one that lasts as long is the truth
    const old = Date.now() - this.sitesAt > SITES_MAX_AGE_MS;
    if (!sites.added || (sites.added < before / 2 && !old))
      throw new Error(`the list has ${sites.added} sites, before ${before}`);
    if (sites.added < before * 0.9) this.warn(`only ${sites.added} sites now, before ${before}`);
    if (collector.misplaced)
      this.log(`${collector.misplaced} stations outside ${this.spec.country}`);
    this.sites = sites;
    this.sitesAt = Date.now();
    this.status.sites.ok(sites.added);
    await this.save(sites);
  }

  /** The states of all charge points, in place of the last ones. */
  private async refreshStates(): Promise<void> {
    const { sites, counted } = this;
    if (!sites) return;
    const { changesOnly } = this.spec;
    const at = Date.now();
    // all of them for new sites, then what came in since the last answer
    const since = changesOnly && counted?.sites === sites ? counted.at : 0;
    const latest = since ? this.latest : new Map<string, PointState>();
    const list: PointState[] = [];
    let written = at;
    await this.spec.states(
      async (url, parser) => {
        const headers = await this.load(url, parser);
        const modified = Date.parse(headers.get("last-modified") ?? "");
        if (modified < written) written = modified;
        return headers;
      },
      (state) => (changesOnly ? latest.set(state.id, state) : list.push(state)),
      since,
    );
    if (at - written > this.maxAgeMs)
      throw new Error(`states from ${new Date(written).toISOString()}`);
    const states = changesOnly ? [...latest.values()] : list;
    let dataAt = 0;
    for (const s of states) if (s.at <= at && s.at > dataAt) dataAt = s.at;
    // (an answer without changes is empty, as one from a table that nobody writes any more)
    if (changesOnly && at - dataAt > NO_CHANGES_MS)
      throw new Error(`no change since ${new Date(dataAt).toISOString()}`);
    // (checked before the last states are overwritten)
    const least = counted ? Math.ceil(counted.matched / 2) : 1;
    const { known, matched } = applyStates(sites, states, at, least);
    this.counted = { sites, at, matched };
    this.latest = latest;
    this.status.live.ok(known, { dataAt });
  }

  /** What is due now. Errors keep the last sites, and the last states for `maxAgeMs`. */
  async poll(): Promise<void> {
    const { source, country } = this.spec;
    if (!this.served().includes(country)) {
      if (this.sites) this.store.drop(source);
      this.sites = undefined;
      this.counted = undefined;
      this.due = 0;
      return;
    }
    if (!this.sites) this.loadCached();
    if (Date.now() >= this.due) {
      try {
        await this.status.sites.watch(() => this.refreshSites());
        this.due = this.sitesAt + this.spec.sitesEveryS * 1000;
        this.failures = 0;
        this.log(`${this.sites?.added} sites, ${this.sites?.pointCount} charge points`);
      } catch (err) {
        const [first, most] = this.sites ? [RETRY_S, 86_400] : [FIRST_RETRY_S, RETRY_S];
        this.due = Date.now() + Math.min(first * 2 ** this.failures++, most) * 1000;
        const kept = this.sites
          ? `, keeping the ${this.sites.added} sites of ${new Date(this.sitesAt).toISOString()}`
          : ", there are no sites";
        this.warn(`sites failed: ${String(err)}${kept}`);
      }
    }
    const { sites } = this;
    if (!sites) return;
    try {
      await this.status.live.watch(() => this.refreshStates());
    } catch (err) {
      this.warn(`states failed: ${String(err)}`);
    }
    // new sites whose states didn't come: the old ones have no counts to keep
    if (this.counted?.sites !== sites) this.counted = undefined;
    this.store.set(source, sites, new Date(this.counted?.at ?? this.sitesAt));
    this.dropOldCounts();
  }

  /** Also between the polls: one can wait for its turn, or for a slow server. */
  private dropOldCounts(): void {
    const { counted } = this;
    if (!counted || Date.now() - counted.at <= this.maxAgeMs) return;
    this.counted = undefined;
    applyStates(counted.sites, []);
    this.store.set(this.spec.source, counted.sites, new Date(this.sitesAt));
    this.warn(
      `no states since ${new Date(counted.at).toISOString()}: ${counted.sites.added} sites without counts`,
    );
  }

  private file(): string | undefined {
    return this.cacheDir ? join(this.cacheDir, `charging-${this.spec.source}.json`) : undefined;
  }

  /** The parsed sites (a tenth of France's file), in slices: requests are answered in between. */
  private async save(sites: OcpdbSites): Promise<void> {
    const file = this.file();
    if (!file) return;
    try {
      const fd = openSync(`${file}.part`, "w");
      try {
        appendFileSync(fd, '{"sites":[');
        for (let i = 0; i < sites.order.length; i += 500) {
          const rows = Array.from(sites.order.subarray(i, i + 500), (row) => sites.siteJson(row));
          appendFileSync(fd, `${i ? "," : ""}${rows.join(",")}`);
          await nextTurn();
        }
        appendFileSync(fd, "]}");
      } finally {
        closeSync(fd);
      }
      utimesSync(`${file}.part`, new Date(this.sitesAt), new Date(this.sitesAt));
      renameSync(`${file}.part`, file);
    } catch {
      // the cache is a convenience: a read-only or full disk mustn't cost the fresh data
    }
  }

  /** The sites of the last download, up to a month old; their states come with the first poll. */
  private loadCached(): void {
    const file = this.file();
    if (!file || !existsSync(file)) return;
    try {
      const at = statSync(file).mtimeMs;
      if (Date.now() - at > SITES_MAX_AGE_MS) return;
      const sites = new OcpdbSites();
      const parser = items<OcpdbSite>("sites", (site) => sites.addSite(site));
      readInPieces(file, (piece) => parser.push(piece));
      parser.end();
      if (!sites.added) return;
      sites.settle(Uint32Array.from({ length: sites.added }, (_, i) => i));
      this.sites = sites;
      this.sitesAt = at;
      this.status.sites.ok(sites.added, { at });
      this.due = at + this.spec.sitesEveryS * 1000;
      this.log(`${sites.added} sites from cache`);
    } catch {
      this.sites = undefined;
    }
  }

  private log(msg: string): void {
    console.log(`${new Date().toISOString()} charging ${this.spec.source}: ${msg}`);
  }

  private warn(msg: string): void {
    console.warn(`${new Date().toISOString()} charging ${this.spec.source}: ${msg}`);
  }

  /** None while the country isn't served: a feed that is listed and never asked looks dead. */
  feeds(): Feed[] {
    return this.served().includes(this.spec.country) ? Object.values(this.status) : [];
  }

  /**
   * Shows the last sites at once, before this feed waits for its turn: a server that hangs holds up
   * the feeds behind it for minutes. (They are read one after the other, as nothing here waits.)
   */
  start(): void {
    if (this.served().includes(this.spec.country)) this.loadCached();
    if (this.sites) this.store.set(this.spec.source, this.sites, new Date(this.sitesAt));
    const run = () => {
      // a slow server: no second turn in the queue meanwhile
      if (this.busy) return;
      this.busy = true;
      void inTurn(() => this.poll())
        .catch((err: unknown) => this.warn(`failed: ${String(err)}`))
        .finally(() => {
          this.busy = false;
        });
    };
    run();
    setInterval(run, this.spec.statesEveryS * 1000).unref();
    setInterval(() => this.dropOldCounts(), LATE_MS).unref();
  }
}

/** The feeds that are on; `PLACES_CHARGING_IRVE=0` (or another source's name) leaves one out. */
export function liveFeeds(
  store: ChargingStore,
  served: () => readonly string[],
  userAgent: string,
  cacheDir: string,
): LiveFeed[] {
  return LIVE_FEEDS.filter(
    ({ source }) => process.env[`PLACES_CHARGING_${source.toUpperCase()}`] !== "0",
  ).map((spec) => new LiveFeed(spec, store, served, userAgent, fetch, cacheDir));
}
