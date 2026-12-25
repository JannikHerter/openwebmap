import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { countryAt } from "@openwebmap/shared/countries";
import { distanceLonLatM } from "@openwebmap/shared/geo";
import type { TideEvent, Tides } from "@openwebmap/shared/tides";
import { type Feed, feedOf, type OnDemand } from "../feeds.ts";
import {
  KARTVERKET_CREDIT,
  KARTVERKET_MIN_RANGE_CM,
  KARTVERKET_STATIONS_URL,
  type KartverketTides,
  kartverketUrl,
  parseKartverket,
  parseKartverketStations,
} from "./kartverket.ts";
import {
  type Reaching,
  rangeOf,
  stationFor,
  type TideMoment,
  type TideStation,
  withReach,
} from "./near.ts";
import { type GetJson, TIDE_SOURCES, type TideSource } from "./stations.ts";

/**
 * High and low water for places on the coast, only as official publishers predict them. The gauges'
 * predictions are read ahead and kept (also on disk); Norway is asked per place.
 * A wrong tide is dangerous, so every doubt ends in no answer. docs/data-sources/tides.md
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** What a card gets: the next three days. */
const SHOWN_MS = 3 * DAY;
/** Fewer (less than a day) are the end of an old prediction, or a gauge that falls dry: nothing. */
const MIN_EVENTS = 4;
/** Longer than any tide with a metre of range takes (IJmuiden: over ten hours): a gap in the data. */
const MAX_GAP_MS = 11 * HOUR;
/** A publisher who hasn't answered for this long may have corrected or withdrawn what we have. */
const MAX_AGE_MS = 14 * DAY;
const RETRY_MS = HOUR;
const NORWAY_KEPT_MS = DAY / 2;
const NORWAY_PLACES = 2000;

interface Loaded {
  at: number;
  /** One without events was there before and is missing now: near it nothing is sure (near.ts). */
  stations: TideStation[];
}
const present = (stations: readonly TideStation[]) =>
  stations.filter((s) => s.events.length).length;
type Known = TideStation & { source: TideSource };

export interface TideOptions {
  userAgent: string;
  countries: () => readonly string[];
  /** Whether the place lies on the sea (sea.ts). */
  onSea: (lon: number, lat: number) => Promise<boolean>;
  /** Where the predictions are kept over a restart. */
  file?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

/**
 * The events from `now` on, for as long as they are shown and come in turn without a gap;
 * undefined when those are too few, or when the next one may be missing: without the one before it
 * nobody can tell.
 */
export function nextEvents(events: readonly TideMoment[], now: number): TideEvent[] | undefined {
  const shown: TideMoment[] = [];
  let last: TideMoment | undefined;
  for (const e of events) {
    const before = last;
    last = e;
    if (e[0] < now) continue;
    if (!before || e[0] - before[0] > MAX_GAP_MS || e[1] === before[1]) break;
    if (e[0] - now > SHOWN_MS) break;
    shown.push(e);
  }
  if (shown.length < MIN_EVENTS) return undefined;
  return shown.map(([t, high, h]) => ({
    time: new Date(t).toISOString(),
    high,
    ...(h === null ? {} : { heightM: Math.round(h) / 100 }),
  }));
}

export class TideStore {
  private readonly o: TideOptions;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly known = new Map(TIDE_SOURCES.map((s) => [s.feed, feedOf(s.feed)]));
  private readonly norway: Feed = feedOf("tides-no");
  private gauges: { at: number; stations: Promise<Map<string, [number, number]>> } | undefined;
  private loaded = new Map<string, Loaded>();
  private readonly tried = new Map<string, number>();
  private stations: Array<Reaching<Known>> = [];
  private readonly places = new Map<
    string,
    { at: number; tides: Promise<KartverketTides | undefined> }
  >();

  constructor(options: TideOptions) {
    this.o = options;
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  private serves(countries: readonly string[]): boolean {
    const served = this.o.countries();
    return countries.some((c) => served.includes(c));
  }

  private get sources(): TideSource[] {
    return TIDE_SOURCES.filter((s) => this.serves(s.countries));
  }

  feeds(): Feed[] {
    return [
      ...this.sources.map((s) => this.known.get(s.feed) as Feed),
      ...(this.serves(["no"]) ? [this.norway] : []),
    ];
  }

  /** Norway is asked when someone looks at a place there; and in Bergen when nobody does. */
  onDemand(): OnDemand[] {
    if (!this.serves(["no"])) return [];
    return [{ feed: this.norway, ask: () => this.askNorway(5.32, 60.398) }];
  }

  private readonly get: GetJson = async (url, body) => {
    const res = await this.fetch(url, {
      headers: {
        "user-agent": this.o.userAgent,
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };

  /** Asks the publishers whose predictions are due. */
  async refresh(log: (msg: string) => void = () => {}): Promise<void> {
    let loaded = false;
    for (const source of this.sources) {
      const feed = this.known.get(source.feed) as Feed;
      const now = this.now();
      if (now - (this.loaded.get(source.feed)?.at ?? 0) < source.everyMs) continue;
      if (now - (this.tried.get(source.feed) ?? 0) < RETRY_MS) continue;
      this.tried.set(source.feed, now);
      try {
        await feed.watch(async () => {
          const stations = await source.load(this.get, now);
          const before = this.loaded.get(source.feed)?.stations ?? [];
          const had = present(before);
          // half of them gone is a broken answer: what we have stays
          if (!stations.length || stations.length < had / 2)
            throw new Error(`predictions for ${stations.length} stations, ${had} before`);
          const known = new Map(before.map((s) => [s.id, s]));
          const there = new Set(stations.map((s) => s.id));
          this.loaded.set(source.feed, {
            at: now,
            stations: [
              ...stations.map((s) => {
                const { events = [], reachM } = known.get(s.id) ?? {};
                // Germany's answer often starts with the next one (`nextEvents` needs the last)
                const last = events.findLast((e) => e[0] < now);
                const starts = last && (s.events[0]?.[0] ?? 0) >= now;
                return { ...s, reachM, events: starts ? [last, ...s.events] : s.events };
              }),
              ...before.filter((s) => !there.has(s.id)).map((s) => ({ ...s, events: [] })),
            ],
          });
          feed.ok(stations.length, { at: now });
          log(`tides: ${source.feed}: ${stations.length} stations`);
        });
        loaded = true;
      } catch (err) {
        log(`tides: ${source.feed} failed: ${String(err)}`);
      }
    }
    this.compare();
    if (loaded) this.save();
  }

  /** How far each station's tide reaches, among all that we serve now. */
  private compare(): void {
    this.stations = withReach(
      this.sources.flatMap((source) => {
        const { at = 0, stations = [] } = this.loaded.get(source.feed) ?? {};
        const old = this.now() - at > MAX_AGE_MS;
        return stations.map((s) => ({ ...s, source, ...(old ? { events: [] } : {}) }));
      }),
    );
    const reaches = new Map(this.stations.map((s) => [s.id, s.reachM]));
    for (const { at, stations } of this.loaded.values())
      if (this.now() - at <= MAX_AGE_MS)
        for (const s of stations) if (s.events.length) s.reachM = reaches.get(s.id) ?? s.reachM;
  }

  private save(): void {
    if (!this.o.file) return;
    writeFileSync(`${this.o.file}.part`, JSON.stringify([...this.loaded]));
    renameSync(`${this.o.file}.part`, this.o.file);
  }

  private restore(): void {
    if (!this.o.file) return;
    try {
      this.loaded = new Map(
        JSON.parse(readFileSync(this.o.file, "utf8")) as Array<[string, Loaded]>,
      );
    } catch {
      // the first start, or a broken file: the publishers are asked
      return;
    }
    for (const [id, { at, stations }] of this.loaded)
      this.known.get(id as TideSource["feed"])?.ok(present(stations), { at });
    this.compare();
  }

  start(log: (msg: string) => void): void {
    this.restore();
    const run = () => void this.refresh(log).catch((err: unknown) => log(`tides: ${String(err)}`));
    run();
    setInterval(run, RETRY_MS / 4).unref();
  }

  private async getXml(url: string): Promise<string> {
    const res = await this.fetch(url, {
      headers: { "user-agent": this.o.userAgent },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
    return res.text();
  }

  private async askNorway(lon: number, lat: number): Promise<KartverketTides | undefined> {
    const tides = parseKartverket(await this.getXml(kartverketUrl(lon, lat, this.now())));
    this.norway.ok(1, { at: this.now() });
    return tides;
  }

  /** Where Norway's gauges stand; empty when Kartverket doesn't say now. */
  private norwayGauges(): Promise<Map<string, [number, number]>> {
    if (!this.gauges || this.now() - this.gauges.at > 7 * DAY)
      this.gauges = {
        at: this.now(),
        stations: this.getXml(KARTVERKET_STATIONS_URL)
          .then(parseKartverketStations)
          .catch(() => {
            this.gauges = undefined;
            return new Map();
          }),
      };
    return this.gauges.stations;
  }

  /** Kept for half a day per place (to about 100 m); a failed question isn't. */
  private atNorway(lon: number, lat: number): Promise<KartverketTides | undefined> {
    const key = `${lon.toFixed(3)},${lat.toFixed(3)}`;
    const kept = this.places.get(key);
    if (kept && this.now() - kept.at < NORWAY_KEPT_MS) return kept.tides;
    const tides = this.norway.watch(() => this.askNorway(lon, lat));
    this.places.delete(key);
    this.places.set(key, { at: this.now(), tides });
    if (this.places.size > NORWAY_PLACES)
      this.places.delete(this.places.keys().next().value as string);
    tides.catch(() => this.places.delete(key));
    return tides;
  }

  /** The next highs and lows at the place, or nothing when anything about them is in doubt. */
  async at(lon: number, lat: number): Promise<Tides | undefined> {
    const now = this.now();
    const norway = this.serves(["no"]) && countryAt([lon, lat]) === "no";
    const near = norway ? undefined : stationFor(this.stations, lon, lat);
    if (!norway && !near) return undefined;
    if (!(await this.o.onSea(lon, lat))) return undefined;
    if (near) {
      const { station, distanceM } = near;
      if (now - (this.loaded.get(station.source.feed)?.at ?? 0) > MAX_AGE_MS) return undefined;
      const events = nextEvents(station.events, now);
      return (
        events && {
          events,
          station: station.name,
          distanceM: Math.round(distanceM),
          datum: station.source.datum,
          source: station.source.credit,
        }
      );
    }
    const tides = await this.atNorway(lon, lat);
    if (!tides) return undefined;
    if ((rangeOf(tides.events) ?? 0) < KARTVERKET_MIN_RANGE_CM) return undefined;
    const events = nextEvents(tides.events, now);
    if (!events) return undefined;
    const gauge = (await this.norwayGauges()).get(tides.code);
    return {
      events,
      station: tides.station,
      ...(gauge ? { distanceM: Math.round(distanceLonLatM(lon, lat, gauge[0], gauge[1])) } : {}),
      ...(tides.adjusted ? { adjusted: true } : {}),
      datum: "CD",
      source: KARTVERKET_CREDIT,
    };
  }
}
