import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type BurntArea,
  FIRES_PRECISION,
  type FirePass,
  type FiresResponse,
  type Position,
} from "@openwebmap/shared";
import { encodePolyline, simplifyLine } from "@openwebmap/shared/polyline";
import { type Feed, feedOf } from "../feeds.ts";
import type { Bounds } from "../region.ts";
import {
  type Burnt,
  burntUrl,
  cellOf,
  type Features,
  type Hotspot,
  hotspotsUrl,
  parseBurnt,
  parseHotspots,
  spans,
} from "./effis.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A satellite passes every few hours, and EFFIS has its data two to four hours later. */
const HOTSPOTS_POLL_MS = 30 * MINUTE;
/** Burnt areas are drawn by people, by day. */
const BURNT_POLL_MS = 3 * 60 * MINUTE;
/** All of them again: those EFFIS took back are gone then. */
const BURNT_ALL_MS = DAY;
const RETRY_MS = 5 * MINUTE;
/** A round of burnt areas is up to eleven requests and 50 MB: not again at once. */
const BURNT_RETRY_MS = 60 * MINUTE;
/** What the map shows (docs/data-sources/fires.md#how-old). */
export const HOTSPOT_AGE_MS = DAY;
export const BURNT_DAYS = 30;
/** A bad August has 50 MB of burnt areas in 30 days: read in pieces, for the memory's sake. */
const BURNT_STEP_DAYS = 3;
/** How far a simplified burnt area may be off (m): EFFIS maps on pixels of 20 m and coarser. */
const TOLERANCE_M = 100;

const usualHeat = new Set(
  (
    JSON.parse(readFileSync(join(import.meta.dirname, "usual-heat.json"), "utf8")) as [
      number,
      number,
    ][]
  ).map((cell) => cell.join()),
);

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The hotspots of each satellite's pass, the newest first. */
export function passesOf(hotspots: Hotspot[]): FirePass[] {
  const passes = new Map<string, { at: number; satellite: string; all: Position[] }>();
  for (const { at, satellite, lngLat } of hotspots) {
    const key = `${at} ${satellite}`;
    const pass = passes.get(key) ?? { at, satellite, all: [] };
    passes.set(key, pass);
    pass.all.push(lngLat);
  }
  const line = (points: Position[]) =>
    // (neighbours one after the other make the line short)
    encodePolyline(
      points.sort((a, b) => a[1] - b[1] || a[0] - b[0]),
      FIRES_PRECISION,
    );
  return [...passes.values()]
    .sort((a, b) => b.at - a.at)
    .map(({ at, satellite, all }) => ({
      at: new Date(at).toISOString(),
      satellite,
      spots: line(all.filter((p) => !usualHeat.has(cellOf(p)))),
      usual: line(all.filter((p) => usualHeat.has(cellOf(p)))),
    }));
}

/** A burnt area as the map gets it, and until when it is shown. */
export function burntArea(b: Burnt): BurntArea {
  const rings = (polygon: Position[][]) =>
    polygon
      .map((ring, i) => {
        const line = simplifyLine(ring, TOLERANCE_M);
        // (an area smaller than the tolerance stays, a hole in one doesn't)
        return line.length >= 4 || i
          ? line
          : ring.filter((_, k) => k % Math.ceil(ring.length / 8) === 0);
      })
      .filter((ring) => ring.length >= 3);
  return {
    id: b.id,
    from: day(b.from),
    to: day(b.to),
    mapped: day(b.mapped),
    hectares: Math.round(b.hectares),
    shape: b.polygons
      .map((polygon) => rings(polygon).map((ring) => encodePolyline(ring, FIRES_PRECISION)))
      .filter((polygon) => polygon.length),
  };
}

/** Reads EFFIS for the map layer (`/v1/fires`). */
export class FireStore {
  private readonly hotspotFeed = feedOf("fires-hotspots");
  private readonly burntFeed = feedOf("fires-burnt");
  /** The hotspots, from when and for which box; undefined until they were read once. */
  private hotspots: { passes: FirePass[]; checked: number; box: Bounds } | undefined;
  private burnt = new Map<string, { area: BurntArea; mapped: number }>();
  private burntChecked: number | undefined;
  /** When all of them were read, and in which box. */
  private burntAll = { at: 0, box: "" };
  private readonly userAgent: string;
  private readonly box: () => Bounds;
  private readonly fetcher: typeof fetch;

  constructor(userAgent: string, box: () => Bounds, fetcher: typeof fetch = fetch) {
    this.userAgent = userAgent;
    this.box = box;
    this.fetcher = fetcher;
  }

  feeds(): Feed[] {
    return [this.hotspotFeed, this.burntFeed];
  }

  start(log: (msg: string) => void): void {
    const poll = async (what: string, every: number, retry: number, read: () => Promise<void>) => {
      let next = every;
      try {
        await read();
      } catch (err) {
        next = retry;
        log(`fires, ${what}: ${String(err)}`);
      }
      setTimeout(() => void poll(what, every, retry, read), next).unref();
    };
    void poll("hotspots", HOTSPOTS_POLL_MS, RETRY_MS, () => this.readHotspots());
    void poll("burnt areas", BURNT_POLL_MS, BURNT_RETRY_MS, () => this.readBurnt());
  }

  private async json(url: string): Promise<Features> {
    const res = await this.fetcher(url, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(MINUTE),
    });
    if (!res.ok) throw new Error(`EFFIS: HTTP ${res.status}`);
    return (await res.json()) as Features;
  }

  async readHotspots(now = Date.now()): Promise<void> {
    await this.hotspotFeed.watch(async () => {
      const box = this.box();
      const hotspots = parseHotspots(await this.json(hotspotsUrl(box)));
      const passes = passesOf(hotspots);
      this.hotspots = { passes, checked: now, box };
      const newest = passes[0];
      this.hotspotFeed.ok(hotspots.length, {
        at: now,
        dataAt: newest ? Date.parse(newest.at) : undefined,
      });
    });
  }

  async readBurnt(now = Date.now()): Promise<void> {
    await this.burntFeed.watch(async () => {
      const box = this.box();
      const all =
        now - this.burntAll.at >= BURNT_ALL_MS || this.burntAll.box !== JSON.stringify(box);
      const read = all ? new Map<string, { area: BurntArea; mapped: number }>() : this.burnt;
      const take = async (url: string) => {
        for (const b of parseBurnt(await this.json(url)))
          read.set(b.id, { area: burntArea(b), mapped: b.mapped });
      };
      if (all) {
        for (const [from, to] of spans(now, BURNT_DAYS, BURNT_STEP_DAYS))
          await take(burntUrl(box, "FINALDATE", from, to));
        this.burntAll = { at: now, box: JSON.stringify(box) };
      } else {
        // what changed since the newest we have; an hour more, as a change can take that long
        const newest = Math.max(now - 2 * DAY, ...[...read.values()].map((b) => b.mapped));
        await take(burntUrl(box, "LASTUPDATE", newest - 60 * MINUTE, now + DAY));
      }
      this.burnt = read;
      this.burntChecked = now;
      const newest = Math.max(0, ...[...read.values()].map((b) => b.mapped));
      this.burntFeed.ok(read.size, { at: now, dataAt: newest || undefined });
    });
  }

  /** Undefined until the hotspots were read once: "we don't know yet" is not "nothing burns". */
  answer(now = Date.now()): FiresResponse | undefined {
    if (!this.hotspots) return undefined;
    const { passes, checked, box } = this.hotspots;
    const oldest = day(now - BURNT_DAYS * DAY);
    const iso = (ms: number) => new Date(ms).toISOString();
    return {
      bounds: [box.west, box.south, box.east, box.north],
      passes: passes.filter((p) => now - Date.parse(p.at) <= HOTSPOT_AGE_MS),
      burnt: [...this.burnt.values()].map((b) => b.area).filter((b) => b.to >= oldest),
      checked: iso(checked),
      ...(this.burntChecked ? { burntChecked: iso(this.burntChecked) } : {}),
    };
  }
}
