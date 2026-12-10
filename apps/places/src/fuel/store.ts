import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FuelMaxPrices, FuelResponse, FuelStation } from "@openwebmap/shared";
import { joinStations, parseFuelPrices, parsePetrolStations } from "./mtsk.ts";
import {
  localDay,
  parseStatbel,
  parseStatec,
  STATBEL_DAILY,
  STATEC_ACCEPT,
  STATEC_FLOWS,
} from "./official.ts";

/** Statbel and STATEC change once a (working) day: every 3 hours is plenty. */
const OFFICIAL_EVERY_MS = 3 * 3600_000;
/** LUSTAT answers HTTP 500 now and then: a failed refresh is tried again sooner. */
const RETRY_MS = 10 * 60_000;

/**
 * Fuel prices: official maximum prices (BE, LU) and, once we are an approved MTS-K consumer
 * information service, every German station's own prices.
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

  constructor(userAgent: string, fetchImpl: typeof fetch = fetch) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
  }

  private async get(url: string, accept: string): Promise<Response> {
    const res = await this.fetchImpl(url, {
      headers: { "user-agent": this.userAgent, accept },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res;
  }

  async refreshBelgium(): Promise<void> {
    const json = (await (await this.get(STATBEL_DAILY, "application/json")).json()) as {
      facts?: Array<Record<string, unknown>>;
    };
    if (!parseStatbel(json, localDay())) throw new Error("statbel: no pump prices");
    this.statbel = json;
    this.parsedFor = "";
  }

  /** Each table on its own: one failing keeps its last answer, the others update. */
  async refreshLuxembourg(): Promise<void> {
    const answers = await Promise.allSettled(
      STATEC_FLOWS.map(async (url) => (await this.get(url, STATEC_ACCEPT)).text()),
    );
    const failed: string[] = [];
    answers.forEach((a, i) => {
      if (a.status === "fulfilled" && parseStatec([a.value], localDay())) this.statec[i] = a.value;
      else
        failed.push(a.status === "rejected" ? String(a.reason) : `${STATEC_FLOWS[i]}: no prices`);
    });
    this.parsedFor = "";
    if (failed.length) throw new Error(failed.join("; "));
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

  inBbox(w: number, s: number, e: number, n: number): FuelResponse {
    const stations = this.stations.filter(
      ({ lngLat: [x, y] }) => x >= w && x <= e && y >= s && y <= n,
    );
    return { stations, max: this.maxPrices() };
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
    const be = run("statbel", "be", () => this.refreshBelgium());
    const lu = run("statec", "lu", () => this.refreshLuxembourg());
    void be();
    void lu();
    setInterval(be, OFFICIAL_EVERY_MS).unref();
    setInterval(lu, OFFICIAL_EVERY_MS).unref();
  }
}
