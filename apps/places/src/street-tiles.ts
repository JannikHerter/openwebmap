import { validTile } from "./imagery.ts";

/**
 * Where street-level pictures exist: Panoramax's own vector tiles (sequences and pictures),
 * fetched here and cached so browsers only talk to us. From the federation's catalogue,
 * which has every instance's pictures (OSM-FR alone missed Amsterdam's and Riedlingen's and
 * half of Brussels'); OSM-FR's own tiles when the catalogue fails (it timed out in 2026-11,
 * answered as fast as OSM-FR on 2026-12-06).
 */
export const STREET_TILES = "https://api.panoramax.xyz/api/map";
export const STREET_TILES_FALLBACK = "https://panoramax.openstreetmap.fr/api/map";
/** The web app draws coverage from zoom 10 on (StreetPhotosLayer). */
export const STREET_TILES_MIN_ZOOM = 10;
/** Panoramax builds tiles up to 15; the map overzooms them. */
export const STREET_TILES_MAX_ZOOM = 15;
const TTL_MS = 6 * 3600_000;
const MAX_CACHED = 4000;
const PARALLEL = 4;
/** Our region (TILES_BBOX in scripts/data/regions.sh): no proxying the rest of the world. */
const REGION = { west: 2.5, south: 45.8, east: 17.2, north: 55.1 };

const lon = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const lat = (y: number, z: number) =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

export function inRegion(z: number, x: number, y: number): boolean {
  if (!validTile(z, x, y)) return false;
  return (
    lon(x + 1, z) > REGION.west &&
    lon(x, z) < REGION.east &&
    lat(y + 1, z) < REGION.north &&
    lat(y, z) > REGION.south
  );
}

export type StreetTile = { status: "ok"; body: Uint8Array } | { status: "none" | "error" };

const MAX_WAITING = 50;
/** Consecutive failures before pausing, and for how long. */
const PAUSE_AFTER = 5;
const PAUSE_MS = 60_000;

export class StreetTiles {
  private readonly cache = new Map<string, { at: number; body: Uint8Array }>();
  private readonly inflight = new Map<string, Promise<StreetTile>>();
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;

  constructor(userAgent: string, fetchImpl: typeof fetch = globalThis.fetch) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
  }

  async get(z: number, x: number, y: number): Promise<StreetTile> {
    if (z < STREET_TILES_MIN_ZOOM || z > STREET_TILES_MAX_ZOOM || !inRegion(z, x, y))
      return { status: "none" };
    const key = `${z}/${x}/${y}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return { status: "ok", body: hit.body };
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.download(key).finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    const result = await pending;
    if (result.status === "ok") {
      this.cache.delete(key);
      if (this.cache.size >= MAX_CACHED) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(key, { at: Date.now(), body: result.body });
    }
    return result;
  }

  /** Panoramax down: answer at once for a while instead of queueing behind timeouts. */
  private pausedUntil = 0;
  private failures = 0;
  /** The catalogue failing: straight to OSM-FR for a while instead of 8 s per tile. */
  private catalogueFailures = 0;
  private skipCatalogueUntil = 0;

  private async download(key: string): Promise<StreetTile> {
    if (Date.now() < this.pausedUntil) return { status: "error" };
    // a view asks for a few dozen tiles; more waiting means the upstream is stuck
    if (this.waiting.length >= MAX_WAITING) return { status: "error" };
    while (this.active >= PARALLEL) await new Promise<void>((r) => this.waiting.push(r));
    this.active += 1;
    try {
      let res: Response;
      try {
        if (Date.now() < this.skipCatalogueUntil) throw new Error("catalogue paused");
        try {
          res = await this.fetchImpl(`${STREET_TILES}/${key}.mvt`, {
            headers: { "user-agent": this.userAgent },
            signal: AbortSignal.timeout(8_000),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          this.catalogueFailures = 0;
        } catch (err) {
          if (++this.catalogueFailures >= PAUSE_AFTER) {
            this.skipCatalogueUntil = Date.now() + PAUSE_MS;
            this.catalogueFailures = 0;
          }
          throw err;
        }
      } catch {
        res = await this.fetchImpl(`${STREET_TILES_FALLBACK}/${key}.mvt`, {
          headers: { "user-agent": this.userAgent },
          signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      }
      this.failures = 0;
      return { status: "ok", body: new Uint8Array(await res.arrayBuffer()) };
    } catch (err) {
      this.failures += 1;
      if (this.failures >= PAUSE_AFTER) {
        this.pausedUntil = Date.now() + PAUSE_MS;
        this.failures = 0;
        console.warn(
          `${new Date().toISOString()} street tiles: Panoramax failing (${String(err)}), pausing ${PAUSE_MS / 1000} s`,
        );
      }
      return { status: "error" };
    } finally {
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }
}
