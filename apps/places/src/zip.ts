import { crc32, inflateRawSync } from "node:zlib";

/** The first file of a ZIP archive, still packed (`method` 8: deflate, 0: as it is). */
export function firstEntry(
  zip: Buffer,
  maxBytes: number,
  onlyFile?: string,
): { data: Buffer; method: number; crc: number } {
  // end of central directory: at least 22 bytes from the end (more with a comment)
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--)
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error("not a zip file");
  const central = zip.readUInt32LE(eocd + 16);
  if (zip.readUInt32LE(central) !== 0x02014b50) throw new Error("bad zip directory");
  if (
    onlyFile &&
    (zip.readUInt16LE(eocd + 10) !== 1 ||
      zip.toString("utf8", central + 46, central + 46 + zip.readUInt16LE(central + 28)) !==
        onlyFile)
  )
    throw new Error("unexpected zip contents");
  const method = zip.readUInt16LE(central + 10);
  const size = zip.readUInt32LE(central + 20);
  const unpacked = zip.readUInt32LE(central + 24);
  const local = zip.readUInt32LE(central + 42);
  if (unpacked > maxBytes) throw new Error("zip entry too large");
  if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error("bad zip entry");
  const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
  if (method !== 0 && method !== 8) throw new Error(`zip method ${method}`);
  return { data: zip.subarray(start, start + size), method, crc: zip.readUInt32LE(central + 16) };
}

/** Extract the first file. With onlyFile, require exactly that file and check its CRC. */
export function unzipFirst(zip: Buffer, maxBytes = 8 * 1024 * 1024, onlyFile?: string): Buffer {
  const { data, method, crc } = firstEntry(zip, maxBytes, onlyFile);
  const bytes =
    method === 0 ? Buffer.from(data) : inflateRawSync(data, { maxOutputLength: maxBytes });
  if (onlyFile && (bytes.length > maxBytes || crc32(bytes) !== crc))
    throw new Error("bad zip contents");
  return bytes;
}
