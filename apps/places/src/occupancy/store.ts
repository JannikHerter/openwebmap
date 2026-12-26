import type { OccupancyResponse, VenueOccupancy } from "@openwebmap/shared";
import type { Feed } from "@openwebmap/shared/feeds";
import { feedOf, type PlacesFeedId } from "../feeds.ts";
import { OccupancyHistory } from "../occupancy-history.ts";

/**
 * How busy a place is, from counts its operator publishes as open data (no visitor data).
 * A publisher is an adapter with its feed's format and which OSM object each sensor stands
 * for. The apps know none of it: they look up the place on the card in `snapshot()`.
 * Car parks have a store of their own (parking.ts) and share the history and the chart.
 */

export interface OccupancyReading {
  /** The feed's id of the sensor or venue. */
  id: string;
  /** When it was counted (epoch ms). */
  at: number;
  count: number;
  /** The publisher's own scale, e.g. 2 of 4. */
  level?: { value: number; of: number };
}

export interface OccupancyPublisher {
  /** Prefix of its venues in the history file, and its name in the log. */
  id: string;
  /** Its line in `/v1/sources`. */
  feed: PlacesFeedId;
  /** Whom to credit, with the licence: "Stadt … (CC BY 4.0)". Shown on the card as it is. */
  source: string;
  timeZone: string;
  url: string;
  /** How often the feed is asked. A reading counts as live for two of these. */
  intervalMs: number;
  /** Feed id → OSM object, "w10696509". Exact objects only, never a match by name. */
  venues: ReadonlyMap<string, string>;
  /** Pure: the feed's well-formed readings. */
  parse(body: string): OccupancyReading[];
}

export class OccupancyStore {
  private readonly latest = new Map<string, OccupancyReading>();
  private readonly publishers: OccupancyPublisher[];
  private readonly status: Map<OccupancyPublisher, Feed>;
  readonly history: OccupancyHistory;

  constructor(publishers: OccupancyPublisher[], file?: string) {
    this.publishers = publishers;
    this.status = new Map(publishers.map((p) => [p, feedOf(p.feed)]));
    this.history = new OccupancyHistory(file, "venue");
  }

  ingest(publisher: OccupancyPublisher, body: string, now = Date.now()): void {
    const { id: prefix, venues, timeZone } = publisher;
    const readings = publisher
      .parse(body)
      .filter((r) => venues.has(r.id) && r.at <= now && now < until(publisher, r));
    if (!readings.length) throw new Error("no fresh readings");
    for (const reading of readings) {
      const key = `${prefix}:${reading.id}`;
      if ((this.latest.get(key)?.at ?? 0) >= reading.at) continue;
      this.latest.set(key, reading);
      this.history.recordCount(key, reading.count, reading.at, timeZone);
    }
    const dataAt = Math.max(...readings.map((r) => r.at));
    this.status.get(publisher)?.ok(readings.length, { at: now, dataAt });
  }

  feeds(): Feed[] {
    return [...this.status.values()];
  }

  /** Every venue at once, so a request never says which card someone opened. */
  snapshot(now = Date.now()): OccupancyResponse {
    const venues: Record<string, VenueOccupancy> = {};
    for (const publisher of this.publishers) {
      const { source, timeZone } = publisher;
      for (const [id, osm] of publisher.venues) {
        const key = `${publisher.id}:${id}`;
        const last = this.latest.get(key);
        const live = last &&
          now < until(publisher, last) && {
            updated: new Date(last.at).toISOString(),
            until: new Date(until(publisher, last)).toISOString(),
            count: last.count,
            ...(last.level ? { level: last.level } : {}),
          };
        const typical = this.history.typical(key, timeZone, now);
        if (!live && !typical) continue;
        venues[osm] = {
          source,
          timeZone,
          ...(live ? { live } : {}),
          ...(typical ? { typical } : {}),
        };
      }
    }
    return { venues };
  }

  start(userAgent: string, log: (msg: string) => void): void {
    this.history.start(log);
    for (const publisher of this.publishers) {
      const poll = async () => {
        try {
          const res = await fetch(publisher.url, {
            headers: { "User-Agent": userAgent },
            signal: AbortSignal.timeout(20_000),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          this.ingest(publisher, await res.text());
        } catch (err) {
          this.status.get(publisher)?.fail(err);
          log(`occupancy ${publisher.id}: ${String(err)}`);
        }
      };
      void poll();
      setInterval(poll, publisher.intervalMs).unref();
    }
  }
}

const until = (publisher: OccupancyPublisher, reading: OccupancyReading) =>
  reading.at + 2 * publisher.intervalMs;
