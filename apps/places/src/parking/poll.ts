import { Feed } from "@openwebmap/shared/feeds";
import { zoneAt } from "@openwebmap/shared/zone-at";
import { type OccupancyHistory, shareTaken } from "../occupancy-history.ts";
import { type Count, counts, type ParkingFeed } from "./readings.ts";

/** Each publisher has an independent timer and failure state. No per-user requests. */
export class ParkingPoll {
  readonly feed: Feed;
  readonly source: ParkingFeed;
  current: Count[] = [];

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
    return this.feed.watch(async () => {
      const signal = AbortSignal.timeout(45_000);
      const text = async (url: string, post?: object) => {
        const headers: Record<string, string> = { "user-agent": userAgent };
        if (this.source.id === "fintraffic") headers["Digitraffic-User"] = "OpenWebMap/1.0";
        if (post) headers["content-type"] = "application/json";
        const res = await fetchImpl(url, {
          headers,
          signal,
          ...(post && { method: "POST", body: JSON.stringify(post) }),
        });
        if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of res.body) {
          size += chunk.length;
          if (size > 4 * 1024 * 1024) throw new Error("Parking response too large");
          chunks.push(chunk);
        }
        return Buffer.concat(chunks).toString();
      };
      const rows = await this.source.load({
        text,
        json: async (url, post) => JSON.parse(await text(url, post)),
      });
      const next = counts(this.source, rows, Date.now());
      // A successful bulletin also withdraws counters, for instance at closing time.
      this.current = next;
      if (!next.length) throw new Error("No current public car counts");
      let newest = 0;
      for (const { site } of next) {
        const at = Date.parse(site.updated ?? "");
        newest = Math.max(newest, at);
        const share = shareTaken(site);
        // Keep the Nantes and VRN databases separate. No derived history.
        if (
          history &&
          share !== undefined &&
          this.source.id !== "nantes" &&
          this.source.id !== "vrn"
        )
          history.recordCount(site.id, share, at, zoneAt(site.lngLat));
      }
      this.feed.ok(next.length, { dataAt: newest });
    });
  }
}
