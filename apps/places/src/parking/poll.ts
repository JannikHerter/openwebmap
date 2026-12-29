import { Feed } from "@openwebmap/shared/feeds";
import { zoneAt } from "@openwebmap/shared/zone-at";
import { type OccupancyHistory, shareTaken } from "../occupancy-history.ts";
import { readCapped } from "../proxy.ts";
import { type Count, counts, expiresAt, instant, type ParkingFeed } from "./readings.ts";

/** Each publisher has an independent timer and failure state. No per-user requests. */
export class ParkingPoll {
  readonly feed: Feed;
  readonly source: ParkingFeed;
  current: Count[] = [];
  private retryAt = 0;

  constructor(source: ParkingFeed) {
    this.source = source;
    const { id, country, publisher, license, homepage } = source;
    this.feed = new Feed({
      id: `parking-${id}`,
      country,
      publisher,
      license,
      homepage,
      attribution: publisher,
      name: `${publisher} – parking`,
      provides: ["parking"],
      pollIntervalS: (source.minutes ?? 5) * 60,
    });
  }

  refresh(fetchImpl: typeof fetch, userAgent: string, history?: OccupancyHistory) {
    if (Date.now() < this.retryAt) return Promise.resolve();
    return this.feed.watch(async () => {
      const signal = AbortSignal.timeout(45_000);
      const text = async (url: string) => {
        const headers: Record<string, string> = { "user-agent": userAgent };
        if (this.source.id === "fintraffic") headers["Digitraffic-User"] = "OpenWebMap/1.0";
        const res = await fetchImpl(url, { headers, signal });
        // STAR's domain-wide daily limit gives the reset time in JSON, without Retry-After.
        if (this.source.id === "star" && res.status === 429) {
          try {
            const body = await readCapped(res, 4096);
            const reset = body && instant(JSON.parse(body.toString())?.reset_time);
            if (reset && reset > Date.now() && reset <= Date.now() + 86_400_000)
              this.retryAt = reset;
          } catch {
            // Without a usable reset, report the 429 and keep the normal interval.
          }
        }
        if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
        const body = await readCapped(res, 4 * 1024 * 1024);
        if (!body) throw new Error("Parking response too large");
        return body.toString();
      };
      const rows = await this.source.load({
        text,
        json: async (url) => JSON.parse(await text(url)),
      });
      const now = Date.now();
      const next = Array.isArray(rows) ? counts(this.source, rows, now) : [];
      // A successful bulletin also withdraws counters, for instance at closing time.
      this.current = next;
      if (!Array.isArray(rows) && expiresAt(this.source, rows.closedAt, now) > now)
        return this.feed.ok(0, { dataAt: rows.closedAt });
      if (!next.length) throw new Error("No current public car counts");
      let newest = 0;
      for (const { site } of next) {
        const at = Date.parse(site.updated ?? "");
        newest = Math.max(newest, at);
        const share = shareTaken(site);
        // Each ODbL feed is distributed as a separate snapshot, without derived history.
        if (history && share !== undefined && this.source.license !== "ODbL 1.0")
          history.recordCount(site.id, share, at, zoneAt(site.lngLat));
      }
      this.feed.ok(next.length, { dataAt: newest });
    });
  }
}
