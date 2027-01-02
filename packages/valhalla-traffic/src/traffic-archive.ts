import { closeSync, fdatasyncSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { decodeGraphId, tileKeyOf } from "./graph-id.ts";
import { listTarTiles } from "./tar.ts";
import { type DecodedTrafficSpeed, decodeTrafficSpeed, NO_TRAFFIC } from "./traffic-speed.ts";

/**
 * Reader/writer for Valhalla's live traffic archive (`traffic.tar`).
 *
 * The archive is a plain tar file with one entry per routing tile. Each entry is
 *   TrafficTileHeader (32 bytes: tile_id u64, last_update u64, directed_edge_count u32,
 *                      traffic_tile_version u32, spare u32, spare u32)
 *   directed_edge_count × TrafficSpeed (u64 each)
 *
 * `valhalla_service` memory-maps this file (MAP_SHARED), so writing 8-byte values in place
 * with pwrite is picked up by running routers immediately — no restart, no reload.
 * The file size never changes; we only overwrite existing speed slots.
 *
 * Which tiles can hold speeds is kept in their headers, so a reset reads only those
 * (`clearAllTiles`): a tile with `last_update` 0 and `CLEAN_MARK` in `spare2` has no speed
 * in it. Before the first speed goes into a tile its `last_update` is set (`markDirty`).
 * Valhalla reads neither field: it checks only `traffic_tile_version`
 * (valhalla/baldr/traffictile.h, 3.9.3); valhalla_build_extract writes both as 0.
 */

const HEADER_BYTES = 32;
const SPEED_BYTES = 8;
const LAST_UPDATE_AT = 8;
const SPARE2_AT = 24;
/** "OWM1" in `spare2`: this tile's `last_update` is 0 only while all its slots are 0. */
export const CLEAN_MARK = 0x314d574f;

export interface TrafficTileInfo {
  tileKey: number;
  path: string;
  /** Byte offset of the TrafficTileHeader inside the archive. */
  offset: number;
  edgeCount: number;
  version: number;
  /** May hold speeds: `last_update` set, or not marked by this writer (see `CLEAN_MARK`). */
  dirty: boolean;
}

export interface ResetStats {
  slotsScanned: number;
  slotsCleared: number;
  bytesWritten: number;
  /** Tiles read and reset, and tiles skipped as clean (none of their slots read). */
  tilesScanned: number;
  tilesSkipped: number;
}

export class TrafficArchive {
  readonly path: string;
  private fd: number;
  private readonly tiles = new Map<number, TrafficTileInfo>();
  private readonly scratch = Buffer.alloc(SPEED_BYTES);

  private constructor(path: string, fd: number) {
    this.path = path;
    this.fd = fd;
  }

  static open(path: string, mode: "read" | "write" = "write"): TrafficArchive {
    const fd = openSync(path, mode === "write" ? "r+" : "r");
    const archive = new TrafficArchive(path, fd);
    archive.index();
    return archive;
  }

  get tileCount(): number {
    return this.tiles.size;
  }

  tileFor(edgeId: number): TrafficTileInfo | undefined {
    return this.tiles.get(tileKeyOf(edgeId));
  }

  /** Byte offset of the speed slot for an edge, or undefined if the edge is not in the archive. */
  private slotOffset(edgeId: number, tile: TrafficTileInfo): number | undefined {
    const { id } = decodeGraphId(edgeId);
    if (id >= tile.edgeCount) return undefined;
    return tile.offset + HEADER_BYTES + id * SPEED_BYTES;
  }

  /**
   * Writes a raw encoded TrafficSpeed. Returns false if the edge is unknown. A speed in a clean
   * tile marks it dirty first (call `markDirty` before a batch: it makes the marks durable).
   */
  writeRaw(edgeId: number, raw: bigint): boolean {
    const tile = this.tileFor(edgeId);
    if (!tile) return false;
    const offset = this.slotOffset(edgeId, tile);
    if (offset === undefined) return false;
    if (raw !== NO_TRAFFIC && !tile.dirty) this.setDirty(tile);
    this.scratch.writeBigUInt64LE(raw, 0);
    writeSync(this.fd, this.scratch, 0, SPEED_BYTES, offset);
    return true;
  }

  clear(edgeId: number): boolean {
    return this.writeRaw(edgeId, NO_TRAFFIC);
  }

  readRaw(edgeId: number): bigint | undefined {
    const tile = this.tileFor(edgeId);
    const offset = tile && this.slotOffset(edgeId, tile);
    if (offset === undefined) return undefined;
    const buf = Buffer.alloc(SPEED_BYTES);
    readSync(this.fd, buf, 0, SPEED_BYTES, offset);
    return buf.readBigUInt64LE(0);
  }

  read(edgeId: number): DecodedTrafficSpeed | undefined {
    const raw = this.readRaw(edgeId);
    return raw === undefined ? undefined : decodeTrafficSpeed(raw);
  }

  /** Updates `last_update` in the header of every tile that contains one of the given edges. */
  touch(edgeIds: Iterable<number>, at: Date = new Date()): void {
    const seen = new Set<number>();
    const buf = Buffer.alloc(8);
    // never 0: that would mark the tile clean
    buf.writeBigUInt64LE(BigInt(Math.max(1, Math.floor(at.getTime() / 1000))), 0);
    for (const edgeId of edgeIds) {
      const tile = this.tileFor(edgeId);
      if (!tile || seen.has(tile.tileKey)) continue;
      seen.add(tile.tileKey);
      writeSync(this.fd, buf, 0, 8, tile.offset + LAST_UPDATE_AT);
      tile.dirty = true;
    }
  }

  /**
   * Marks the tiles of these edges as holding speeds, durably (one fdatasync if any was
   * clean), before speeds are written into them: after a crash, even of the machine, a reset
   * then finds every tile that may hold one. Returns the number of tiles marked.
   */
  markDirty(edgeIds: Iterable<number>): number {
    let marked = 0;
    for (const edgeId of edgeIds) {
      const tile = this.tileFor(edgeId);
      if (!tile || tile.dirty) continue;
      this.setDirty(tile);
      marked++;
    }
    if (marked) fdatasyncSync(this.fd);
    return marked;
  }

  private setDirty(tile: TrafficTileInfo): void {
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64LE(BigInt(Math.max(1, Math.floor(Date.now() / 1000))), 0);
    writeSync(this.fd, buf, 0, 8, tile.offset + LAST_UPDATE_AT);
    tile.dirty = true;
  }

  /** Marks tiles clean: only once every one of their slots is 0, and durably so. */
  private setClean(tiles: TrafficTileInfo[]): void {
    if (tiles.length === 0) return;
    fdatasyncSync(this.fd); // the zeroed slots reach the disk before the headers say so
    const zero = Buffer.alloc(8);
    const mark = Buffer.alloc(4);
    mark.writeUInt32LE(CLEAN_MARK, 0);
    // the two fields only: traffic_tile_version, between them, is what Valhalla reads
    for (const tile of tiles) {
      writeSync(this.fd, mark, 0, 4, tile.offset + SPARE2_AT);
      writeSync(this.fd, zero, 0, 8, tile.offset + LAST_UPDATE_AT);
      tile.dirty = false;
    }
    fdatasyncSync(this.fd);
  }

  /**
   * Marks every dirty tile clean without reading it. Only for the single writer, after it
   * reset the archive (`clearAllTiles`) and then cleared every slot it wrote since: the next
   * start then has nothing to read. A wrong call leaves speeds the next reset doesn't see.
   */
  markAllClean(): void {
    this.setClean([...this.tiles.values()].filter((t) => t.dirty));
  }

  /**
   * Resets every speed slot to "no live data". Used on startup: if the previous writer
   * crashed, its speeds and closures would otherwise stay in the router forever.
   *
   * Reads only the tiles that may hold speeds (`dirty`, see `CLEAN_MARK`); a fresh archive
   * is read whole once, and marked. Chunks are written only if they contain data, so a clean
   * tile is not rewritten (the file is mmap'ed MAP_SHARED by Valhalla; rewriting ~600 MB
   * would dirty every page for nothing).
   */
  clearAllTiles(): ResetStats {
    const CHUNK = 1 << 20; // multiple of SPEED_BYTES
    const zeros = Buffer.alloc(CHUNK);
    const buf = Buffer.alloc(CHUNK);
    const stats: ResetStats = {
      slotsScanned: 0,
      slotsCleared: 0,
      bytesWritten: 0,
      tilesScanned: 0,
      tilesSkipped: 0,
    };
    const cleaned: TrafficTileInfo[] = [];
    for (const tile of this.tiles.values()) {
      if (!tile.dirty) {
        stats.tilesSkipped++;
        continue;
      }
      let offset = tile.offset + HEADER_BYTES;
      let remaining = tile.edgeCount * SPEED_BYTES;
      stats.slotsScanned += tile.edgeCount;
      stats.tilesScanned++;
      while (remaining > 0) {
        const n = Math.min(remaining, CHUNK);
        const read = readSync(this.fd, buf, 0, n, offset);
        const chunk = buf.subarray(0, read);
        if (!chunk.equals(zeros.subarray(0, read))) {
          for (let i = 0; i + SPEED_BYTES <= read; i += SPEED_BYTES) {
            if (chunk.readBigUInt64LE(i) !== NO_TRAFFIC) stats.slotsCleared++;
          }
          writeSync(this.fd, zeros, 0, read, offset);
          stats.bytesWritten += read;
        }
        offset += n;
        remaining -= n;
      }
      cleaned.push(tile);
    }
    this.setClean(cleaned);
    return stats;
  }

  /** `last_update` (seconds since epoch) from the on-disk header of the tile of an edge. */
  lastUpdate(edgeId: number): number | undefined {
    const tile = this.tileFor(edgeId);
    if (!tile) return undefined;
    const buf = Buffer.alloc(8);
    readSync(this.fd, buf, 0, 8, tile.offset + 8);
    return Number(buf.readBigUInt64LE(0));
  }

  close(): void {
    if (this.fd >= 0) {
      closeSync(this.fd);
      this.fd = -1;
    }
  }

  private index(): void {
    const tileHeader = Buffer.alloc(HEADER_BYTES);
    for (const { tileKey, path, offset, size } of listTarTiles(this.fd, fstatSync(this.fd).size)) {
      if (size < HEADER_BYTES) continue;
      readSync(this.fd, tileHeader, 0, HEADER_BYTES, offset);
      const edgeCount = tileHeader.readUInt32LE(16);
      const version = tileHeader.readUInt32LE(20);
      const dirty =
        tileHeader.readBigUInt64LE(LAST_UPDATE_AT) !== 0n ||
        tileHeader.readUInt32LE(SPARE2_AT) !== CLEAN_MARK;
      if (HEADER_BYTES + edgeCount * SPEED_BYTES <= size) {
        this.tiles.set(tileKey, { tileKey, path, offset, edgeCount, version, dirty });
      }
    }
  }
}
