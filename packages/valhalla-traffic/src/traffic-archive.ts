import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { decodeGraphId, tileKeyFromPath, tileKeyOf } from "./graph-id.ts";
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

const TAR_BLOCK = 512;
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
    const size = fstatSync(this.fd).size;
    const header = Buffer.alloc(TAR_BLOCK);
    const tileHeader = Buffer.alloc(HEADER_BYTES);
    let pos = 0;
    let longName: string | undefined;

    while (pos + TAR_BLOCK <= size) {
      readSync(this.fd, header, 0, TAR_BLOCK, pos);
      if (header.every((b) => b === 0)) break; // end-of-archive marker

      const entrySize = parseOctal(header.subarray(124, 136));
      const type = String.fromCharCode(header[156] ?? 0);
      const dataOffset = pos + TAR_BLOCK;
      const name =
        longName ??
        joinUstarName(cString(header.subarray(345, 500)), cString(header.subarray(0, 100)));
      longName = undefined;

      if (type === "L") {
        const buf = Buffer.alloc(entrySize);
        readSync(this.fd, buf, 0, entrySize, dataOffset);
        longName = cString(buf);
      } else if ((type === "0" || type === "\0") && name.endsWith(".gph")) {
        const tileKey = tileKeyFromPath(name);
        if (tileKey !== undefined && entrySize >= HEADER_BYTES) {
          readSync(this.fd, tileHeader, 0, HEADER_BYTES, dataOffset);
          const edgeCount = tileHeader.readUInt32LE(16);
          const version = tileHeader.readUInt32LE(20);
          if (HEADER_BYTES + edgeCount * SPEED_BYTES <= entrySize) {
            this.tiles.set(tileKey, {
              tileKey,
              path: name,
              offset: dataOffset,
              edgeCount,
              version,
            });
          }
        }
      }

      pos = dataOffset + Math.ceil(entrySize / TAR_BLOCK) * TAR_BLOCK;
    }
  }
}

function cString(buf: Buffer): string {
  const end = buf.indexOf(0);
  return buf.toString("utf8", 0, end === -1 ? buf.length : end);
}

function joinUstarName(prefix: string, name: string): string {
  return prefix ? `${prefix}/${name}` : name;
}

function parseOctal(buf: Buffer): number {
  // GNU base-256 encoding for large sizes
  if ((buf[0] ?? 0) & 0x80) {
    let value = 0;
    for (let i = 1; i < buf.length; i++) value = value * 256 + (buf[i] ?? 0);
    return value;
  }
  const text = cString(buf).trim();
  return text ? Number.parseInt(text, 8) : 0;
}
