import * as real from "node:fs";
import { dirname, join, relative } from "node:path";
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
  /** Writes fail with ENOSPC from now on. */
  full = false;

  constructor(kernel: Kernel, dir: string) {
    this.kernel = kernel;
    this.dir = dir;
    real.mkdirSync(dir, { recursive: true });
  }

  /** The real path of one in the bottle. */
  at(path: string): string {
    if (path === BOTTLE_ROOT || path.startsWith(`${BOTTLE_ROOT}/`))
      return join(this.dir, relative(BOTTLE_ROOT, path));
    return path;
  }

  private inside(path: string): boolean {
    return path.startsWith(BOTTLE_ROOT);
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

  /** Replaces a file as `mv new old` does: another inode, readers keep the old one. */
  replace(path: string, data: Uint8Array): void {
    const target = this.at(path);
    real.mkdirSync(dirname(target), { recursive: true });
    real.writeFileSync(`${target}.new`, data);
    real.renameSync(`${target}.new`, target);
    this.known.set(path, { ino: ++this.lastIno, mtimeMs: this.kernel.now });
  }

  remove(path: string): void {
    real.rmSync(this.at(path), { force: true, recursive: true });
    this.known.delete(path);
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
    const writable = (path: string) => {
      if (!files.inside(path)) throw code("EROFS", `the bottle writes nothing outside, ${path}`);
      if (files.full) throw code("ENOSPC", path);
    };
    const missing = (name: string) => () => {
      throw new Error(`node:fs ${name} isn't in the bottle yet (packages/bottle/src/sim/files.ts)`);
    };
    const shims: Record<string, unknown> = {
      existsSync: (path: real.PathLike) => files.exists(text(path)),
      openSync(path: real.PathLike, flags: string | number = "r", mode?: number) {
        const name = text(path);
        const writes = flags !== "r" && flags !== real.constants.O_RDONLY;
        if (writes) writable(name);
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
          writable(name);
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
        writable(name);
        if (!files.exists(name)) files.known.delete(name);
        real.writeFileSync(files.at(name), data);
        files.touched(name);
      },
      mkdirSync(path: real.PathLike, options?: real.MakeDirectoryOptions) {
        writable(text(path));
        return real.mkdirSync(files.at(text(path)), options);
      },
      unlinkSync(path: real.PathLike) {
        const name = text(path);
        writable(name);
        real.unlinkSync(files.at(name));
        files.known.delete(name);
      },
      renameSync(from: real.PathLike, to: real.PathLike) {
        writable(text(to));
        real.renameSync(files.at(text(from)), files.at(text(to)));
        files.known.set(text(to), files.entry(text(from)));
        files.known.delete(text(from));
      },
      utimesSync(path: real.PathLike, _atime: number | Date, mtime: number | Date) {
        const name = text(path);
        if (!files.exists(name)) throw code("ENOENT", name);
        files.entry(name).mtimeMs = mtime instanceof Date ? mtime.getTime() : Number(mtime) * 1000;
      },
      constants: real.constants,
    };
    return Object.fromEntries(
      Object.keys(real)
        .filter((name) => name !== "default")
        .map((name) => [
          name,
          shims[name] ??
            (typeof (real as Record<string, unknown>)[name] === "function"
              ? missing(name)
              : (real as Record<string, unknown>)[name]),
        ]),
    );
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
