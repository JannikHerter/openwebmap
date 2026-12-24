import { createReadStream } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createZstdDecompress } from "node:zlib";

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
 * The lines of a file. A last frame cut off by a crash ends it without an error: everything
 * before that is good, and nothing was written after.
 */
export async function* linesOf(file: string): AsyncGenerator<unknown> {
  const unpacked = createReadStream(file).compose(createZstdDecompress());
  const utf8 = new TextDecoder();
  let rest = "";
  try {
    for await (const chunk of unpacked) {
      const lines = (rest + utf8.decode(chunk as Buffer, { stream: true })).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) yield JSON.parse(line);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "Z_BUF_ERROR") throw e;
  }
}
