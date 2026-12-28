import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { ParkingSite, WeeklyOccupancy } from "@openwebmap/shared";
import { weekHour } from "@openwebmap/shared/week";
import { zoneAt } from "@openwebmap/shared/zone-at";

/**
 * "Usually busy", learnt from the live counts the operators publish (no visitor data).
 * Per site and hour of the week: the mean reading on each day
 * that hour was counted, the older days weighing less, so the pattern follows the seasons.
 */

const HOURS = 7 * 24;
/** An hour of the week counted on fewer days than this shows no typical value. */
export const MIN_DAYS = 2;
/**
 * Each new day an hour is counted on, the earlier days weigh this much less: an hour's last
 * 4 weeks carry half the weight. After a few weeks a single holiday can't stand for a usual
 * Friday (with only 2 days counted it carries about half).
 */
const DECAY = 0.85;

interface Hour {
  /** Decayed sum of daily means and their decayed weight (days before `day`). */
  sum: number;
  weight: number;
  /** Days counted before `day`. */
  days: number;
  /** The day being counted ("2026-12-06") and the samples so far that day. */
  day: string;
  daySum: number;
  dayN: number;
}

interface Site {
  since: string;
  /** Skip a repeated sensor snapshot even on the first poll after a restart. */
  lastReading?: number;
  hours: Array<Hour | undefined>;
}

/** The share of spaces taken (0–1) a live count means; undefined without a usable count. */
export function shareTaken(site: ParkingSite): number | undefined {
  // a closed car park isn't "empty": its hours stay out of the pattern
  if (site.open === false || !site.capacity || site.capacity <= 0) return undefined;
  if (site.full) return 1;
  if (site.free === undefined) return undefined;
  return Math.min(1, Math.max(0, 1 - site.free / site.capacity));
}

/**
 * An hour's typical value. Its last day counts as one more day once it is over; today's
 * samples don't, or "usual" would contain the live count it's compared with.
 */
function typicalOf(h: Hour, today: string): { mean: number; days: number } {
  if (!h.dayN || h.day === today) return { mean: h.weight ? h.sum / h.weight : 0, days: h.days };
  const sum = h.sum * DECAY + h.daySum / h.dayN;
  const weight = h.weight * DECAY + 1;
  return { mean: sum / weight, days: h.days + 1 };
}

export class OccupancyHistory {
  private readonly sites = new Map<string, Site>();
  private readonly file: string | undefined;
  private dirty = false;
  private log: (msg: string) => void = () => {};

  private readonly kind: "parking" | "venue";

  constructor(file?: string, kind: "parking" | "venue" = "parking") {
    this.file = file;
    this.kind = kind;
  }

  /** One live count per site (sites without a usable count are skipped). */
  record(sites: ParkingSite[], now = Date.now()): void {
    // the hour on the clock of each site, and one conversion per zone
    const times = new Map<string, ReturnType<typeof weekHour>>();
    for (const site of sites) {
      const share = shareTaken(site);
      if (share === undefined) continue;
      const zone = zoneAt(site.lngLat);
      const time = times.get(zone) ?? weekHour(now, zone);
      times.set(zone, time);
      this.recordValue(site.id, share, time);
    }
  }

  /** A timestamped reading (people or share taken), in the site's own hour, counted once. */
  recordCount(id: string, count: number, timestamp: number, timeZone: string): void {
    if ((this.sites.get(id)?.lastReading ?? 0) >= timestamp) return;
    this.recordValue(id, count, weekHour(timestamp, timeZone), timestamp);
  }

  private recordValue(
    id: string,
    reading: number,
    { day, hour, date }: ReturnType<typeof weekHour>,
    timestamp?: number,
  ): void {
    const slot = day * 24 + hour;
    let entry = this.sites.get(id);
    if (!entry) {
      entry = { since: date, hours: [] };
      this.sites.set(id, entry);
    }
    if (timestamp !== undefined) entry.lastReading = timestamp;
    let h = entry.hours[slot];
    if (!h) {
      h = { sum: 0, weight: 0, days: 0, day: date, daySum: 0, dayN: 0 };
      entry.hours[slot] = h;
    }
    if (h.day !== date) {
      // the earlier day is complete: its mean joins the pattern
      if (h.dayN) {
        h.sum = h.sum * DECAY + h.daySum / h.dayN;
        h.weight = h.weight * DECAY + 1;
        h.days = Math.min(h.days + 1, 9999);
      }
      h.day = date;
      h.daySum = 0;
      h.dayN = 0;
    }
    h.daySum += reading;
    h.dayN += 1;
    this.dirty = true;
  }

  typical(id: string, timeZone: string, now = Date.now()): WeeklyOccupancy | undefined {
    const entry = this.sites.get(id);
    if (!entry) return undefined;
    const today = weekHour(now, timeZone).date;
    let any = false;
    const week = Array.from({ length: 7 }, (_, d) =>
      Array.from({ length: 24 }, (_, hr) => {
        const h = entry.hours[d * 24 + hr];
        if (!h) return null;
        const { mean, days } = typicalOf(h, today);
        if (days < MIN_DAYS) return null;
        any = true;
        return Math.round(this.kind === "parking" ? mean * 100 : mean);
      }),
    );
    return any ? { id, week, since: entry.since } : undefined;
  }

  get size(): number {
    return this.sites.size;
  }

  /** Rows of [slot, sum, weight, days, day, daySum, dayN] per site; numbers rounded. */
  serialize(): string {
    const r = (v: number) => Math.round(v * 1e4) / 1e4;
    const out: Record<
      string,
      { since: string; lastReading?: number; h: Array<[number, ...unknown[]]> }
    > = {};
    for (const [id, site] of this.sites) {
      const h: Array<[number, ...unknown[]]> = [];
      site.hours.forEach((x, slot) => {
        if (x) h.push([slot, r(x.sum), r(x.weight), x.days, x.day, r(x.daySum), x.dayN]);
      });
      out[id] = { since: site.since, lastReading: site.lastReading, h };
    }
    return JSON.stringify({ v: 1, sites: out });
  }

  load(json: string): void {
    const data = JSON.parse(json) as {
      v?: number;
      sites?: Record<string, { since: string; lastReading?: number; h: unknown[][] }>;
    };
    if (data.v !== 1 || !data.sites) return;
    for (const [id, site] of Object.entries(data.sites)) {
      const hours: Array<Hour | undefined> = [];
      for (const row of site.h) {
        const [slot, sum, weight, days, day, daySum, dayN] = row as [
          number,
          number,
          number,
          number,
          string,
          number,
          number,
        ];
        if (!(slot >= 0 && slot < HOURS)) continue;
        hours[slot] = { sum, weight, days, day, daySum, dayN };
      }
      this.sites.set(id, { since: site.since, lastReading: site.lastReading, hours });
    }
  }

  /** Loads the saved history, then saves it every 15 minutes while it changes. */
  start(log: (msg: string) => void): void {
    this.log = log;
    const file = this.file;
    if (!file) return;
    if (existsSync(file))
      try {
        this.load(readFileSync(file, "utf8"));
        log(`${this.kind} history: ${this.sites.size} sites loaded`);
      } catch (err) {
        log(`${this.kind} history unreadable, starting afresh: ${String(err)}`);
      }
    setInterval(() => this.save(), 15 * 60_000).unref();
  }

  save(): void {
    if (!this.file || !this.dirty) return;
    try {
      writeFileSync(`${this.file}.part`, this.serialize());
      renameSync(`${this.file}.part`, this.file);
      this.dirty = false;
    } catch (err) {
      // a full disk costs the counts since the last save, not the service
      this.log(`${this.kind} history not saved: ${String(err)}`);
    }
  }
}
