import {
  closeSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { hostname } from "node:os";

/**
 * Lock file enforcing "one traffic service per traffic.tar".
 *
 * Two writers on the same archive would wipe each other's speeds (each one resets the archive
 * on startup and clears edges it doesn't know about). Typical cause: `pnpm dev:traffic`
 * while the Docker `traffic` container is running.
 *
 * The owner refreshes the lock file's mtime (heartbeat). PIDs alone don't work here: the
 * host and a container have different PID namespaces, so a fresh heartbeat is what counts.
 * A lock is stale when its heartbeat is older than `staleMs`, or when it was written on
 * this host by a process that no longer exists (or by our own PID, e.g. a restarted
 * container where we are PID 1 again).
 */

export interface LockOwner {
  pid: number;
  host: string;
  startedAt: string;
}

export class LockHeldError extends Error {
  readonly owner: LockOwner | undefined;
  constructor(path: string, owner: LockOwner | undefined) {
    super(
      `another traffic service is writing this traffic archive (lock ${path}, ` +
        `${owner ? `pid ${owner.pid} on ${owner.host} since ${owner.startedAt}` : "unknown owner"}). ` +
        "Stop it first — only one writer per traffic.tar is allowed.",
    );
    this.owner = owner;
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: exists but belongs to someone else
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class WriterLock {
  readonly path: string;
  private readonly staleMs: number;
  private held = false;

  constructor(path: string, staleMs = 90_000) {
    this.path = path;
    this.staleMs = staleMs;
  }

  get isHeld(): boolean {
    return this.held;
  }

  /** Reads the current owner, or undefined if there is no (readable) lock. */
  owner(): LockOwner | undefined {
    try {
      return JSON.parse(readFileSync(this.path, "utf8")) as LockOwner;
    } catch {
      return undefined;
    }
  }

  private isStale(now: number): boolean {
    let mtime: number;
    try {
      mtime = statSync(this.path).mtimeMs;
    } catch {
      return true; // vanished
    }
    if (now - mtime > this.staleMs) return true;
    const owner = this.owner();
    if (!owner) return true;
    if (owner.host === hostname()) {
      return owner.pid === process.pid || !processAlive(owner.pid);
    }
    return false;
  }

  /** Takes the lock or throws LockHeldError. */
  acquire(now = Date.now()): void {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.path, "wx");
        const owner: LockOwner = {
          pid: process.pid,
          host: hostname(),
          startedAt: new Date(now).toISOString(),
        };
        writeSync(fd, JSON.stringify(owner));
        closeSync(fd);
        this.held = true;
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        if (!this.isStale(now)) throw new LockHeldError(this.path, this.owner());
        try {
          unlinkSync(this.path);
        } catch {
          // someone else removed it — retry
        }
      }
    }
    throw new LockHeldError(this.path, this.owner());
  }

  /** Refreshes the heartbeat. Call at least every `staleMs / 3`. */
  heartbeat(now = Date.now()): void {
    if (!this.held) return;
    const t = new Date(now);
    try {
      utimesSync(this.path, t, t);
    } catch {
      // lock file deleted from outside — recreate it so others still see us
      this.held = false;
      this.acquire(now);
    }
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    try {
      const owner = this.owner();
      if (owner?.pid === process.pid && owner.host === hostname()) unlinkSync(this.path);
    } catch {
      // already gone
    }
  }
}
