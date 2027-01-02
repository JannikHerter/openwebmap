import { appendFile, mkdir, readdir, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { constants, zstdCompress } from "node:zlib";

const compress = promisify(zstdCompress);

export interface BudgetOptions {
  dir: string;
  /** The archive never gets larger than this. */
  maxBytes: number;
  /** … and never leaves less than this on the disk, which the live services write to as well. */
  minFreeBytes: number;
  /** Free bytes on the disk of `dir`; default: asks the system. */
  free?: () => Promise<number>;
}

async function sizeOf(dir: string): Promise<number> {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true }))
    if (e.isFile()) total += (await stat(join(e.parentPath, e.name))).size;
  return total;
}

/**
 * How much may still be written. When it is used up the archive stops recording and says so
 * (`/health`): it deletes nothing, because what it has can't be had again.
 */
export class Budget {
  private readonly opts: BudgetOptions;
  bytes = 0;
  /** When something was written last (ms; 0: never). */
  wroteAt = 0;
  /** Why nothing is recorded; undefined: all is well. */
  problem: string | undefined;

  constructor(opts: BudgetOptions) {
    this.opts = opts;
  }

  async init(): Promise<void> {
    await mkdir(this.opts.dir, { recursive: true });
    this.bytes = await sizeOf(this.opts.dir);
  }

  /** Whether `bytes` more may be written: they count from then on (two streams can ask at once). */
  async take(bytes: number): Promise<boolean> {
    const { dir, maxBytes, minFreeBytes } = this.opts;
    const free = this.opts.free
      ? await this.opts.free()
      : await statfs(dir).then((s) => s.bavail * s.bsize);
    const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;
    this.problem =
      this.bytes + bytes > maxBytes
        ? `the archive has reached its limit of ${gb(maxBytes)}`
        : free - bytes < minFreeBytes
          ? `only ${gb(free)} free on the disk (limit ${gb(minFreeBytes)})`
          : undefined;
    if (this.problem !== undefined) return false;
    this.bytes += bytes;
    return true;
  }
}

/**
 * Appends lines of JSON to one file per stream, day or month (UTC) and start of the service:
 *
 *   <dir>/<stream>/2026-12/2026-12-24T083000Z.ndjson.zst
 *
 * Each `append` is one zstd frame, so `zstdcat` reads a file while it grows. A crash can only
 * cut off the last frame, and nothing is written after it: the next start opens a new file.
 *
 * Whatever a file's lines refer to (row numbers, stop patterns) has to be in it, so a recorder
 * asks `begins()` first and then starts over.
 */
export class StreamWriter {
  private readonly dir: string;
  private readonly budget: Budget;
  /** How much of the ISO time a file is for: "2026-12-24" or "2026-12". */
  private readonly digits: 10 | 7;
  private file: string | undefined;
  private period = "";

  constructor(dir: string, budget: Budget, per: "day" | "month" = "day") {
    this.dir = dir;
    this.budget = budget;
    this.digits = per === "day" ? 10 : 7;
  }

  /** Whether the next `append` opens a new file. */
  begins(now: number): boolean {
    return this.file === undefined || this.period !== this.periodOf(now);
  }

  /** Ends the file, when the recorder has lost track of what its lines so far say. */
  end(): void {
    this.file = undefined;
  }

  private periodOf(now: number): string {
    return new Date(now).toISOString().slice(0, this.digits);
  }

  /** False: not written (no room). The next one opens a new file, as after an error. */
  async append(lines: readonly unknown[], now: number): Promise<boolean> {
    const current = this.begins(now) ? undefined : this.file;
    this.file = undefined;
    const text = lines.map((l) => `${JSON.stringify(l)}\n`).join("");
    const frame = await compress(text, {
      params: { [constants.ZSTD_c_compressionLevel]: 9, [constants.ZSTD_c_checksumFlag]: 1 },
    });
    if (!(await this.budget.take(frame.byteLength))) return false;
    if (current) await appendFile(current, frame);
    const file = current ?? (await this.create(frame, now));
    this.budget.wroteAt = now;
    this.file = file;
    return true;
  }

  /** Never an existing file: its last frame may be cut off. */
  private async create(frame: Uint8Array, now: number): Promise<string> {
    this.period = this.periodOf(now);
    const iso = new Date(now).toISOString();
    const dir = join(this.dir, iso.slice(0, 7));
    await mkdir(dir, { recursive: true });
    for (let n = 0; ; n++) {
      const name = `${iso.slice(0, 19).replaceAll(":", "")}Z${n ? `_${n}` : ""}.ndjson.zst`;
      const file = join(dir, name);
      try {
        await writeFile(file, frame, { flag: "wx" });
        return file;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
  }
}
