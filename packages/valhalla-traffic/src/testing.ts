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
