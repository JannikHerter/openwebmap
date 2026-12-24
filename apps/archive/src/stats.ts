// What the archive has: per stream its files, size and lines, and whether they can be read.
//
//   node apps/archive/src/stats.ts [<dir>] [<stream, e.g. flow/ndw-speed>]
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { config } from "./config.ts";
import { filesOf, linesOf } from "./reader.ts";

const [dir = config.dir, only] = process.argv.slice(2);
const streams = only
  ? [only]
  : (
      await Promise.all(
        ["flow", "shapes", "events", "trips"].map(async (kind) =>
          (await readdir(join(dir, kind)).catch(() => [])).map((name) => `${kind}/${name}`),
        ),
      )
    ).flat();
let total = 0;
for (const stream of streams) {
  const files = await filesOf(join(dir, stream));
  let bytes = 0;
  let lines = 0;
  for (const file of files) {
    bytes += (await stat(file)).size;
    for await (const _ of linesOf(file)) lines++;
  }
  total += bytes;
  const mb = (bytes / 1e6).toFixed(2).padStart(9);
  console.log(
    `${stream.padEnd(28)} ${String(files.length).padStart(5)} files ${mb} MB ${lines} lines`,
  );
}
console.log(`${(total / 1e6).toFixed(2)} MB`);
