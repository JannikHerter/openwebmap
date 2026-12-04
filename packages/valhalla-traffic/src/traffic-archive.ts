import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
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
 */

const HEADER_BYTES = 32;
const SPEED_BYTES = 8;

export interface TrafficTileInfo {
  tileKey: number;
  path: string;
  /** Byte offset of the TrafficTileHeader inside the archive. */
  offset: number;
  edgeCount: number;
  version: number;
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
  private slotOffset(edgeId: number): number | undefined {
    const tile = this.tileFor(edgeId);
    if (!tile) return undefined;
    const { id } = decodeGraphId(edgeId);
    if (id >= tile.edgeCount) return undefined;
    return tile.offset + HEADER_BYTES + id * SPEED_BYTES;
  }

  /** Writes a raw encoded TrafficSpeed. Returns false if the edge is unknown. */
  writeRaw(edgeId: number, raw: bigint): boolean {
    const offset = this.slotOffset(edgeId);
    if (offset === undefined) return false;
    this.scratch.writeBigUInt64LE(raw, 0);
    writeSync(this.fd, this.scratch, 0, SPEED_BYTES, offset);
    return true;
  }

  clear(edgeId: number): boolean {
    return this.writeRaw(edgeId, NO_TRAFFIC);
  }

  readRaw(edgeId: number): bigint | undefined {
    const offset = this.slotOffset(edgeId);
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
    buf.writeBigUInt64LE(BigInt(Math.floor(at.getTime() / 1000)), 0);
    for (const edgeId of edgeIds) {
      const tile = this.tileFor(edgeId);
      if (!tile || seen.has(tile.tileKey)) continue;
      seen.add(tile.tileKey);
      writeSync(this.fd, buf, 0, 8, tile.offset + 8);
    }
  }

  /**
   * Resets every speed slot of every tile to "no live data". Used on startup: if the previous
   * writer crashed, its speeds and closures would otherwise stay in the router forever.
   *
   * Chunks are read first and only written if they contain data, so a clean archive is not
   * rewritten (the file is mmap'ed MAP_SHARED by Valhalla; rewriting ~600 MB would dirty
   * every page for nothing).
   */
  clearAllTiles(): { slotsScanned: number; slotsCleared: number; bytesWritten: number } {
    const CHUNK = 1 << 20; // multiple of SPEED_BYTES
    const zeros = Buffer.alloc(CHUNK);
    const buf = Buffer.alloc(CHUNK);
    let slotsScanned = 0;
    let slotsCleared = 0;
    let bytesWritten = 0;
    for (const tile of this.tiles.values()) {
      let offset = tile.offset + HEADER_BYTES;
      let remaining = tile.edgeCount * SPEED_BYTES;
      slotsScanned += tile.edgeCount;
      while (remaining > 0) {
        const n = Math.min(remaining, CHUNK);
        const read = readSync(this.fd, buf, 0, n, offset);
        const chunk = buf.subarray(0, read);
        if (!chunk.equals(zeros.subarray(0, read))) {
          for (let i = 0; i + SPEED_BYTES <= read; i += SPEED_BYTES) {
            if (chunk.readBigUInt64LE(i) !== NO_TRAFFIC) slotsCleared++;
          }
          writeSync(this.fd, zeros, 0, read, offset);
          bytesWritten += read;
        }
        offset += n;
        remaining -= n;
      }
    }
    return { slotsScanned, slotsCleared, bytesWritten };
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
      if (HEADER_BYTES + edgeCount * SPEED_BYTES <= size) {
        this.tiles.set(tileKey, { tileKey, path, offset, edgeCount, version });
      }
    }
  }
}
