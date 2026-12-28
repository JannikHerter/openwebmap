import { createReadStream } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream";
import { constants, createZstdDecompress } from "node:zlib";

/** The files of a stream (e.g. <archive>/flow/ndw-speed), oldest first. */
export async function filesOf(dir: string): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((e) => e.isFile() && e.name.endsWith(".ndjson.zst"))
    .map((e) => join(e.parentPath, e.name))
    .sort();
}

/**
 * The lines of a file. A last frame cut off by a crash ends it without an error, with the lines
 * that are complete: nothing was written after it. A damaged file throws.
 */
export async function* linesOf(file: string): AsyncGenerator<unknown> {
  // (e_flush: a frame that isn't complete is no error, and nothing read before it gets lost)
  const unzstd = createZstdDecompress({ finishFlush: constants.ZSTD_e_flush });
  // (an error of either stream reaches the loop below through the one it reads)
  const packed = createReadStream(file);
  const unpacked = pipeline(packed, unzstd, () => {});
  const utf8 = new TextDecoder();
  let rest = "";
  for await (const chunk of unpacked) {
    const lines = (rest + utf8.decode(chunk as Buffer, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) yield JSON.parse(line);
  }
  // (Node 24.18 and 25.9 end quietly after the first frame)
  if (unzstd.bytesWritten < packed.bytesRead)
    throw new Error(`Node ${process.version} can't read all of ${file}: use 24.22 or a later 24`);
}
