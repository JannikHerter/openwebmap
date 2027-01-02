import { findTile, PMTiles, type RangeResponse, type Source, zxyToTileId } from "pmtiles";
import { fetchPatiently } from "../lib/http.ts";

export const rangeKey = (url: string, range: string) =>
  `${url}?owm-range=${encodeURIComponent(range)}`;

interface Range {
  offset: number;
  length: number;
}

interface TileRange extends Range {
  // PMTiles can point many coordinates at the same bytes.
  callbacks: (() => void)[];
}

interface DownloadedRange {
  data: ArrayBuffer;
  offset: number;
  size: string;
  etag: string | null;
  type: string | null;
}

interface Batch extends Range {
  parts: TileRange[];
}

const MAX_BATCH = 512 * 1024;
/** The first range PMTiles reads. */
const HEADER = "bytes=0-16383";
const rangeHeader = ({ offset, length }: Range) => `bytes=${offset}-${offset + length - 1}`;

/** Join neighbours only. Even a one-byte gap belongs to something outside the area. */
function batches(ranges: TileRange[]): Batch[] {
  const result: Batch[] = [];
  for (const part of ranges.sort((a, b) => a.offset - b.offset)) {
    const last = result.at(-1);
    if (
      last &&
      last.offset + last.length === part.offset &&
      last.length + part.length <= MAX_BATCH
    ) {
      last.parts.push(part);
      last.length += part.length;
    } else {
      result.push({ offset: part.offset, length: part.length, parts: [part] });
    }
  }
  return result;
}

/** A private index for one save. PMTiles reads and decompresses the directories as usual.
 * Stop at the tile entry: the service worker needs the original compressed bytes. */
export class SavingSource implements Source {
  bytes = 0;
  private readonly url: string;
  private readonly cache: Cache;
  private readonly signal: AbortSignal;
  private readonly expected: string | undefined;
  private readonly resumed: boolean | undefined;
  private readonly archive: PMTiles;
  private readonly ranges = new Map<string, TileRange>();
  private readonly saved = new Set<string>();
  /** What an interrupted save left in the cache, by range, until it has been checked. */
  private readonly left = new Set<string | null>();
  private version?: { etag: string | null; size: string };

  /** `expected`: the only archive version (ETag) an update accepts. `resumed`: go on with an
   * interrupted save, whose ranges are in the cache. */
  constructor(
    url: string,
    cache: Cache,
    signal: AbortSignal,
    expected?: string,
    resumed?: boolean,
  ) {
    this.url = url;
    this.cache = cache;
    this.signal = signal;
    this.expected = expected;
    this.resumed = resumed;
    this.archive = new PMTiles(this);
  }

  getKey() {
    return this.url;
  }

  async locate([z, x, y]: [number, number, number], complete: () => void): Promise<void> {
    const header = await this.archive.getHeader();
    if (z < header.minZoom || z > header.maxZoom) return complete();
    const id = zxyToTileId(z, x, y);
    let offset = header.rootDirectoryOffset;
    let length = header.rootDirectoryLength;
    // Same root + up to three leaf levels as PMTiles.getZxy.
    for (let depth = 0; depth <= 3; depth++) {
      const directory = await this.archive.cache.getDirectory(this, offset, length, header);
      const entry = findTile(directory, id);
      if (!entry) return complete();
      length = entry.length;
      if (entry.runLength > 0) {
        offset = header.tileDataOffset + entry.offset;
        const key = rangeHeader({ offset, length });
        const range = this.ranges.get(key);
        if (range) range.callbacks.push(complete);
        else this.ranges.set(key, { offset, length, callbacks: [complete] });
        return;
      }
      offset = header.leafDirectoryOffset + entry.offset;
    }
    throw new Error("Maximum directory depth exceeded");
  }

  private async read(range: Range): Promise<DownloadedRange> {
    this.signal.throwIfAborted();
    const res = await fetchPatiently(this.url, {
      headers: { range: rangeHeader(range) },
      cache: "no-store",
      priority: "low", // the map on screen first
      signal: this.signal,
    });
    if (res.status !== 206) {
      void res.body?.cancel();
      throw new Error(`tile download: HTTP ${res.status}`);
    }
    const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(res.headers.get("content-range") ?? "");
    const size = match?.[3];
    const etag = res.headers.get("etag");
    // Only the initial 16 KiB probe may extend past EOF on a small archive.
    const length =
      range.offset === 0 && size !== "*" ? Math.min(range.length, Number(size)) : range.length;
    if (
      !size ||
      Number(match?.[1]) !== range.offset ||
      Number(match?.[2]) !== range.offset + length - 1 ||
      range.offset + length > Number(size) ||
      (this.expected && this.expected !== etag) ||
      (this.version && (this.version.size !== size || this.version.etag !== etag))
    ) {
      void res.body?.cancel();
      throw new Error("tile download: wrong range or archive version");
    }
    this.version = { size, etag };
    const data = await res.arrayBuffer();
    if (data.byteLength !== length) throw new Error("tile download: wrong length");
    return { data, offset: range.offset, size, etag, type: res.headers.get("content-type") };
  }

  private async store(part: Range, response: DownloadedRange) {
    this.signal.throwIfAborted();
    const key = rangeHeader(part);
    if (this.saved.has(key)) return;
    this.saved.add(key);
    const { data, size, etag, type } = response;
    const bytes = new Uint8Array(
      data,
      part.offset - response.offset,
      Math.min(part.length, data.byteLength),
    );
    const headers = new Headers({
      "content-range": `bytes ${part.offset}-${part.offset + bytes.length - 1}/${size}`,
      "content-length": String(bytes.length),
    });
    if (type) headers.set("content-type", type);
    if (etag) headers.set("etag", etag);
    await this.cache.put(rangeKey(this.url, key), new Response(bytes, { headers }));
    this.bytes += bytes.length;
  }

  /** Bytes of two archive versions don't fit together. So the header always comes from the server,
   * and if it isn't the version that was interrupted, everything of that one goes. It goes before
   * the new header is stored: whenever this stops, the header names the version of all the rest. */
  private async findLeft() {
    const etag = this.version?.etag;
    const header = await this.cache.match(rangeKey(this.url, HEADER));
    const same = etag?.startsWith('"') && header?.headers.get("etag") === etag;
    for (const request of await this.cache.keys()) {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname !== this.url) continue;
      if (same) this.left.add(searchParams.get("owm-range"));
      else await this.cache.delete(request);
    }
  }

  /** A range from the interrupted save, if it is whole and of this version. */
  private async kept(range: Range): Promise<ArrayBuffer | undefined> {
    const key = rangeHeader(range);
    if (!this.left.delete(key)) return undefined;
    const copy = await this.cache.match(rangeKey(this.url, key));
    const data = await copy?.arrayBuffer().catch(() => undefined);
    if (copy?.headers.get("etag") !== this.version?.etag || data?.byteLength !== range.length)
      return undefined;
    this.saved.add(key);
    this.bytes += range.length;
    return data;
  }

  /** Checks the tiles of an interrupted save. What is good needs no download. */
  checks() {
    return [...this.ranges]
      .filter(([key]) => this.left.has(key))
      .map(([key, range]) => async () => {
        if (!(await this.kept(range))) return;
        this.ranges.delete(key);
        for (const complete of range.callbacks) complete();
      });
  }

  /** Header and directories also go into the area under their exact original requests. */
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const range = { offset, length };
    const data = await this.kept(range);
    if (data) return { data, etag: this.version?.etag ?? undefined };
    const response = await this.read(range);
    if (offset === 0 && this.resumed) await this.findLeft();
    await this.store(range, response);
    return { data: response.data, etag: response.etag ?? undefined };
  }

  downloads() {
    return batches([...this.ranges.values()]).map((batch) => async () => {
      // Offline, the service worker may have only the individual requests from an older save.
      const response = await this.read(batch).catch((error) => {
        if (batch.parts.length === 1 || this.signal.aborted || !(error instanceof TypeError))
          throw error;
        return undefined;
      });
      for (const part of batch.parts) {
        if (response) await this.store(part, response);
        else await this.getBytes(part.offset, part.length);
        for (const complete of part.callbacks) complete();
      }
    });
  }
}
