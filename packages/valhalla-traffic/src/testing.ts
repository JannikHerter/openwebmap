/**
 * Test helpers: build small traffic.tar files in memory (same layout as Valhalla's
 * valhalla_build_extract output). Not used at runtime.
 */

function tarHeader(name: string, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  h.write("00000000000\0", 136);
  h.write("        ", 148); // checksum placeholder
  h.write("0", 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return h;
}

export function trafficTile(tileId: number, edgeCount: number): Buffer {
  const buf = Buffer.alloc(32 + edgeCount * 8);
  buf.writeBigUInt64LE(BigInt(tileId), 0);
  buf.writeUInt32LE(edgeCount, 16);
  buf.writeUInt32LE(3, 20);
  return buf;
}

export function buildTar(entries: Array<[string, Buffer]>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, data] of entries) {
    parts.push(tarHeader(name, data.length), data);
    const pad = (512 - (data.length % 512)) % 512;
    parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

/** A directed edge for `graphTile` (fields as in valhalla/baldr/directededge.h). */
export interface TestEdge {
  endNode: number;
  /** Index of the opposing edge among the end node's edges. */
  oppIndex: number;
  length: number;
  speed?: number;
  use?: number;
  classification?: number;
  forwardAccess?: number;
  reverseAccess?: number;
  isShortcut?: boolean;
  /** Shortcut mask (non-zero on shortcuts). */
  shortcut?: number;
  /** Mask of the shortcuts superseding this edge (on a shortcut's first edge). */
  superseded?: number;
}

function setBits(buf: Buffer, wordAt: number, bit: number, width: number, value: number): void {
  const word = buf.readBigUInt64LE(wordAt);
  const mask = ((1n << BigInt(width)) - 1n) << BigInt(bit);
  buf.writeBigUInt64LE((word & ~mask) | ((BigInt(value) << BigInt(bit)) & mask), wordAt);
}

/**
 * A routing tile in Valhalla's binary layout with only what shortcut recovery reads: the
 * header counts, nodes (edge ranges) and directed edges. Edges are listed per node.
 */
export function graphTile(tileKey: number, nodes: TestEdge[][]): Buffer {
  const edgeCount = nodes.reduce((n, edges) => n + edges.length, 0);
  const buf = Buffer.alloc(272 + nodes.length * 32 + edgeCount * 48);
  setBits(buf, 0, 0, 46, tileKey);
  setBits(buf, 40, 0, 21, nodes.length);
  setBits(buf, 40, 21, 21, edgeCount);
  buf.writeUInt32LE(buf.length, 224); // tile_size_
  let edgeIndex = 0;
  nodes.forEach((edges, n) => {
    const node = 272 + n * 32;
    setBits(buf, node + 8, 0, 21, edgeIndex);
    setBits(buf, node + 8, 21, 7, edges.length);
    for (const e of edges) {
      const at = 272 + nodes.length * 32 + edgeIndex * 48;
      setBits(buf, at, 0, 46, e.endNode);
      setBits(buf, at, 54, 7, e.oppIndex);
      setBits(buf, at + 16, 0, 8, e.speed ?? 100);
      setBits(buf, at + 16, 40, 6, e.use ?? 0);
      setBits(buf, at + 16, 54, 3, e.classification ?? 0);
      setBits(buf, at + 24, 0, 12, e.forwardAccess ?? 0xfff);
      setBits(buf, at + 24, 12, 12, e.reverseAccess ?? 0xfff);
      setBits(buf, at + 32, 32, 24, e.length);
      setBits(buf, at + 40, 32 + 14, 7, e.shortcut ?? 0);
      setBits(buf, at + 40, 32 + 21, 7, e.superseded ?? 0);
      setBits(buf, at + 40, 32 + 28, 1, e.isShortcut ? 1 : 0);
      edgeIndex++;
    }
  });
  return buf;
}
