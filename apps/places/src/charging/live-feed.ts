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
 * The countries whose access point has all operators' charge points in one file and their states
 * in another: France, Finland, Lithuania, Ireland and Greece (docs/data-sources/charging.md). Sites are read a
 * few times a day, states every five minutes, and only while the country is on our map.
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
  sitesEveryS: number;
  statesEveryS: number;
  sites: (load: Load, onStation: OnStation) => Promise<void>;
  states: (load: Load, onState: (state: PointState) => void) => Promise<void>;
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

export const LIVE_FEEDS: LiveFeedSpec[] = [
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
        items<{ countryCode?: string; partyId?: string }>("tariffs", (raw) => {
          const tariff = snakeKeys(raw) as OcpiTariff;
          const price = ocpiPrice(tariff);
          if (price !== undefined)
            prices.set(`${raw.countryCode}*${raw.partyId}/${tariff.id}`, price);
        }),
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
          // Stuart Energy's follow the power market: 15 of 914 had another price 22 minutes later.
          // One that was changed within a day may be such a one, and we read them every six hours
          const age = Date.now() - timeOf(tariff.last_updated, "Europe/Vilnius");
          const price = age > 86_400_000 ? ocpiPrice(tariff) : null;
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

/** After a failed download of the sites: again in an hour, or soon while there are none. */
const RETRY_S = 3600;
const FIRST_RETRY_S = 600;
/** Room for a download that is slow or starts late. */
const LATE_MS = 60_000;
const MAX_UNPACKED = 200 << 20;
const CACHE_MAX_AGE_MS = 7 * 86_400_000;

/** One download and parse at a time over all these feeds: two at once add their peaks. */
let turn: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = turn.then(job);
  turn = next.catch(() => {});
  return next;
}

export class LiveFeed {
  private readonly spec: LiveFeedSpec;
  private readonly store: ChargingStore;
  private readonly served: () => readonly string[];
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheDir: string | undefined;
  private sites: OcpdbSites | undefined;
  /** When the sites were downloaded, when to do it again, when the states were (ms). */
  private sitesAt = 0;
  private due = 0;
  private statesAt = 0;
  private busy = false;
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
   * go after two polls without news.
   */
  private get maxAgeMs(): number {
    return this.spec.statesEveryS * 3000 + LATE_MS;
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
    const collector = new SiteCollector(this.spec.source, this.spec.country);
    await this.spec.sites(this.load, (station) => collector.add(station));
    const sites = collector.finish();
    const before = this.sites?.added ?? 0;
    // half a file parses too (a CSV has no end): the last good one stays
    if (!sites.added || sites.added < before / 2)
      throw new Error(`only ${sites.added} sites, before ${before}`);
    if (collector.misplaced)
      this.log(`${collector.misplaced} stations outside ${this.spec.country}`);
    this.sites = sites;
    this.sitesAt = Date.now();
    this.statesAt = 0;
    this.status.sites.ok(sites.added);
    await this.save(sites);
  }

  /** The states of all charge points, in place of the last ones. */
  private async refreshStates(): Promise<void> {
    const { sites } = this;
    if (!sites) return;
    const states: PointState[] = [];
    const at = Date.now();
    let written = at;
    await this.spec.states(
      async (url, parser) => {
        const headers = await this.load(url, parser);
        const modified = Date.parse(headers.get("last-modified") ?? "");
        if (modified < written) written = modified;
        return headers;
      },
      (state) => states.push(state),
    );
    if (at - written > this.maxAgeMs)
      throw new Error(`states from ${new Date(written).toISOString()}`);
    const known = applyStates(sites, states);
    if (!known) throw new Error("no charge point has a state");
    this.statesAt = at;
    let dataAt = 0;
    for (const s of states) if (s.at <= at && s.at > dataAt) dataAt = s.at;
    this.status.live.ok(known, { dataAt });
  }

  /** What is due now. Errors keep the last sites, and the last states for `maxAgeMs`. */
  async poll(): Promise<void> {
    const { source, country } = this.spec;
    if (!this.served().includes(country)) {
      if (this.sites) this.store.drop(source);
      this.sites = undefined;
      this.due = 0;
      return;
    }
    if (!this.sites) this.loadCached();
    if (Date.now() >= this.due) {
      try {
        await this.status.sites.watch(() => this.refreshSites());
        this.due = this.sitesAt + this.spec.sitesEveryS * 1000;
        this.log(`${this.sites?.added} sites, ${this.sites?.pointCount} charge points`);
      } catch (err) {
        this.due = Date.now() + (this.sites ? RETRY_S : FIRST_RETRY_S) * 1000;
        this.warn(err);
      }
    }
    const { sites } = this;
    if (!sites) return;
    try {
      await this.status.live.watch(() => this.refreshStates());
    } catch (err) {
      this.warn(err);
    }
    const live = Date.now() - this.statesAt <= this.maxAgeMs;
    if (!live) applyStates(sites, []);
    this.store.set(source, sites, new Date(live ? this.statesAt : this.sitesAt));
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

  /** The sites of the last download, up to a week old; their states come with the first poll. */
  private loadCached(): void {
    const file = this.file();
    if (!file || !existsSync(file)) return;
    try {
      const at = statSync(file).mtimeMs;
      if (Date.now() - at > CACHE_MAX_AGE_MS) return;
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

  private warn(err: unknown): void {
    console.warn(`${new Date().toISOString()} charging ${this.spec.source} failed: ${String(err)}`);
  }

  /** None while the country isn't served: a feed that is listed and never asked looks dead. */
  feeds(): Feed[] {
    return this.served().includes(this.spec.country) ? Object.values(this.status) : [];
  }

  start(): void {
    const run = () => {
      // a slow server: no second turn in the queue meanwhile
      if (this.busy) return;
      this.busy = true;
      void inTurn(async () => {
        // nor next to the store's big files (the German register: 85 MB while it is parsed)
        await this.store.downloads;
        await this.poll();
      })
        .catch((err: unknown) => this.warn(err))
        .finally(() => {
          this.busy = false;
        });
    };
    run();
    setInterval(run, this.spec.statesEveryS * 1000).unref();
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
