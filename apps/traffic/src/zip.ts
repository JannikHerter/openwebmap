import { inflateRawSync } from "node:zlib";

/** No file we read out of an archive is near this: a broken or hostile one fails instead. */
const MAX_BYTES = 100 * 1024 * 1024;

const END = 0x06054b50;
const ENTRY = 0x02014b50;
const LOCAL = 0x04034b50;

/**
 * The first file in a ZIP archive whose name matches, for publishers that pack one small file.
 * Only what those archives use: stored or deflated entries, no encryption, no ZIP64.
 */
export function unzipFile(zip: Buffer, name: RegExp): Buffer {
  // the end record is the last thing in the file, but for a comment of up to 64 KB
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== END) end--;
  if (end < 0) throw new Error("not a ZIP archive");
  const entries = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < entries; i++) {
    if (zip.readUInt32LE(at) !== ENTRY) throw new Error("broken ZIP directory");
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const next = at + 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (name.test(zip.toString("utf8", at + 46, at + 46 + nameLength))) {
      const local = zip.readUInt32LE(at + 42);
      if (zip.readUInt32LE(local) !== LOCAL) throw new Error("broken ZIP entry");
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + packed);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_BYTES });
      throw new Error(`ZIP compression ${method} is not supported`);
    }
    at = next;
  }
  throw new Error(`no ${name} in the ZIP archive`);
}
