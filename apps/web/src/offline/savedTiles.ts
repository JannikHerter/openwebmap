import { isCoarserTile } from "@openwebmap/shared/coarser-tile";
import { PMTiles, type RangeResponse, type Source } from "pmtiles";
import { IndexCache } from "../map/pmtiles.ts";
import { rangeKey } from "./ranges.ts";

/**
 * Tiles from the areas saved for offline use, whichever version of the archive they hold. The
 * service worker (public/sw.js) answers with a single version per archive, as byte ranges of two
 * don't fit together, but areas are saved months apart. So the others are read here, each version
 * with an index of its own: tiles of two versions go next to each other, only the parts of one
 * tile must be of the same. When the connection returns, savedMap.ts reopens the live archive.
 */

/** The areas' copies of one byte range, from the area saved last to the first. */
async function savedRanges(url: string, offset: number, length: number): Promise<Response[]> {
  if (typeof caches === "undefined") return [];
  const key = rangeKey(url.split("?")[0] as string, `bytes=${offset}-${offset + length - 1}`);
  const areas = (await caches.keys()).filter((name) => name.startsWith("owm-area-")).reverse();
  const copies = await Promise.all(
    areas.map(async (cacheName) => {
      // one that is still downloading (newCacheId), as in the service worker's savedAreas
      const partial =
        cacheName.startsWith("owm-area-update-") &&
        !(await caches.match("/__owm/complete", { cacheName }));
      return partial ? undefined : caches.match(key, { cacheName });
    }),
  );
  return copies.filter((copy) => copy !== undefined);
}

const versionOf = (copy: Response) => copy.headers.get("etag") ?? "";

/** The versions (ETags) of an archive that the saved areas hold, by the header each one has. */
async function savedVersions(url: string): Promise<string[]> {
  return [...new Set((await savedRanges(url, 0, 16384)).map(versionOf))];
}

/** One saved version of an archive, straight from the areas' caches. */
class SavedSource implements Source {
  private readonly url: string;
  private readonly version: string;

  constructor(url: string, version: string) {
    this.url = url;
    this.version = version;
  }

  getKey() {
    return `${this.url}#${this.version}`;
  }

  async getBytes(offset: number, length: number, signal?: AbortSignal): Promise<RangeResponse> {
    const copies = await savedRanges(this.url, offset, length);
    signal?.throwIfAborted();
    const copy = copies.find((c) => versionOf(c) === this.version);
    if (!copy) throw new Error("this part of the map isn't saved");
    return { data: await copy.arrayBuffer(), etag: this.version };
  }
}

const archives = new Map<string, PMTiles>();

/** The tile as an area has it. Empty: a saved version knows that there is none, and no other has one. */
export async function savedTile(tileUrl: string, signal: AbortSignal) {
  const [, url, z, x, y] = /^pmtiles:\/\/(.+)\/(\d+)\/(\d+)\/(\d+)$/.exec(tileUrl) ?? [];
  if (!url) return undefined;
  // left out or empty in one version, another may have it
  let coarser: { data: Uint8Array } | undefined;
  let empty: { data: Uint8Array } | undefined;
  for (const version of await savedVersions(url).catch(() => [])) {
    const source = new SavedSource(url, version);
    const archive = archives.get(source.getKey()) ?? new PMTiles(source, new IndexCache());
    archives.set(source.getKey(), archive);
    // null: a part of it isn't saved
    const tile = await archive.getZxy(Number(z), Number(x), Number(y), signal).catch(() => null);
    signal.throwIfAborted();
    if (!tile?.data.byteLength) {
      if (tile !== null) {
        const { minZoom, maxZoom } = await archive.getHeader();
        if (minZoom <= Number(z) && Number(z) <= maxZoom) empty = { data: new Uint8Array() };
      }
      continue;
    }
    const saved = { data: new Uint8Array(tile.data) };
    if (!isCoarserTile(saved.data)) return saved;
    coarser = saved;
  }
  return coarser ?? empty;
}
