import type { StreetPicture, StreetPictureRef } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { allowedSource, proxyUrl } from "./proxy.ts";
import { formatLicense } from "./sources.ts";

/**
 * Street-level pictures from Panoramax (open, mostly CC BY-SA). The browser only talks to us:
 * metadata is fetched here and images go through the signed image proxy.
 */

const API = "https://api.panoramax.xyz/api";
const SEARCH_RADIUS_M = 150;
const TTL_MS = 6 * 3600_000;
const MAX_CACHED = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PanoramaxItem {
  id?: string;
  collection?: string;
  geometry?: { coordinates?: [number, number] };
  properties?: {
    datetime?: string;
    license?: string;
    "view:azimuth"?: number;
    "pers:interior_orientation"?: { field_of_view?: number };
  };
  assets?: { sd?: { href?: string } };
  providers?: Array<{ name?: string }>;
  links?: Array<{ rel?: string; id?: string }>;
}

export function validRef(collection: string, id: string): boolean {
  return UUID.test(collection) && UUID.test(id);
}

/** A Panoramax item as we serve it; undefined if incomplete or from a host we don't proxy. */
export function parseStreetItem(
  item: PanoramaxItem,
  imageUrl: (src: string) => string,
): StreetPicture | undefined {
  const { id, collection } = item;
  const lngLat = item.geometry?.coordinates;
  const src = item.assets?.sd?.href;
  if (!id || !collection || !lngLat || !src) return undefined;
  if (!validRef(collection, id) || !allowedSource(src)) return undefined;
  const picture: StreetPicture = {
    id,
    collection,
    lngLat: [lngLat[0], lngLat[1]],
    url: imageUrl(src),
    panorama: item.properties?.["pers:interior_orientation"]?.field_of_view === 360,
    sourceUrl: `https://api.panoramax.xyz/#focus=pic&pic=${id}`,
  };
  const { datetime, license } = item.properties ?? {};
  const azimuth = item.properties?.["view:azimuth"];
  if (datetime) picture.takenAt = datetime;
  if (license) picture.license = formatLicense(license);
  if (typeof azimuth === "number") picture.azimuth = azimuth;
  // the uploading account and, if different, the actual producer
  const authors = [...new Set((item.providers ?? []).flatMap((p) => p.name ?? []))];
  if (authors.length) picture.author = authors.join(" / ");
  for (const rel of ["prev", "next"] as const) {
    const neighbour = item.links?.find((l) => l.rel === rel)?.id;
    if (neighbour && UUID.test(neighbour)) picture[rel] = { collection, id: neighbour };
  }
  return picture;
}

/** The closest picture, preferring recent ones: five years count as much as 25 m. */
export function nearestPicture(
  pictures: StreetPicture[],
  target: [number, number],
  now = Date.now(),
): StreetPicture | undefined {
  const score = (p: StreetPicture) => {
    const age = p.takenAt ? (now - Date.parse(p.takenAt)) / (365 * 86_400_000) : 10;
    return distanceM(p.lngLat, target) + Math.max(0, age) * 5;
  };
  let best: StreetPicture | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const p of pictures) {
    if (distanceM(p.lngLat, target) > SEARCH_RADIUS_M) continue;
    const s = score(p);
    if (s < bestScore) {
      best = p;
      bestScore = s;
    }
  }
  return best;
}

export interface StreetDeps {
  userAgent: string;
  secret: string;
  publicPrefix: string;
  fetchJson?: (url: string) => Promise<unknown>;
}

export class StreetPictures {
  private readonly cache = new Map<string, { at: number; value: StreetPicture | null }>();
  private readonly fetchJson: (url: string) => Promise<unknown>;
  private readonly imageUrl: (src: string) => string;

  constructor(deps: StreetDeps) {
    this.imageUrl = (src) => proxyUrl(deps.publicPrefix, deps.secret, src);
    this.fetchJson =
      deps.fetchJson ??
      (async (url) => {
        const res = await fetch(url, {
          headers: { "user-agent": deps.userAgent, accept: "application/json" },
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
        return res.json();
      });
  }

  /** Best picture near a point (positions are rounded to ~10 m for caching). */
  near(lon: number, lat: number): Promise<StreetPicture | null> {
    const x = lon.toFixed(4);
    const y = lat.toFixed(4);
    return this.cached(`near:${x},${y}`, async () => {
      const json = (await this.fetchJson(
        `${API}/search?place_position=${x},${y}&place_distance=0-${SEARCH_RADIUS_M}&limit=20`,
      )) as { features?: PanoramaxItem[] };
      const pictures = (json.features ?? []).flatMap(
        (f) => parseStreetItem(f, this.imageUrl) ?? [],
      );
      return nearestPicture(pictures, [lon, lat]) ?? null;
    });
  }

  byId({ collection, id }: StreetPictureRef): Promise<StreetPicture | null> {
    return this.cached(`item:${id}`, async () => {
      const item = (await this.fetchJson(
        `${API}/collections/${collection}/items/${id}`,
      )) as PanoramaxItem;
      return parseStreetItem(item, this.imageUrl) ?? null;
    });
  }

  /** Failures are not cached, "nothing here" is. */
  private async cached(
    key: string,
    load: () => Promise<StreetPicture | null>,
  ): Promise<StreetPicture | null> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    const value = await load();
    if (this.cache.size >= MAX_CACHED) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }
}
