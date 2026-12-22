/**
 * The area around a route, for the Android app to download when no region it has covers the
 * trip: the map and the routing tiles of a set of 0.25° cells (Valhalla's level-2 tiles), so
 * the phone can still find a way round a closure in a dead zone. Assembled like the regions'
 * files (offline-files.ts, ADR 0018), from recipes made here on request instead of ones written
 * by scripts/data/offline-virtual.py:
 *
 *   <cells>.pmtiles          the basemap's tiles over the cells up to MAP_MAXZOOM, as
 *                            offline-virtual.py `map` cuts a region (a port of its extract)
 *   <cells>.routing.tar.gz   the cells' routing tiles and the level-0 and level-1 tiles over
 *                            them (motorways and main roads live there), from the packed store:
 *                            each tile is a gzip member there already, with its tar header
 *
 * The sources are the newest map and routing archives linked in `<offline>/.sources` (those
 * the regions are cut from); `built` names them: a download asks for the files of one `built`,
 * and a link that is gone (a new graph) ends it with 404 rather than another graph's bytes.
 */
import { createHash } from "node:crypto";
import { type FileHandle, open, readdir, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { tileId } from "@openwebmap/shared/terrain/pmtiles";
import type { Recipe, RecipeSource } from "./offline-files.ts";

/** A cell: Valhalla's level-2 tile, 0.25° on each side. */
export const CELL_DEG = 0.25;
const CELL_COLS = 360 / CELL_DEG;
const CELL_ROWS = 180 / CELL_DEG;
/** At most this many cells (some 2,500 km of a straight route with the cells within 5 km of it). */
export const MAX_CELLS = 256;
/** Like the regions' maps (build-offline.sh MAP_MAXZOOM): one zoom below the server's. */
export const MAP_MAXZOOM = 14;
// the packed store's members (offline-virtual.py MEMBER, LEVEL)
const MEMBER = 4 << 20;
const BLOCK = 512;
const RECORD = 20 * BLOCK;

// ---- cells -----------------------------------------------------------------------------------

/** The cells' part of a file name: their ids in base 36, ascending, joined by "-". */
export function cellsName(ids: number[]): string {
  return [...new Set(ids)]
    .sort((a, b) => a - b)
    .map((id) => id.toString(36))
    .join("-");
}

/**
 * The cells of a name (`cellsName`), or null for anything else: an id out of the grid, not in
 * ascending order or written another way (one name per set of cells: a download goes on with
 * the same file), or more than MAX_CELLS.
 */
export function parseCells(text: string): number[] | null {
  if (!/^[0-9a-z]{1,4}(-[0-9a-z]{1,4})*$/.test(text)) return null;
  const ids = text.split("-").map((p) => Number.parseInt(p, 36));
  if (ids.length > MAX_CELLS) return null;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i] as number;
    if (!(id >= 0 && id < CELL_COLS * CELL_ROWS)) return null;
    if (i > 0 && id <= (ids[i - 1] as number)) return null;
  }
  return cellsName(ids) === text ? ids : null;
}

/** The cell at a point. */
export function cellAt(lon: number, lat: number): number {
  const col = Math.min(CELL_COLS - 1, Math.max(0, Math.floor((lon + 180) / CELL_DEG)));
  const row = Math.min(CELL_ROWS - 1, Math.max(0, Math.floor((lat + 90) / CELL_DEG)));
  return row * CELL_COLS + col;
}

/** A cell's box: west, south, east, north. */
export function cellBox(id: number): [number, number, number, number] {
  const row = Math.floor(id / CELL_COLS);
  const col = id % CELL_COLS;
  const west = col * CELL_DEG - 180;
  const south = row * CELL_DEG - 90;
  return [west, south, west + CELL_DEG, south + CELL_DEG];
}

/** The box around all the cells. */
export function cellsBox(ids: number[]): [number, number, number, number] {
  const boxes = ids.map(cellBox);
  return [
    Math.min(...boxes.map((b) => b[0])),
    Math.min(...boxes.map((b) => b[1])),
    Math.max(...boxes.map((b) => b[2])),
    Math.max(...boxes.map((b) => b[3])),
  ];
}

function tileName(level: number, id: number): string {
  const digits = id.toString().padStart(level === 2 ? 9 : 6, "0");
  return `${level}/${digits.match(/.{3}/g)?.join("/")}.gph`;
}

/**
 * The routing tiles of the cells, in the order of a region's tar (offline-virtual.py
 * `wanted_tiles`): level 0 (4°), level 1 (1°), level 2 (the cells), each by id.
 */
export function routingTiles(cells: number[]): string[] {
  const out: string[] = [];
  for (const [level, per] of [
    [0, 16],
    [1, 4],
    [2, 1],
  ] as const) {
    const cols = CELL_COLS / per;
    const ids = new Set(
      cells.map(
        (c) =>
          Math.floor(Math.floor(c / CELL_COLS) / per) * cols + Math.floor((c % CELL_COLS) / per),
      ),
    );
    for (const id of [...ids].sort((a, b) => a - b)) out.push(tileName(level, id));
  }
  return out;
}

// ---- recipes ---------------------------------------------------------------------------------

class Builder {
  sources: RecipeSource[] = [];
  parts: number[] = [];
  ends: number[] = [];
  own: Buffer[] = [];
  ownLength = 0;
  size = 0;

  add(source: number, offset: number, length: number) {
    if (length <= 0) return;
    const n = this.parts.length;
    // (one part for what continues the last one)
    if (
      n &&
      this.parts[n - 3] === source &&
      (this.parts[n - 2] as number) + (this.parts[n - 1] as number) === offset
    ) {
      this.parts[n - 1] = (this.parts[n - 1] as number) + length;
      this.ends[this.ends.length - 1] = (this.ends.at(-1) as number) + length;
    } else {
      this.parts.push(source, offset, length);
      this.ends.push(this.size + length);
    }
    this.size += length;
  }

  literal(data: Buffer) {
    this.add(-1, this.ownLength, data.length);
    this.own.push(data);
    this.ownLength += data.length;
  }

  recipe(): Recipe {
    return {
      size: this.size,
      sources: this.sources,
      parts: this.parts,
      ends: this.ends,
      own: Buffer.concat(this.own),
    };
  }
}

export interface PackedIndex {
  tar: { size: number; mtimeMs: number };
  /** name → offset in the packed file, its length there, its length unpacked */
  tiles: Record<string, [number, number, number]>;
}

// Unlike the reads of a recipe, two adjacent tiles in the store must stay separate here:
// the phone may have only one of them, and keeps the unpacked bytes.
interface CorridorRecipe extends Recipe {
  routingParts?: number[];
}

/**
 * The cells' `.routing.tar.gz`: their tiles' members of the packed store, then the tar's end
 * (two empty blocks and the record's padding) packed. Also what it unpacks to.
 */
export function routingRecipe(
  idx: PackedIndex,
  packed: RecipeSource,
  cells: number[],
): { recipe: CorridorRecipe; unpacked: number; tiles: number } {
  const b = new Builder();
  b.sources.push(packed);
  const routingParts: number[] = [];
  let unpacked = 0;
  let tiles = 0;
  for (const name of routingTiles(cells)) {
    const t = idx.tiles[name];
    if (!t) continue;
    b.add(0, t[0], t[1]);
    routingParts.push(t[0], t[1], t[2]);
    unpacked += t[2];
    tiles++;
  }
  // TarFile.close: two empty blocks, then zeros up to a whole record
  const end = unpacked + 2 * BLOCK;
  const rest = 2 * BLOCK + ((RECORD - (end % RECORD)) % RECORD);
  for (let at = 0; at < rest; at += MEMBER)
    b.literal(gzipSync(Buffer.alloc(Math.min(MEMBER, rest - at)), { level: 6 }));
  routingParts.push(-1, b.ownLength, rest);
  return { recipe: { ...b.recipe(), routingParts }, unpacked: unpacked + rest, tiles };
}

// ---- the map (offline-virtual.py `map_recipe`, a port of go-pmtiles' extract) --------------

const HEADER_LEN = 127;

interface Header {
  rootOffset: number;
  rootLength: number;
  metadataOffset: number;
  metadataLength: number;
  leafOffset: number;
  leafLength: number;
  dataOffset: number;
  clustered: boolean;
  internal: number;
  minZoom: number;
  maxZoom: number;
  bytes: Buffer;
}

/** [tile id, offset, length, run length] */
type Entry = [number, number, number, number];

function readHeader(b: Buffer): Header {
  if (b.subarray(0, 7).toString("latin1") !== "PMTiles" || b[7] !== 3)
    throw new Error("not a PMTiles archive of version 3");
  const q = (i: number) => Number(b.readBigUInt64LE(8 + i * 8));
  return {
    rootOffset: q(0),
    rootLength: q(1),
    metadataOffset: q(2),
    metadataLength: q(3),
    leafOffset: q(4),
    leafLength: q(5),
    dataOffset: q(6),
    clustered: b[96] === 1,
    internal: b[97] as number,
    minZoom: b[100] as number,
    maxZoom: b[101] as number,
    bytes: b,
  };
}

function uvarints(data: Buffer): number[] {
  const out: number[] = [];
  let v = 0;
  let mul = 1;
  for (const byte of data) {
    v += (byte & 0x7f) * mul;
    if (byte < 0x80) {
      out.push(v);
      v = 0;
      mul = 1;
    } else mul *= 128;
  }
  return out;
}

function uvarint(v: number, out: number[]) {
  let n = v;
  while (n >= 0x80) {
    out.push((n % 0x80) | 0x80);
    n = Math.floor(n / 0x80);
  }
  out.push(n);
}

function decodeEntries(data: Buffer, internal: number): Entry[] {
  let raw = data;
  if (internal === 2) raw = gunzipSync(data);
  else if (internal !== 1) throw new Error(`internal compression ${internal} not supported`);
  const v = uvarints(raw);
  const n = v[0] as number;
  const entries: Entry[] = [];
  let last = 0;
  for (let i = 0; i < n; i++) {
    last += v[1 + i] as number;
    const offs = v[1 + 3 * n + i] as number;
    const prev = entries[i - 1];
    const off = i > 0 && offs === 0 && prev ? prev[1] + prev[2] : offs - 1;
    entries.push([last, off, v[1 + 2 * n + i] as number, v[1 + n + i] as number]);
  }
  return entries;
}

function encodeEntries(entries: Entry[]): Buffer {
  const b: number[] = [];
  uvarint(entries.length, b);
  let last = 0;
  for (const e of entries) {
    uvarint(e[0] - last, b);
    last = e[0];
  }
  for (const e of entries) uvarint(e[3], b);
  for (const e of entries) uvarint(e[2], b);
  entries.forEach((e, i) => {
    const prev = entries[i - 1];
    uvarint(prev && e[1] === prev[1] + prev[2] ? 0 : e[1] + 1, b);
  });
  return Buffer.from(b);
}

function buildDirectories(
  entries: Entry[],
  targetRootLen: number,
  internal: number,
): [Buffer, Buffer] {
  const serialize = (d: Entry[]) => {
    const data = encodeEntries(d);
    return internal === 2 ? gzipSync(data, { level: 9 }) : data;
  };
  if (entries.length < 16384) {
    const root = serialize(entries);
    if (root.length <= targetRootLen) return [root, Buffer.alloc(0)];
  }
  let leafSize = Math.max(entries.length / 3500, 4096);
  for (;;) {
    const size = Math.floor(leafSize);
    const rootEntries: Entry[] = [];
    const leaves: Buffer[] = [];
    let at = 0;
    for (let i = 0; i < entries.length; i += size) {
      const ser = serialize(entries.slice(i, i + size));
      rootEntries.push([(entries[i] as Entry)[0], at, ser.length, 0]);
      leaves.push(ser);
      at += ser.length;
    }
    const root = serialize(rootEntries);
    if (root.length <= targetRootLen) return [root, Buffer.concat(leaves)];
    leafSize = Math.fround(leafSize * 1.2);
  }
}

function parentId(id: number): number {
  const z = idZoom(id);
  const acc = (4 ** z - 1) / 3;
  const parentAcc = (4 ** (z - 1) - 1) / 3;
  return parentAcc + Math.floor((id - acc) / 4);
}

function idZoom(id: number): number {
  let z = 0;
  while ((4 ** (z + 1) - 1) / 3 <= id) z++;
  return z;
}

function tileXY(lon: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const siny = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + siny) / (1 - siny)) / (4 * Math.PI)) * n];
}

/** The tiles over the cells at maxzoom, with all their parents: sorted. */
export function relevantTiles(cells: number[], maxzoom: number): number[] {
  const n = 2 ** maxzoom;
  const clamp = (v: number) => Math.min(Math.max(Math.floor(v), 0), n - 1);
  let level = new Set<number>();
  for (const c of cells) {
    const [west, south, east, north] = cellBox(c);
    const [x0, y0] = tileXY(west, north, maxzoom);
    const [x1, y1] = tileXY(east, south, maxzoom);
    for (let x = clamp(x0); x <= clamp(x1); x++)
      for (let y = clamp(y0); y <= clamp(y1); y++) level.add(tileId(maxzoom, x, y));
  }
  const all = new Set(level);
  for (let z = maxzoom; z > 0; z--) {
    level = new Set([...level].map(parentId));
    for (const t of level) all.add(t);
  }
  return [...all].sort((a, b) => a - b);
}

function relevantEntries(tiles: number[], maxzoom: number, directory: Entry[]): [Entry[], Entry[]] {
  const lastTile = tileId(maxzoom + 1, 0, 0);
  const contains = new Set(tiles);
  const intersects = (a: number, b: number) => {
    let lo = 0;
    let hi = tiles.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((tiles[mid] as number) < a) lo = mid + 1;
      else hi = mid;
    }
    return lo < tiles.length && (tiles[lo] as number) < b;
  };
  const found: Entry[] = [];
  const leaves: Entry[] = [];
  directory.forEach(([tid, off, length, run], i) => {
    if (run === 0) {
      const end = i === directory.length - 1 ? lastTile : (directory[i + 1] as Entry)[0];
      if (intersects(tid, end)) leaves.push([tid, off, length, run]);
    } else if (run === 1) {
      if (contains.has(tid)) found.push([tid, off, length, run]);
    } else {
      let cur = tid;
      let curRun = 0;
      for (let y = tid; y < tid + run; y++) {
        if (contains.has(y)) {
          if (curRun === 0) {
            cur = y;
            curRun = 1;
          } else curRun++;
        } else {
          if (curRun > 0) found.push([cur, off, length, curRun]);
          curRun = 0;
        }
      }
      if (curRun > 0) found.push([cur, off, length, curRun]);
    }
  });
  return [found, leaves];
}

async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await file.read(buf, got, length - got, position + got);
    if (bytesRead === 0) throw new Error("archive ends early");
    got += bytesRead;
  }
  return buf;
}

/** The cells' `.pmtiles`: header and directories of its own, the tiles' bytes from `source`. */
export async function mapRecipe(
  path: string,
  source: RecipeSource,
  cells: number[],
  maxZoom = MAP_MAXZOOM,
): Promise<Recipe> {
  const f = await open(path, "r");
  let h: Header;
  let entries: Entry[];
  let metadata: Buffer;
  let maxzoom: number;
  try {
    h = readHeader(await readAt(f, 0, HEADER_LEN));
    if (!h.clustered) throw new Error("the map archive must be clustered for extracts");
    maxzoom = Math.min(maxZoom, h.maxZoom);
    const root = decodeEntries(await readAt(f, h.rootOffset, h.rootLength), h.internal);
    let tiles = relevantTiles(cells, maxzoom);
    if (h.minZoom > 0) tiles = tiles.filter((t) => idZoom(t) >= h.minZoom);
    const [found, leaves] = relevantEntries(tiles, maxzoom, root);
    entries = found;
    for (const [, off, length] of leaves) {
      const leaf = decodeEntries(await readAt(f, h.leafOffset + off, length), h.internal);
      const [more, deeper] = relevantEntries(tiles, maxzoom, leaf);
      if (deeper.length)
        throw new Error("leaf directories of more than one level are not supported");
      entries.push(...more);
    }
    metadata = await readAt(f, h.metadataOffset, h.metadataLength);
  } finally {
    await f.close();
  }
  entries.sort((a, b) => a[0] - b[0]);
  // a tile's bytes once (runs and repeats point back), in order
  const reencoded: Entry[] = [];
  const ranges: Array<[number, number, number]> = [];
  const seen = new Map<number, number>();
  let dst = 0;
  let addressed = 0;
  for (const [tid, off, length, run] of entries) {
    const at = seen.get(off);
    if (at !== undefined) reencoded.push([tid, at, length, run]);
    else {
      const last = ranges.at(-1);
      if (last && last[0] + last[2] === off) last[2] += length;
      else ranges.push([off, dst, length]);
      reencoded.push([tid, dst, length, run]);
      seen.set(off, dst);
      dst += length;
    }
    addressed += run;
  }
  const [rootBytes, leafBytes] = buildDirectories(reencoded, 16384 - HEADER_LEN, h.internal);
  const [west, south, east, north] = cellsBox(cells);
  const header = Buffer.from(h.bytes);
  const metadataOffset = HEADER_LEN + rootBytes.length;
  const leafOffset = metadataOffset + metadata.length;
  const dataOffset = leafOffset + leafBytes.length;
  const u64 = [
    HEADER_LEN,
    rootBytes.length,
    metadataOffset,
    metadata.length,
    leafOffset,
    leafBytes.length,
    dataOffset,
    dst,
    addressed,
    entries.length,
    seen.size,
  ];
  for (const [i, v] of u64.entries()) header.writeBigUInt64LE(BigInt(v), 8 + i * 8);
  header[100] = h.minZoom;
  header[101] = maxzoom;
  const e7 = (v: number) => Math.trunc(v * 10_000_000);
  header.writeInt32LE(e7(west), 102);
  header.writeInt32LE(e7(south), 106);
  header.writeInt32LE(e7(east), 110);
  header.writeInt32LE(e7(north), 114);
  header[118] = Math.min(Math.max(header[118] as number, h.minZoom), maxzoom);
  header.writeInt32LE(e7((west + east) / 2), 119);
  header.writeInt32LE(e7((south + north) / 2), 123);
  const b = new Builder();
  b.sources.push(source);
  b.literal(Buffer.concat([header, rootBytes, metadata, leafBytes]));
  for (const [srcOff, , length] of ranges) b.add(0, h.dataOffset + srcOff, length);
  if (b.size !== dataOffset + dst) throw new Error("the parts don't make the archive");
  return b.recipe();
}

// ---- the service -----------------------------------------------------------------------------

interface Sources {
  /** Names them: the `built` of a corridor's files. */
  built: string;
  map: RecipeSource;
  packed: RecipeSource;
  idx: PackedIndex;
}

export interface CorridorInfo {
  built: string;
  /** west, south, east, north */
  bbox: [number, number, number, number];
  cells: number;
  mapBytes: number;
  /** The tar the packed file unpacks to. */
  routingBytes: number;
  routingGzBytes: number;
  layout?: { map: number[]; routing: number[] };
}

export type CorridorKind = "pmtiles" | "routing.tar.gz";

/**
 * Triples in file order: offset in this build's source, bytes on the wire, bytes on the
 * phone. -1 is specific to this file (map directories or tar end), always downloaded.
 * No source names, file contents or extra archive reads. Omit very fragmented layouts.
 */
function layout(recipe: CorridorRecipe): number[] | undefined {
  if (recipe.routingParts) return recipe.routingParts;
  if (recipe.parts.length > 3 * 4096) return;
  const parts: number[] = [];
  for (let i = 0; i < recipe.parts.length; i += 3) {
    const n = recipe.parts[i + 2] as number;
    parts.push(recipe.parts[i] === 0 ? (recipe.parts[i + 1] as number) : -1, n, n);
  }
  return parts;
}

/** Binds a response to the layout the phone is using, including across deploys. */
export function partsTag(name: string, parts: number[]): string {
  return createHash("sha256")
    .update(`${name}:${parts.join(",")}`)
    .digest("hex");
}

export function layoutTag(name: string, recipe: CorridorRecipe): string | undefined {
  const parts = layout(recipe);
  return parts && partsTag(name, parts);
}

export class OfflineCorridors {
  /** The folder of the region files (data/tiles/offline), with the links in `.sources`. */
  readonly dir: string;
  private readonly maxZoom: number;
  private idxCache: { key: string; idx: PackedIndex } | null = null;
  private recipes = new Map<string, Promise<Recipe>>();

  constructor(dir: string, maxZoom = MAP_MAXZOOM) {
    this.dir = dir;
    this.maxZoom = maxZoom;
  }

  /**
   * The newest map and routing archives linked in `.sources` (a routing archive only with its
   * packed store of that very file), or null.
   */
  async sources(): Promise<Sources | null> {
    const dir = resolve(this.dir, ".sources");
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return null;
    }
    const described = async (name: string): Promise<RecipeSource & { mtimeNs: bigint }> => {
      const st = await stat(resolve(dir, name), { bigint: true });
      return {
        path: `.sources/${name}`,
        size: Number(st.size),
        mtimeMs: Number(st.mtimeNs / 1_000_000n),
        mtimeNs: st.mtimeNs,
      };
    };
    const newest = async (
      re: RegExp,
      ok: (name: string) => Promise<boolean> = async () => true,
    ) => {
      let best: (RecipeSource & { mtimeNs: bigint }) | null = null;
      for (const name of names.filter((n) => re.test(n))) {
        const d = await described(name).catch(() => null);
        if (d && (!best || d.mtimeNs > best.mtimeNs) && (await ok(name))) best = d;
      }
      return best;
    };
    const map = await newest(/^map\.[0-9a-f]+\.pmtiles$/);
    let idx: PackedIndex | null = null;
    const routing = await newest(/^routing\.[0-9a-f]+\.tar$/, async (name) => {
      const tar = await described(name);
      const found = await this.index(resolve(dir, `${name}.packed.idx`)).catch(() => null);
      if (!found || found.tar.size !== tar.size || found.tar.mtimeMs !== tar.mtimeMs) return false;
      idx = found;
      return true;
    });
    if (!map || !routing || !idx) return null;
    const packed = await described(`${routing.path.slice(".sources/".length)}.packed`).catch(
      () => null,
    );
    if (!packed) return null;
    const strip = ({ path, size, mtimeMs }: RecipeSource): RecipeSource => ({
      path,
      size,
      mtimeMs,
    });
    const built = createHash("sha256")
      .update(JSON.stringify([strip(map), strip(packed), this.maxZoom]))
      .digest("hex")
      .slice(0, 16);
    return { built, map: strip(map), packed: strip(packed), idx };
  }

  private async index(path: string): Promise<PackedIndex> {
    const st = await stat(path);
    const key = `${path}:${st.size}:${st.mtimeMs}`;
    if (this.idxCache?.key === key) return this.idxCache.idx;
    const idx = JSON.parse(await readFile(path, "utf8")) as PackedIndex;
    this.idxCache = { key, idx };
    return idx;
  }

  /** What the corridor of `cells` (`cellsName`) would be now, or null. */
  async info(cellsText: string, withLayout = false): Promise<CorridorInfo | null> {
    const cells = parseCells(cellsText);
    const src = cells && (await this.sources());
    if (!cells || !src) return null;
    // A hand-picked area can lie entirely outside our roads but share a parent tile
    // with them. Only offer the download if it contains at least one local tile.
    if (!cells.some((cell) => src.idx.tiles[tileName(2, cell)])) return null;
    const routing = routingRecipe(src.idx, src.packed, cells);
    const map = await this.recipe(src, cellsText, cells, "pmtiles");
    const mapParts = withLayout && layout(map);
    const routingParts = routing.recipe.routingParts;
    return {
      built: src.built,
      bbox: cellsBox(cells),
      cells: cells.length,
      mapBytes: map.size,
      routingBytes: routing.unpacked,
      routingGzBytes: routing.recipe.size,
      layout: mapParts && routingParts ? { map: mapParts, routing: routingParts } : undefined,
    };
  }

  /**
   * The recipe of a corridor's file of the build `built`, or null: no such build (any more), no
   * such cells, or no routing tiles there.
   */
  async file(built: string, cellsText: string, kind: CorridorKind): Promise<CorridorRecipe | null> {
    const cells = parseCells(cellsText);
    const src = cells && (await this.sources());
    if (!cells || !src || src.built !== built) return null;
    if (kind === "routing.tar.gz") {
      const routing = routingRecipe(src.idx, src.packed, cells);
      return routing.tiles ? routing.recipe : null;
    }
    return this.recipe(src, cellsText, cells, kind);
  }

  private recipe(
    src: Sources,
    cellsText: string,
    cells: number[],
    _kind: "pmtiles",
  ): Promise<Recipe> {
    // (a download resumed with Range asks again: the directories are read and packed once)
    const key = `${src.built}/${cellsText}`;
    let p = this.recipes.get(key);
    if (!p) {
      p = mapRecipe(resolve(this.dir, src.map.path), src.map, cells, this.maxZoom);
      p.catch(() => this.recipes.delete(key));
      if (this.recipes.size >= 16) this.recipes.delete(this.recipes.keys().next().value as string);
      this.recipes.set(key, p);
    }
    return p;
  }
}
