import type { StreetLink, StreetPicture, StreetPictureRef } from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { licenseUrl } from "@openwebmap/shared/licenses";
import { commonsSearch } from "./media.ts";
import { allowedSource, allowFederatedHosts, proxyUrl } from "./proxy.ts";
import { formatLicense, openLicense } from "./sources.ts";
import { commonsPanoramas } from "./street-commons.ts";

/**
 * Street-level pictures from Panoramax (open, mostly CC BY-SA), and where it has no 360°
 * picture also Wikimedia Commons' (street-commons.ts). The browser only talks to us:
 * metadata is fetched here and images go through the signed image proxy.
 *
 * api.panoramax.xyz is the federation's catalogue: it lists the pictures of every instance
 * (OSM-FR, OSM Belgium, the Dutch test instance with Amsterdam's panoramas, private ones in
 * Germany…), each picture's files stay on its instance.
 */

const API = "https://api.panoramax.xyz/api";
const SEARCH_RADIUS_M = 150;
/** Searched first: in a dense area 150 m hold more pictures than one answer lists. */
const CLOSE_RADIUS_M = 30;
const SEARCH_LIMIT = 100;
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
  asset_templates?: { tiles?: { href?: string } };
  providers?: Array<{ name?: string }>;
  links?: Array<{
    rel?: string;
    id?: string;
    href?: string;
    datetime?: string;
    geometry?: { coordinates?: [number, number] };
  }>;
}

export interface PanoramaxInstance {
  url?: string;
  configuration?: { license?: { id?: string } };
}

/**
 * The hosts of the federation's instances whose default licence is open: their pictures
 * may go through our image proxy (on top of the fixed list in proxy.ts).
 */
export function instanceHosts(json: { instances?: PanoramaxInstance[] }): string[] {
  const hosts: string[] = [];
  for (const instance of json.instances ?? []) {
    if (!openLicense(instance.configuration?.license?.id ?? "")) continue;
    try {
      const url = new URL(instance.url ?? "");
      // a real domain over https, not an address in someone's network
      if (url.protocol !== "https:" || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)) continue;
      hosts.push(url.hostname.toLowerCase());
    } catch {}
  }
  return hosts;
}

/** Loads the instance list into the proxy's allow list; call at start and once a day. */
export async function refreshPanoramaxInstances(
  fetchJson: (url: string) => Promise<unknown>,
): Promise<number> {
  const hosts = instanceHosts((await fetchJson(`${API}/instances`)) as never);
  if (hosts.length) allowFederatedHosts(hosts);
  return hosts.length;
}

/** A neighbour link with a valid id and position. */
function streetLink(
  link: NonNullable<PanoramaxItem["links"]>[number],
  collection: string | undefined,
): StreetLink | undefined {
  const id = link.id;
  // related pictures name their collection in the link: /collections/<id>/items/<id>
  const coll = collection ?? link.href?.match(/\/collections\/([0-9a-f-]{36})\/items\//i)?.[1];
  const pos = link.geometry?.coordinates;
  if (!id || !coll || !validRef(coll, id) || !pos) return undefined;
  if (!Number.isFinite(pos[0]) || !Number.isFinite(pos[1])) return undefined;
  const out: StreetLink = { collection: coll, id, lngLat: [pos[0], pos[1]] };
  if (link.datetime) out.takenAt = link.datetime;
  return out;
}

const MAX_RELATED = 24;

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
  if (!openLicense(item.properties?.license)) return undefined;
  const picture: StreetPicture = {
    id,
    collection,
    lngLat: [lngLat[0], lngLat[1]],
    url: imageUrl(src),
    panorama: item.properties?.["pers:interior_orientation"]?.field_of_view === 360,
    source: "Panoramax",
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
    const link = item.links?.find((l) => l.rel === rel);
    const neighbour = link && streetLink(link, collection);
    if (neighbour) picture[rel] = neighbour;
  }
  const related = (item.links ?? [])
    .filter((l) => l.rel === "related")
    .flatMap((l) => streetLink(l, undefined) ?? [])
    .slice(0, MAX_RELATED);
  if (related.length) picture.related = related;
  // full resolution as tiles (360° pictures): served by /v1/street/…/tiles/<col>/<row>
  const tiles = tileGrid(item);
  if (picture.panorama && tiles && tileSource(item, 0, 0)) picture.tiles = tiles;
  return picture;
}

type TileMatrixSets = Record<
  string,
  { tileMatrix?: Array<{ matrixWidth?: number; matrixHeight?: number }> }
>;

/** The picture's full-resolution tile grid, if it is a sane one. */
function tileGrid(item: PanoramaxItem): { cols: number; rows: number } | undefined {
  const sets = (item.properties as { "tiles:tile_matrix_sets"?: TileMatrixSets } | undefined)?.[
    "tiles:tile_matrix_sets"
  ];
  const level = sets ? Object.values(sets)[0]?.tileMatrix?.[0] : undefined;
  const cols = level?.matrixWidth ?? 0;
  const rows = level?.matrixHeight ?? 0;
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) return undefined;
  // Some 12,288 × 6,144 panoramas (e.g. IGN) use 16 × 8 tiles of 768 pixels.
  return cols * rows <= 64 || (cols === 16 && rows === 8) ? { cols, rows } : undefined;
}

/** One full-resolution tile of a picture (its `tiles` template), or undefined. */
export function tileSource(item: PanoramaxItem, col: number, row: number): string | undefined {
  const template = item.asset_templates?.tiles?.href;
  const grid = tileGrid(item);
  if (!template || !grid || col < 0 || row < 0 || col >= grid.cols || row >= grid.rows)
    return undefined;
  const src = template.replace("{TileCol}", String(col)).replace("{TileRow}", String(row));
  return allowedSource(src) && openLicense(item.properties?.license) ? src : undefined;
}

/**
 * The closest picture, preferring recent ones: five years count as much as 25 m. A 360°
 * picture counts 10 m closer (it shows the place whichever way it was taken), MapComplete's
 * uploads 30 m further (close-ups of a bench or a defibrillator, not the street).
 */
export function nearestPicture(
  pictures: StreetPicture[],
  target: [number, number],
  now = Date.now(),
): StreetPicture | undefined {
  const score = (p: StreetPicture) => {
    const age = p.takenAt ? (now - Date.parse(p.takenAt)) / (365 * 86_400_000) : 10;
    const closeUp = p.url.includes(encodeURIComponent("https://panoramax.mapcomplete.org/"));
    return (
      distanceM(p.lngLat, target) +
      Math.max(0, age) * 5 -
      (p.panorama ? 10 : 0) +
      (closeUp ? 30 : 0)
    );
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

/** `west,south,east,north` of a square `radius` metres around a point. */
export function bboxAround(lon: number, lat: number, radius: number): string {
  const dLat = radius / 111_320;
  const dLon = radius / (111_320 * Math.cos((lat * Math.PI) / 180));
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((v) => v.toFixed(6)).join(",");
}

export interface StreetDeps {
  userAgent: string;
  secret: string;
  publicPrefix: string;
  fetchJson?: (url: string) => Promise<unknown>;
  /** Starts fetching a picture's file that the viewer asks for next (`ImageCache.warm`). */
  warm?: (src: string) => void;
}

export class StreetPictures {
  private readonly cache = new Map<string, { at: number; value: StreetPicture | null }>();
  private readonly fetchJson: (url: string, timeout?: number) => Promise<unknown>;
  private readonly imageUrl: (src: string) => string;
  private readonly warm: ((src: string) => void) | undefined;

  constructor(deps: StreetDeps) {
    this.warm = deps.warm;
    this.imageUrl = (src) => proxyUrl(deps.publicPrefix, deps.secret, src);
    this.fetchJson =
      deps.fetchJson ??
      (async (url, timeout = 15_000) => {
        const res = await fetch(url, {
          headers: { "user-agent": deps.userAgent, accept: "application/json" },
          signal: AbortSignal.timeout(timeout),
        });
        if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
        return res.json();
      });
  }

  private readonly views = new Map<string, { until: number; pictures: Promise<StreetPicture[]> }>();

  /**
   * Individual dots near the map centre. The vector tiles have no licence or image URL,
   * and no Commons photos. Keep the signed pictures so opening a dot needs no new search.
   * Snapped centres share one request per source, including while it is in flight.
   */
  viewpoints(lon: number, lat: number, close: boolean): Promise<StreetPicture[]> {
    const grid = close ? 2000 : 1000;
    const x = Math.round(lon * grid) / grid;
    const y = Math.round(lat * grid) / grid;
    // Narrow the box at high zoom so dense sequences don't exhaust the result limit.
    const radius = close ? 70 : 180;
    const key = `${x},${y},${radius}`;
    const hit = this.views.get(key);
    if (hit && Date.now() < hit.until) return hit.pictures;
    // Leave time for the other source's answer before the phone's request times out.
    const fetchJson = (url: string) => this.fetchJson(url, 8000);
    const panoramax = fetchJson(
      `${API}/search?bbox=${bboxAround(x, y, radius)}&limit=${SEARCH_LIMIT}`,
    ).then((json) =>
      ((json as { features?: PanoramaxItem[] }).features ?? []).flatMap(
        (f) => parseStreetItem(f, this.imageUrl) ?? [],
      ),
    );
    const commons = commonsPanoramas((url) => commonsSearch(url, fetchJson), x, y, this.imageUrl, [
      radius,
    ]);
    const view = {
      until: Date.now() + TTL_MS,
      pictures: Promise.allSettled([panoramax, commons]).then((answers) => {
        const pictures = answers
          .flatMap((a) => (a.status === "fulfilled" ? a.value : []))
          .filter(
            (p) =>
              p.license &&
              (licenseUrl(p.license)?.startsWith("https://creativecommons.org/") ||
                /^(etalab-2\.0|Public domain)$/i.test(p.license)) &&
              p.lngLat.every(Number.isFinite) &&
              distanceM(p.lngLat, [x, y]) <= radius,
          );
        if (answers.some((a) => a.status === "rejected")) {
          view.until = Date.now() + 60_000;
          if (!pictures.length) throw new Error("street sources unavailable");
        }
        return pictures;
      }),
    };
    // These entries hold up to 100 Panoramax and 50 Commons pictures each.
    this.views.delete(key);
    if (this.views.size >= 128) this.views.delete(this.views.keys().next().value as string);
    this.views.set(key, view);
    return view.pictures;
  }

  /**
   * Best picture near a point (positions are rounded to ~10 m for caching). Any picture in
   * a box around it, not Panoramax's `place_position`: that one only finds pictures looking
   * at the point and missed most flat ones (Berlin Mitte had none). Without a 360° picture
   * from Panoramax, Wikimedia Commons' 360° pictures compete too.
   */
  near(lon: number, lat: number): Promise<StreetPicture | null> {
    const x = Number(lon.toFixed(4));
    const y = Number(lat.toFixed(4));
    return this.cached(`near:${x},${y}`, async () => {
      const { best: found, panoramas } = await this.panoramaxNear(x, y, [lon, lat]);
      // the item has the neighbours and tiles the search result lacks
      const item = found && this.byId(found).catch(() => null);
      if (panoramas) {
        // this one it is: its file arrives while the item is looked up
        const src = found && new URL(found.url, "http://x").searchParams.get("src");
        if (src) this.warm?.(src);
        return (await item) ?? found ?? null;
      }
      // Commons being down leaves Panoramax' answer
      const [whole, commons] = await Promise.all([
        item,
        commonsPanoramas(this.fetchJson, x, y, this.imageUrl).catch(() => []),
      ]);
      const best = whole ?? found;
      return nearestPicture([...(best ? [best] : []), ...commons], [lon, lat]) ?? best ?? null;
    });
  }

  /**
   * The best Panoramax picture as the search lists it, and whether there are 360° ones within
   * 150 m (then Commons isn't asked). Searched within 30 m, and within 150 m unless the close
   * search had a 360°.
   */
  private async panoramaxNear(
    x: number,
    y: number,
    target: [number, number],
  ): Promise<{ best?: StreetPicture; panoramas: boolean }> {
    const pictures: StreetPicture[] = [];
    // a box's corners are further away than its radius
    const panorama = (p: StreetPicture) =>
      p.panorama && distanceM(p.lngLat, target) <= SEARCH_RADIUS_M;
    for (const radius of [CLOSE_RADIUS_M, SEARCH_RADIUS_M]) {
      let json: { features?: PanoramaxItem[] };
      try {
        json = (await this.fetchJson(
          `${API}/search?bbox=${bboxAround(x, y, radius)}&limit=${SEARCH_LIMIT}`,
        )) as { features?: PanoramaxItem[] };
      } catch (err) {
        // the wider search failing leaves what the close one found
        if (!pictures.length) throw err;
        break;
      }
      // the close ones too: 150 m in a dense area hold more pictures than one answer lists
      pictures.push(
        ...(json.features ?? []).flatMap((f) => parseStreetItem(f, this.imageUrl) ?? []),
      );
      if (pictures.some(panorama)) break;
    }
    const best = nearestPicture(pictures, target);
    return { ...(best ? { best } : {}), panoramas: pictures.some(panorama) };
  }

  /** With its neighbours and tiles: search results don't list the other sequences. */
  async byId(ref: StreetPictureRef): Promise<StreetPicture | null> {
    const item = await this.item(ref);
    return item ? (parseStreetItem(item, this.imageUrl) ?? null) : null;
  }

  /** Where one full-resolution tile of a 360° picture is, if it has them. */
  async tile(ref: StreetPictureRef, col: number, row: number): Promise<string | undefined> {
    const item = await this.item(ref);
    return item ? tileSource(item, col, row) : undefined;
  }

  private readonly items = new Map<string, { at: number; value: PanoramaxItem | null }>();
  /**
   * Lookups under way: a picture asked for again meanwhile (the viewer looks the next one up
   * ahead, stops when one turns, and then one steps there after all) waits for the same one.
   */
  private readonly pending = new Map<string, Promise<PanoramaxItem | null>>();

  private async item(ref: StreetPictureRef): Promise<PanoramaxItem | null> {
    const key = `${ref.collection}/${ref.id}`;
    const hit = this.items.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    let pending = this.pending.get(key);
    if (!pending) {
      pending = this.fetchItem(ref, key).finally(() => this.pending.delete(key));
      this.pending.set(key, pending);
    }
    return pending;
  }

  private async fetchItem(
    { collection, id }: StreetPictureRef,
    key: string,
  ): Promise<PanoramaxItem | null> {
    const value = (await this.fetchJson(
      `${API}/collections/${collection}/items/${id}`,
    )) as PanoramaxItem | null;
    if (this.items.size >= MAX_CACHED) {
      const oldest = this.items.keys().next().value;
      if (oldest !== undefined) this.items.delete(oldest);
    }
    this.items.set(key, { at: Date.now(), value });
    return value;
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
