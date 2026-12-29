/*
 * Reads the files in a ZIP (Google Takeout, KMZ, OsmAnd's exports) with the browser's own
 * `DecompressionStream`. Only the list of contents and the wanted files are read from the disk: an
 * export of a whole Google account has gigabytes of photos next to the saved places.
 */

/** A file in a ZIP. `chunks` unpacks it piece by piece, so that the reader can stop; throws if it can't. */
export interface ZipEntry {
  name: string;
  chunks(): AsyncGenerator<Uint8Array>;
}

/** The list of contents of hundreds of thousands of files. */
const MAX_DIRECTORY = 50_000_000;
/** A 32-bit field with this value has its actual value in a ZIP64 record. */
const ZIP64 = 0xffffffff;

const slice = async (file: Blob, from: number, to: number) =>
  new DataView(await file.slice(from, to).arrayBuffer());

function uint64(view: DataView, at: number) {
  const value = Number(view.getBigUint64(at, true));
  if (!Number.isSafeInteger(value)) throw new Error("ZIP: number too large");
  return value;
}

/** The files in a ZIP. Throws if it is none, or damaged. */
export async function zipEntries(file: Blob): Promise<Iterable<ZipEntry>> {
  // Up to 65535 bytes of comment after the end record, and a possible ZIP64 locator before it.
  const tailAt = Math.max(0, file.size - (20 + 22 + 65_535));
  const tail = await slice(file, tailAt, file.size);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("ZIP: no end record");
  let count = tail.getUint16(end + 10, true);
  let size = tail.getUint32(end + 12, true);
  let from = tail.getUint32(end + 16, true);
  let directoryEnd = tailAt + end;
  const locator = end - 20;
  const needs64 = from === ZIP64 || size === ZIP64;
  if (
    (needs64 || count === 0xffff) &&
    locator >= 0 &&
    tail.getUint32(locator, true) === 0x07064b50
  ) {
    // The ZIP64 end record can have an extension. Read just its fixed fields.
    directoryEnd = uint64(tail, locator + 8);
    if (directoryEnd > tailAt + locator - 56 || tail.getUint32(locator + 16, true) !== 1)
      throw new Error("ZIP: invalid ZIP64 locator");
    const record = await slice(file, directoryEnd, directoryEnd + 56);
    if (
      record.getUint32(0, true) !== 0x06064b50 ||
      uint64(record, 4) !== tailAt + locator - directoryEnd - 12
    )
      throw new Error("ZIP: invalid ZIP64 end record");
    count = uint64(record, 32);
    size = uint64(record, 40);
    from = uint64(record, 48);
  } else if (needs64) {
    throw new Error("ZIP: missing ZIP64 locator");
  }
  if (size > MAX_DIRECTORY || from > directoryEnd - size)
    throw new Error("ZIP: unreadable list of contents");
  return entries(file, await slice(file, from, from + size), count, from);
}

/** Keep just the directory in memory. Look up sizes and offsets only for the files we open. */
function* entries(file: Blob, list: DataView, count: number, directoryAt: number) {
  const decoder = new TextDecoder();
  // (0xffff: that many or more)
  for (let n = 0, at = 0; (n < count || count === 0xffff) && at + 46 <= list.byteLength; n++) {
    if (list.getUint32(at, true) !== 0x02014b50) break;
    const entry = at;
    const nameLength = list.getUint16(at + 28, true);
    const name = decoder.decode(new Uint8Array(list.buffer, at + 46, nameLength));
    at += 46 + nameLength + list.getUint16(at + 30, true) + list.getUint16(at + 32, true);
    yield { name, chunks: () => unpack(file, list, entry, directoryAt) };
  }
}

/** Only this entry's ZIP64 field, even when other extra fields precede or follow it. */
function zip64Extra(list: DataView, entry: number) {
  let at = entry + 46 + list.getUint16(entry + 28, true);
  const end = at + list.getUint16(entry + 30, true);
  while (at + 4 <= end) {
    const id = list.getUint16(at, true);
    const length = list.getUint16(at + 2, true);
    at += 4;
    if (at + length > end) break;
    if (id === 1) return new DataView(list.buffer, at, length);
    at += length;
  }
  throw new Error("ZIP: missing ZIP64 field");
}

async function* unpack(file: Blob, list: DataView, entry: number, directoryAt: number) {
  const encrypted = list.getUint16(entry + 8, true) & 1;
  const method = list.getUint16(entry + 10, true);
  if (encrypted || (method !== 0 && method !== 8))
    throw new Error("ZIP: encrypted, or packed another way");
  let packed = list.getUint32(entry + 20, true);
  let local = list.getUint32(entry + 42, true);
  if (packed === ZIP64 || local === ZIP64) {
    // Only the fields marked 0xffffffff are present, in order of unpacked size, packed size, offset.
    const extra = zip64Extra(list, entry);
    let at = list.getUint32(entry + 24, true) === ZIP64 ? 8 : 0;
    if (packed === ZIP64) {
      packed = uint64(extra, at);
      at += 8;
    }
    if (local === ZIP64) local = uint64(extra, at);
  }
  if (local > directoryAt - 30) throw new Error("ZIP: damaged");
  const head = await slice(file, local, local + 30);
  if (head.byteLength < 30 || head.getUint32(0, true) !== 0x04034b50)
    throw new Error("ZIP: damaged");
  const from = local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  if (packed > directoryAt - from) throw new Error("ZIP: damaged");
  const data = file.slice(from, from + packed).stream();
  yield* chunksOf(method === 8 ? data.pipeThrough(new DecompressionStream("deflate-raw")) : data);
}

/** A stream piece by piece. (Safari can't `for await` over the stream itself before version 27.) */
export async function* chunksOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    // (the reader stopped early, or the data is damaged)
    await reader.cancel().catch(() => {});
  }
}
