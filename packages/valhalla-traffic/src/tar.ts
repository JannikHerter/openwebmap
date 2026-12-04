import { readSync } from "node:fs";
import { tileKeyFromPath } from "./graph-id.ts";

const TAR_BLOCK = 512;

export interface TarTile {
  tileKey: number;
  path: string;
  /** Byte offset of the entry's data inside the archive. */
  offset: number;
  size: number;
}

/**
 * Lists the routing tiles (`<level>/<tile>.gph` entries) in a tar file such as Valhalla's
 * `valhalla_tiles.tar` or `traffic.tar`, without reading their data.
 */
export function listTarTiles(fd: number, fileSize: number): TarTile[] {
  const tiles: TarTile[] = [];
  const header = Buffer.alloc(TAR_BLOCK);
  let pos = 0;
  let longName: string | undefined;

  while (pos + TAR_BLOCK <= fileSize) {
    readSync(fd, header, 0, TAR_BLOCK, pos);
    if (header.every((b) => b === 0)) break; // end-of-archive marker

    const size = parseOctal(header.subarray(124, 136));
    const type = String.fromCharCode(header[156] ?? 0);
    const offset = pos + TAR_BLOCK;
    const path =
      longName ??
      joinUstarName(cString(header.subarray(345, 500)), cString(header.subarray(0, 100)));
    longName = undefined;

    if (type === "L") {
      const buf = Buffer.alloc(size);
      readSync(fd, buf, 0, size, offset);
      longName = cString(buf);
    } else if ((type === "0" || type === "\0") && path.endsWith(".gph")) {
      const tileKey = tileKeyFromPath(path);
      if (tileKey !== undefined) tiles.push({ tileKey, path, offset, size });
    }

    pos = offset + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
  }
  return tiles;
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
