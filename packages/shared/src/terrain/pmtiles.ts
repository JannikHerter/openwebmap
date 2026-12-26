import { type FileHandle, open } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { isCoarserTile } from "../coarser-tile.ts";

/**
 * Reads single tiles from a local PMTiles v3 archive (https://github.com/protomaps/PMTiles,
 * spec v3): the header, the (gzip-compressed) root and leaf directories, the tile bytes.
 * Enough for the terrain archive; the web app reads the same files with the `pmtiles` package.
 */

interface Entry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

interface Header {
  rootOffset: number;
  rootLength: number;
  leafOffset: number;
  dataOffset: number;
  internalCompression: number;
  tileCompression: number;
  tileType: number;
  minZoom: number;
  maxZoom: number;
}

export class PmTilesError extends Error {}

/** Leaf directories kept decoded (a few kB each). */
const MAX_LEAVES = 64;

/** Tile id of z/x/y: tiles of lower zooms first, then along a Hilbert curve (spec, "Tile IDs"). */
export function tileId(z: number, x: number, y: number): number {
  const n = 2 ** z;
  let acc = (n * n - 1) / 3;
  let tx = x;
  let ty = y;
  for (let s = n / 2; s >= 1; s /= 2) {
    const rx = (tx & s) > 0 ? 1 : 0;
    const ry = (ty & s) > 0 ? 1 : 0;
    acc += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        tx = n - 1 - tx;
        ty = n - 1 - ty;
      }
      [tx, ty] = [ty, tx];
    }
  }
  return acc;
}

function readVarint(buf: Uint8Array, at: { i: number }): number {
  let value = 0;
  for (let shift = 1; ; shift *= 128) {
    const b = buf[at.i++];
    if (b === undefined) throw new PmTilesError("truncated directory");
    value += (b & 0x7f) * shift;
    if (b < 0x80) return value;
  }
}

function parseDirectory(buf: Uint8Array): Entry[] {
  const at = { i: 0 };
  const n = readVarint(buf, at);
  const entries: Entry[] = [];
  let id = 0;
  for (let k = 0; k < n; k++) {
    id += readVarint(buf, at);
    entries.push({ tileId: id, offset: 0, length: 0, runLength: 0 });
  }
  for (const e of entries) e.runLength = readVarint(buf, at);
  for (const e of entries) e.length = readVarint(buf, at);
  entries.forEach((e, k) => {
    const v = readVarint(buf, at);
    const prev = entries[k - 1];
    // 0: right after the previous entry's data
    e.offset = v === 0 && prev ? prev.offset + prev.length : v - 1;
  });
  return entries;
}

/** The entry that covers `id`: an exact or run-length match, or the leaf directory to look in. */
function findEntry(entries: Entry[], id: number): Entry | undefined {
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const e = entries[mid] as Entry;
    if (e.tileId < id) lo = mid + 1;
    else if (e.tileId > id) hi = mid - 1;
    else return e;
  }
  const e = entries[hi];
  if (!e) return undefined;
  if (e.runLength === 0 || id - e.tileId < e.runLength) return e;
  return undefined;
}

export class PmTiles {
  private readonly file: FileHandle;
  readonly header: Header;
  private readonly root: Entry[];
  private readonly leaves = new Map<number, Promise<Entry[]>>();

  private constructor(file: FileHandle, header: Header, root: Entry[]) {
    this.file = file;
    this.header = header;
    this.root = root;
  }

  static async open(path: string): Promise<PmTiles> {
    const file = await open(path, "r");
    try {
      const h = await read(file, 0, 127);
      const view = new DataView(h.buffer, h.byteOffset, h.byteLength);
      if (String.fromCharCode(...h.subarray(0, 7)) !== "PMTiles" || h[7] !== 3)
        throw new PmTilesError("not a PMTiles v3 archive");
      const u64 = (at: number) => Number(view.getBigUint64(at, true));
      const header: Header = {
        rootOffset: u64(8),
        rootLength: u64(16),
        leafOffset: u64(40),
        dataOffset: u64(56),
        internalCompression: h[97] ?? 0,
        tileCompression: h[98] ?? 0,
        tileType: h[99] ?? 0,
        minZoom: h[100] ?? 0,
        maxZoom: h[101] ?? 0,
      };
      const root = parseDirectory(
        unpack(await read(file, header.rootOffset, header.rootLength), header.internalCompression),
      );
      return new PmTiles(file, header, root);
    } catch (err) {
      await file.close();
      throw err;
    }
  }

  /** The tile's bytes (decompressed), or undefined if the archive has no such tile
   *  (or a mark that it was left out, coarser-tile.ts). */
  async tile(z: number, x: number, y: number): Promise<Uint8Array | undefined> {
    const id = tileId(z, x, y);
    let entries = this.root;
    for (let depth = 0; depth < 4; depth++) {
      const e = findEntry(entries, id);
      if (!e) return undefined;
      if (e.runLength > 0) {
        const tile = unpack(
          await read(this.file, this.header.dataOffset + e.offset, e.length),
          this.header.tileCompression,
        );
        return isCoarserTile(tile) ? undefined : tile;
      }
      entries = await this.leaf(e);
    }
    throw new PmTilesError("directories nested too deep");
  }

  private leaf(e: Entry): Promise<Entry[]> {
    const key = this.header.leafOffset + e.offset;
    let dir = this.leaves.get(key);
    if (!dir) {
      if (this.leaves.size >= MAX_LEAVES)
        this.leaves.delete(this.leaves.keys().next().value as number);
      dir = read(this.file, key, e.length).then((b) =>
        parseDirectory(unpack(b, this.header.internalCompression)),
      );
      // a failed read is tried again next time
      dir.catch(() => this.leaves.delete(key));
      this.leaves.set(key, dir);
    }
    return dir;
  }

  close(): Promise<void> {
    return this.file.close();
  }
}

async function read(file: FileHandle, position: number, length: number): Promise<Uint8Array> {
  const buf = new Uint8Array(length);
  const { bytesRead } = await file.read(buf, 0, length, position);
  if (bytesRead !== length) throw new PmTilesError("truncated archive");
  return buf;
}

/** Compression 1 = none, 2 = gzip (the only ones the terrain extract uses). */
function unpack(buf: Uint8Array, compression: number): Uint8Array {
  if (compression === 1 || compression === 0) return buf;
  if (compression === 2) return new Uint8Array(gunzipSync(buf));
  throw new PmTilesError(`compression ${compression} is not supported`);
}
