import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FuelMaxPrices, FuelResponse, FuelSource, FuelStation } from "@openwebmap/shared";
import type { Feed } from "@openwebmap/shared/feeds";
import { feedOf } from "../feeds.ts";
import { FUEL_FEEDS, type FuelFeed } from "./feeds.ts";
import { joinStations, parseFuelPrices, parsePetrolStations } from "./mtsk.ts";
import {
  localDay,
  parseStatbel,
  parseStatec,
  STATBEL_DAILY,
  STATEC_FLOWS,
  STATEC_HEADERS,
} from "./official.ts";
import { PackedStations } from "./packed.ts";

/** Statbel and STATEC change once a (working) day: every 3 hours is plenty. */
const OFFICIAL_EVERY_MS = 3 * 3600_000;
/** LUSTAT answers HTTP 500 now and then: a failed refresh is tried again sooner. */
const RETRY_MS = 10 * 60_000;
/** How often to look whether a feed is due, or a country is new in the region. */
const LOOK_EVERY_MS = 60_000;

/**
 * Fuel prices: official maximum prices (BE, LU), every station's own prices where the state
 * publishes them (feeds.ts) and, once we are an approved MTS-K consumer information service,
 * every German station's.
 */
export class FuelStore {
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  /** The last answers, parsed again when the day changes (tomorrow's caps are known today). */
  private statbel: { facts?: Array<Record<string, unknown>> } | undefined;
  /** One answer per LUSTAT table (STATEC_FLOWS), each kept until a newer one comes. */
  private statec: string[] = STATEC_FLOWS.map(() => "");
  private parsedFor = "";
  private max: FuelMaxPrices[] = [];
  private stations: FuelStation[] = [];
  /** The open feeds of the countries we serve, and when each is asked next. */
  private readonly packed = new Map<string, PackedStations>();
  private readonly due = new Map<string, number>();
  private readonly caps = { be: feedOf("fuel-be"), lu: feedOf("fuel-lu") };
  private readonly openStatus: ReadonlyMap<string, Feed>;
  private readonly served: () => readonly string[];
  private readonly openFeeds: readonly FuelFeed[];

  constructor(
    userAgent: string,
    fetchImpl: typeof fetch = fetch,
    served: () => readonly string[] = () => [],
    feeds: readonly FuelFeed[] = FUEL_FEEDS,
  ) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.served = served;
    this.openFeeds = feeds;
    this.openStatus = new Map(feeds.map((f) => [f.id, feedOf(`fuel-${f.id}`)]));
  }

  private async get(
    url: string,
    headers: Record<string, string>,
    timeoutMs = 30_000,
  ): Promise<Response> {
    const res = await this.fetchImpl(url, {
      headers: { "user-agent": this.userAgent, ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res;
  }

  async refreshBelgium(): Promise<void> {
    const json = (await (await this.get(STATBEL_DAILY, { accept: "application/json" })).json()) as {
      facts?: Array<Record<string, unknown>>;
    };
    if (!parseStatbel(json, localDay())) throw new Error("statbel: no pump prices");
    this.statbel = json;
    this.parsedFor = "";
    this.caps.be.ok(1);
  }

  /** Each table on its own: one failing keeps its last answer, the others update. */
  async refreshLuxembourg(): Promise<void> {
    const answers = await Promise.allSettled(
      STATEC_FLOWS.map(async (url) => (await this.get(url, STATEC_HEADERS)).text()),
    );
    const failed: string[] = [];
    answers.forEach((a, i) => {
      if (a.status === "fulfilled" && parseStatec([a.value], localDay())) this.statec[i] = a.value;
      else
        failed.push(a.status === "rejected" ? String(a.reason) : `${STATEC_FLOWS[i]}: no prices`);
    });
    this.parsedFor = "";
    if (failed.length) throw new Error(failed.join("; "));
    this.caps.lu.ok(1);
  }

  /**
   * The open feeds that are due, one after the other so that only one file is in memory at a
   * time. A country that has left the region is dropped, a new one loaded. A failed feed keeps
   * its last prices.
   */
  async refreshFeeds(log: (msg: string) => void, now = Date.now()): Promise<void> {
    for (const feed of this.openFeeds) {
      if (!this.served().includes(feed.country)) {
        this.packed.delete(feed.id);
        this.due.delete(feed.id);
        continue;
      }
      if (now < (this.due.get(feed.id) ?? 0)) continue;
      const status = this.openStatus.get(feed.id);
      try {
        const files: Buffer[] = [];
        for (const url of feed.urls)
          files.push(
            Buffer.from(await (await this.get(url, { accept: "*/*" }, 120_000)).arrayBuffer()),
          );
        const packed = new PackedStations(feed, feed.read(files));
        // a maintenance page, half a file: not a country with hardly any stations
        if (packed.count < (this.packed.get(feed.id)?.count ?? 2) / 2)
          throw new Error(`only ${packed.count} stations with prices`);
        this.packed.set(feed.id, packed);
        this.due.set(feed.id, now + feed.everyMs);
        status?.ok(packed.count, { dataAt: packed.newest() });
        log(`fuel ${feed.id}: ${packed.count} stations, ${Math.round(packed.bytes / 1024)} kB`);
      } catch (err) {
        this.due.set(feed.id, now + RETRY_MS);
        status?.fail(err);
        log(`fuel ${feed.id} failed: ${String(err)}`);
      }
    }
  }

  feeds(): Feed[] {
    // all of them before the first is asked too: one missing here counts as switched off
    const open = this.openFeeds
      .filter((f) => this.served().includes(f.country))
      .flatMap((f) => this.openStatus.get(f.id) ?? []);
    return [this.caps.be, this.caps.lu, ...open];
  }

  /** The caps that apply today. */
  maxPrices(today = localDay()): FuelMaxPrices[] {
    if (this.parsedFor !== today) {
      this.max = [
        this.statbel ? parseStatbel(this.statbel, today) : undefined,
        parseStatec(this.statec.filter(Boolean), today),
      ].filter((m): m is FuelMaxPrices => m !== undefined);
      this.parsedFor = today;
    }
    return this.max;
  }

  /** Station prices from the MTS-K feed (or the example). */
  setStations(stations: FuelStation[]): void {
    this.stations = stations;
  }

  /**
   * The hand-written example in MTS-K's structure (test/fixtures/mtsk-*.xml), for development
   * until the approval: every station in it is marked "example", the UI says so.
   */
  loadExample(dir: string): number {
    const stations = parsePetrolStations(readFileSync(join(dir, "mtsk-stations.xml"), "utf8"));
    const prices = parseFuelPrices(readFileSync(join(dir, "mtsk-prices.xml"), "utf8"));
    this.setStations(joinStations(stations, prices, "example"));
    return this.stations.length;
  }

  /**
   * Where a station we show prices for comes from (a complaint can only be about one of
   * those); undefined for any other.
   */
  sourceOf(id: string): FuelStation["source"] | undefined {
    return this.stations.find((s) => s.id === id)?.source;
  }

  /** `credits`: the open feeds' stations too, with their publishers in `sources`. */
  inBbox(w: number, s: number, e: number, n: number, credits = false): FuelResponse {
    const stations = this.stations.filter(
      ({ lngLat: [x, y] }) => x >= w && x <= e && y >= s && y <= n,
    );
    if (!credits) return { stations, max: this.maxPrices() };
    const sources: Record<string, FuelSource> = {};
    for (const feed of this.openFeeds) {
      const found = this.packed.get(feed.id)?.inBbox(w, s, e, n);
      if (!found?.length) continue;
      stations.push(...found);
      sources[feed.id] = feed.source;
    }
    return { stations, sources, max: this.maxPrices() };
  }

  start(log: (msg: string) => void): void {
    const run = (name: string, country: string, refresh: () => Promise<void>) => {
      const go = (): Promise<void> =>
        refresh()
          .then(() => {
            const from = this.maxPrices().find((m) => m.country === country)?.validFrom;
            log(`fuel ${name}: caps from ${from}`);
          })
          .catch((err: unknown) => {
            log(`fuel ${name} failed: ${String(err)}`);
            setTimeout(() => void refresh().catch(() => {}), RETRY_MS).unref();
          });
      return go;
    };
    const be = run("statbel", "be", () => this.caps.be.watch(() => this.refreshBelgium()));
    const lu = run("statec", "lu", () => this.caps.lu.watch(() => this.refreshLuxembourg()));
    void be();
    void lu();
    setInterval(be, OFFICIAL_EVERY_MS).unref();
    setInterval(lu, OFFICIAL_EVERY_MS).unref();
    let busy = false;
    const feeds = async () => {
      if (busy) return;
      busy = true;
      await this.refreshFeeds(log).finally(() => {
        busy = false;
      });
    };
    void feeds();
    setInterval(() => void feeds(), LOOK_EVERY_MS).unref();
  }
}
