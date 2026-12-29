import * as real from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { Kernel } from "./kernel.ts";

/** Where the bottle's own files seem to be, for the code in it: the same in every run. */
export const BOTTLE_ROOT = "/bottle";

interface Known {
  ino: number;
  mtimeMs: number;
}

const code = (name: string, path: string) =>
  Object.assign(new Error(`${name}: ${path}`), { code: name });

/**
 * The bottle's disk: real files in a folder of the run (Valhalla and SQLite need real ones),
 * seen under `/bottle`. Inode numbers and times are the bottle's own, as the real ones differ
 * from run to run, and nothing waits for the disk (`fsync`). Outside `/bottle` the code sees
 * only what exists in the repository and the machine, to read; settings of this checkout
 * (`.env`) don't exist.
 */
export class Files {
  readonly dir: string;
  private readonly kernel: Kernel;
  private readonly known = new Map<string, Known>();
  private readonly open = new Map<number, string>();
  private lastIno = 1000;

  constructor(kernel: Kernel, dir: string) {
    this.kernel = kernel;
    this.dir = dir;
    real.mkdirSync(dir, { recursive: true });
  }

  /** The real path of one in the bottle. */
  at(path: string): string {
    return this.inside(path) ? join(this.dir, relative(BOTTLE_ROOT, path)) : path;
  }

  private inside(path: string): boolean {
    return `${resolve(path)}/`.startsWith(`${BOTTLE_ROOT}/`);
  }

  /** The real path of one that a process writes to: nothing outside the bottle. */
  toWrite(path: string): string {
    if (!this.inside(path)) throw code("EROFS", `the bottle writes nothing outside, ${path}`);
    return this.at(path);
  }

  private exists(path: string): boolean {
    if (/\/\.env$/.test(path)) return false;
    return real.existsSync(this.at(path));
  }

  private entry(path: string): Known {
    let known = this.known.get(path);
    if (!known) {
      known = { ino: ++this.lastIno, mtimeMs: this.kernel.now };
      this.known.set(path, known);
    }
    return known;
  }

  private touched(path: string): void {
    this.entry(path).mtimeMs = this.kernel.now;
  }

  /** Replaces a file as `mv new old` does: another inode and its own date, readers keep the old one. */
  replace(path: string, data: Uint8Array, mtimeMs = this.kernel.now): void {
    const target = this.at(path);
    real.mkdirSync(dirname(target), { recursive: true });
    real.writeFileSync(`${target}.new`, data);
    real.renameSync(`${target}.new`, target);
    this.known.set(path, { ino: ++this.lastIno, mtimeMs });
  }

  private stat(path: string, stats: real.Stats): real.Stats {
    const { ino, mtimeMs } = this.entry(path);
    return Object.assign(stats, {
      ino,
      mtimeMs,
      mtime: new Date(mtimeMs),
      ctimeMs: mtimeMs,
      atimeMs: mtimeMs,
      birthtimeMs: mtimeMs,
    });
  }

  /** `node:fs` for one process. `opened` collects its file descriptors, closed when it dies. */
  module(opened: Set<number>): Record<string, unknown> {
    const files = this;
    const text = (path: real.PathLike) =>
      path instanceof URL ? decodeURIComponent(path.pathname) : String(path);
    const missing = (name: string) => () => {
      throw new Error(`node:fs ${name} isn't in the bottle yet (packages/bottle/src/sim/files.ts)`);
    };
    const shims: Record<string, unknown> = {
      existsSync: (path: real.PathLike) => files.exists(text(path)),
      openSync(path: real.PathLike, flags: string | number = "r", mode?: number) {
        const name = text(path);
        const writes = flags !== "r" && flags !== real.constants.O_RDONLY;
        if (writes) files.toWrite(name);
        if (!files.exists(name) && /\.env$/.test(name)) throw code("ENOENT", name);
        const before = real.existsSync(files.at(name));
        const fd = real.openSync(files.at(name), flags, mode);
        if (!before) files.known.delete(name);
        if (!before || (typeof flags === "string" && flags.startsWith("w"))) files.touched(name);
        files.open.set(fd, name);
        opened.add(fd);
        return fd;
      },
      closeSync(fd: number) {
        real.closeSync(fd);
        files.open.delete(fd);
        opened.delete(fd);
      },
      readSync: real.readSync,
      writeSync(fd: number, ...rest: unknown[]) {
        const name = files.open.get(fd);
        if (name) {
          files.toWrite(name);
          files.touched(name);
        }
        return (real.writeSync as (...args: unknown[]) => number)(fd, ...rest);
      },
      fdatasyncSync() {},
      fsyncSync() {},
      fstatSync(fd: number, options?: real.StatOptions) {
        const name = files.open.get(fd);
        const stats = real.fstatSync(fd, options as undefined);
        return name ? files.stat(name, stats) : stats;
      },
      statSync(path: real.PathLike, options?: real.StatSyncOptions) {
        const name = text(path);
        const stats = real.statSync(files.at(name), options as undefined);
        return stats && files.stat(name, stats);
      },
      readFileSync(path: real.PathLike, options?: undefined) {
        const name = text(path);
        if (!files.exists(name)) throw code("ENOENT", name);
        return real.readFileSync(files.at(name), options);
      },
      writeFileSync(path: real.PathLike, data: string | Uint8Array) {
        const name = text(path);
        const at = files.toWrite(name);
        if (!files.exists(name)) files.known.delete(name);
        real.writeFileSync(at, data);
        files.touched(name);
      },
      mkdirSync(path: real.PathLike, options?: real.MakeDirectoryOptions) {
        return real.mkdirSync(files.toWrite(text(path)), options);
      },
      unlinkSync(path: real.PathLike) {
        const name = text(path);
        real.unlinkSync(files.toWrite(name));
        files.known.delete(name);
      },
      renameSync(from: real.PathLike, to: real.PathLike) {
        real.renameSync(files.toWrite(text(from)), files.toWrite(text(to)));
        files.known.set(text(to), files.entry(text(from)));
        files.known.delete(text(from));
      },
      utimesSync(path: real.PathLike, _atime: number | Date, mtime: number | Date) {
        const name = text(path);
        if (!files.exists(name)) throw code("ENOENT", name);
        // (a `Date` of the process's own realm)
        files.entry(name).mtimeMs = typeof mtime === "number" ? mtime * 1000 : mtime.getTime();
      },
      constants: real.constants,
    };
    // (done at once, answered later: nothing waits for the disk)
    const later =
      (name: string) =>
      async (...args: unknown[]) =>
        (shims[name] as (...args: unknown[]) => unknown)(...args);
    const promises: Record<string, unknown> = {
      readFile: later("readFileSync"),
      writeFile: later("writeFileSync"),
      rename: later("renameSync"),
    };
    const whole = (own: Record<string, unknown>, all: object, before = "") =>
      Object.fromEntries(
        Object.entries(all)
          .filter(([name]) => name !== "default")
          .map(([name, value]) => [
            name,
            own[name] ?? (typeof value === "function" ? missing(before + name) : value),
          ]),
      );
    shims.promises = whole(promises, real.promises, "promises.");
    return whole(shims, real);
  }

  /** What a process that died had open. */
  closeAll(opened: Set<number>): void {
    for (const fd of opened) {
      real.closeSync(fd);
      this.open.delete(fd);
    }
    opened.clear();
  }
}
