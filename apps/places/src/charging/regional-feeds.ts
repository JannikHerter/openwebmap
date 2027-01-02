import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ChargeLocation } from "@openwebmap/shared";
import { type Feed, feedOf } from "../feeds.ts";
import { belib, CityStates, hamburg } from "./city-states.ts";
import { inTurn } from "./in-turn.ts";
import { indigo, letel, NetworkPoints, route220, ukPage } from "./regional-points.ts";
import type { ChargingStore } from "./store.ts";

const PARIS =
  "https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/belib-points-de-recharge-pour-vehicules-electriques-";
const HAMBURG =
  "https://iot.hamburg.de/v1.1/Datastreams?$filter=properties/serviceName%20eq%20%27HH_STA_E-Ladestationen%27&$top=3000&$orderby=@iot.id&$count=true&$select=name,properties,observedArea&$expand=Thing($select=properties),Observations($select=result,phenomenonTime;$orderby=phenomenonTime%20desc;$top=1)";
const LETEL = "https://evsystemapi.azurewebsites.net/api/Afir/EnergyInfrastructure";
const ITALY =
  "https://mobility.api.opendatahub.com/v2/flat/EChargingPlug/echarging-plug-status/latest?where=sactive.eq.true,pactive.eq.true,sorigin.eq.route220&limit=1000&select=scode,pcode,sorigin,pmetadata,smetadata,pcoordinate,scoordinate,mperiod,mvalue,mvalidtime";
const DAY = 86_400_000;

export const REGIONAL = [
  "hamburg",
  "belib",
  "letel",
  "greenmobility",
  "evolt",
  "chargyuk",
  "indigo",
] as const;
type Source = (typeof REGIONAL)[number];

/** Small, complete snapshots. A failed refresh cannot keep old counts on the map indefinitely. */
export class RegionalFeed {
  private readonly source: Source;
  private readonly feed: Feed;
  private readonly store: ChargingStore;
  private readonly served: () => readonly string[];
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly file: string | undefined;
  private table: { at: number; text: string } | undefined;
  private last = 0;
  private count = 0;

  constructor(
    source: Source,
    store: ChargingStore,
    served: () => readonly string[],
    userAgent: string,
    cacheDir?: string,
    fetchImpl = fetch,
  ) {
    this.source = source;
    this.feed = feedOf(source);
    this.store = store;
    this.served = served;
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    // The slow walk of char.gy's inventory survives a restart. No live reports on disk.
    if (source === "chargyuk" && cacheDir) this.file = join(cacheDir, "charging-chargyuk.json");
  }

  feeds(): Feed[] {
    return this.served().includes(this.feed.status.country.toLowerCase()) ? [this.feed] : [];
  }

  private async get(url: string) {
    const res = await this.fetchImpl(url, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) throw new Error("charging response over 5 MiB");
      chunks.push(chunk);
    }
    return { text: Buffer.concat(chunks).toString(), headers: res.headers };
  }

  /** Don't follow next URLs (Evolt sends localhost). Each page is small and the long walk
   * stays out of the queue of whole files. An incomplete walk never replaces the last one. */
  private async uk(source: "evolt" | "chargyuk") {
    const evolt = source === "evolt";
    const url = evolt
      ? "https://info-ecp.smartcharging.uk/locations/1"
      : "https://char.gy/open-ocpi/locations";
    const limit = evolt ? 250 : 50;
    const points = new NetworkPoints(source);
    for (let offset = 0, total = 1; offset < total; offset += limit) {
      if (offset) await delay(evolt ? 5000 : 10_000);
      if (!this.feeds().length) throw new Error("country no longer served");
      const { text, headers } = await this.get(`${url}?limit=${limit}&offset=${offset}`);
      const count = Number(headers.get("x-total-count"));
      if (!Number.isInteger(count) || count <= 0 || count > 20_000 || (offset && total !== count))
        throw new Error("invalid or changing UK location count");
      total = count;
      if (ukPage(points, source, text, Date.now()) !== Math.min(limit, total - offset))
        throw new Error("incomplete UK location page");
    }
    return points;
  }

  private async download() {
    switch (this.source) {
      case "hamburg":
        return hamburg((await this.get(HAMBURG)).text, Date.now());
      case "belib": {
        const table =
          this.table && Date.now() - this.table.at < DAY
            ? this.table
            : {
                at: Date.now(),
                text: (
                  await this.get(
                    PARIS +
                      "donnees-statiques/exports/json?select=id_pdc_local%2Cid_pdc_itinerance%2Cstatut_pdc%2Ccondition_acces%2Cstation_deux_roues%2Ccoordonneesxy%2Cprise_type_2%2Cprise_type_combo_ccs%2Cprise_type_chademo",
                  )
                ).text,
              };
        const reports = await this.get(
          PARIS +
            "disponibilite-temps-reel/exports/json?select=id_pdc%2Cstatut_pdc%2Clast_updated%2Ccoordonneesxy",
        );
        // Only cache an inventory after a successful join.
        this.table = undefined;
        const city = belib(table.text, reports.text, Date.now());
        this.table = table;
        return city;
      }
      case "indigo":
        return indigo(
          (
            await this.get(
              "https://transportdata.be/dataset/27f1357d-71ee-48cb-84a1-96f3f4f034b8/resource/d4bc8ddd-c80f-4330-98e5-d86e5b2147c3/download/indigo-data-evcharging-static-datexii.xml",
            )
          ).text,
          Date.now(),
        );
      case "greenmobility":
        return route220((await this.get(ITALY)).text, Date.now());
      case "letel":
        // Even a single version change invalidates that point's join.
        return letel(
          (await this.get(`${LETEL}Table`)).text,
          (await this.get(`${LETEL}Status`)).text,
          Date.now(),
        );
      default:
        return this.uk(this.source);
    }
  }

  private expire() {
    const age =
      this.source === "chargyuk" || this.source === "indigo"
        ? 7 * DAY
        : Math.max(15 * 60_000, this.feed.status.pollIntervalS * 2500);
    if (this.last && (!this.feeds().length || Date.now() - this.last > age)) {
      this.store.drop(this.source);
      this.last = 0;
      this.count = 0;
    }
  }

  async poll() {
    this.expire();
    if (!this.feeds().length) return;
    await this.feed.watch(async () => {
      const snapshot = await this.download();
      const at = Date.now();
      if (!this.feeds().length) return;
      const sites = snapshot instanceof CityStates ? snapshot : snapshot.finish(at);
      const count = sites instanceof CityStates ? sites.size : sites.added;
      if (count < this.count / 2) throw new Error(`only ${count} entries, before ${this.count}`);
      if (sites instanceof CityStates) this.store.setCity(sites, new Date(at));
      else {
        this.store.set(this.source, sites, new Date(at));
        if (this.file) {
          try {
            writeFileSync(
              `${this.file}.part`,
              `[${Array.from(sites.order, (r) => sites.json(r)).join(",")}]`,
            );
            renameSync(`${this.file}.part`, this.file);
          } catch {
            /* still usable in memory */
          }
        }
      }
      this.last = at;
      this.count = count;
      this.feed.ok(count, { at, dataAt: snapshot.newest || undefined });
    });
  }
  start() {
    if (this.file && this.feeds().length) {
      try {
        const at = statSync(this.file).mtimeMs;
        if (Date.now() - at < 7 * DAY) {
          const sites = JSON.parse(readFileSync(this.file, "utf8")) as ChargeLocation[];
          this.store.set(this.source, sites, new Date(at));
          this.feed.ok(sites.length, { at });
          this.last = at;
          this.count = sites.length;
        }
      } catch {
        /* no usable copy */
      }
    }
    const interval = this.feed.status.pollIntervalS * 1000;
    const run = async () => {
      try {
        if (Date.now() - this.last >= interval) {
          if (this.source === "evolt" || this.source === "chargyuk") await this.poll();
          else await inTurn(() => this.poll());
        }
      } catch (err) {
        console.warn(`charging ${this.source}: ${String(err)}`);
      }
      setTimeout(run, Math.min(interval, 3600_000)).unref();
    };
    void run();
    setInterval(() => this.expire(), 60_000).unref();
  }
}
