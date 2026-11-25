import { validTile } from "./imagery.ts";

/**
 * Where street-level pictures exist: Panoramax's own vector tiles (sequences and pictures),
 * fetched here and cached so browsers only talk to us. From the OpenStreetMap France
 * instance, which answers fast and holds most pictures of our region; the federated
 * catalogue's tiles time out.
 */
export const STREET_TILES = "https://panoramax.openstreetmap.fr/api/map";
export const STREET_TILES_MIN_ZOOM = 8;
/** Panoramax builds tiles up to 15; the map overzooms them. */
export const STREET_TILES_MAX_ZOOM = 15;
const TTL_MS = 6 * 3600_000;
const MAX_CACHED = 4000;
const PARALLEL = 4;
/** Our region (TILES_BBOX in scripts/data/regions.sh): no proxying the rest of the world. */
const REGION = { west: 2.5, south: 47.2, east: 15.1, north: 55.1 };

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

  private async download(key: string): Promise<StreetTile> {
    while (this.active >= PARALLEL) await new Promise<void>((r) => this.waiting.push(r));
    this.active += 1;
    try {
      const res = await this.fetchImpl(`${STREET_TILES}/${key}.mvt`, {
        headers: { "user-agent": this.userAgent },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return { status: "error" };
      return { status: "ok", body: new Uint8Array(await res.arrayBuffer()) };
    } catch {
      return { status: "error" };
    } finally {
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }
}
