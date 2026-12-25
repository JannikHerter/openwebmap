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

const slice = async (file: Blob, from: number, to: number) =>
  new DataView(await file.slice(from, to).arrayBuffer());

/** The files in a ZIP; throws if it is none, or damaged. */
export async function zipEntries(file: Blob): Promise<ZipEntry[]> {
  // the end record has a comment of up to 64 kB behind it
  const tailAt = Math.max(0, file.size - 65_557);
  const tail = await slice(file, tailAt, file.size);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("ZIP: no end record");
  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const from = tail.getUint32(end + 16, true);
  if (size > MAX_DIRECTORY || from + size > file.size)
    throw new Error("ZIP: unreadable list of contents");
  const list = await slice(file, from, from + size);
  const entries: ZipEntry[] = [];
  // (0xffff: that many or more)
  for (let n = 0, at = 0; (n < count || count === 0xffff) && at + 46 <= size; n++) {
    if (list.getUint32(at, true) !== 0x02014b50) break;
    const packed = list.getUint32(at + 20, true);
    const nameLength = list.getUint16(at + 28, true);
    const local = list.getUint32(at + 42, true);
    const encrypted = list.getUint16(at + 8, true) & 1;
    const method = list.getUint16(at + 10, true);
    const name = new TextDecoder().decode(new Uint8Array(list.buffer, at + 46, nameLength));
    at += 46 + nameLength + list.getUint16(at + 30, true) + list.getUint16(at + 32, true);
    entries.push({ name, chunks: () => unpack(file, local, packed, encrypted ? -1 : method) });
  }
  return entries;
}

async function* unpack(file: Blob, local: number, packed: number, method: number) {
  if (method !== 0 && method !== 8) throw new Error("ZIP: encrypted, or packed another way");
  const head = await slice(file, local, local + 30);
  if (head.byteLength < 30 || head.getUint32(0, true) !== 0x04034b50)
    throw new Error("ZIP: damaged");
  const from = local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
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
