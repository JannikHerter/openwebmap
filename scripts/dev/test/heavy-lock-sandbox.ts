// For the tests of scripts/dev/heavy-lock.sh: its slots and queue in a temporary OWM_HEAVY_DIR
// per test, and jobs that hold a slot. Its waiting loop runs on a fast clock (fake-clock.sh):
// a job that is meant to get its slot gets --timeout 3600, so no slow machine runs into it.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach } from "vitest";

export const SCRIPT = resolve(import.meta.dirname, "../heavy-lock.sh");

/** The running test's OWM_HEAVY_DIR (once useDir() is called; not for concurrent tests). */
export let dir = "";
export function useDir() {
  beforeEach(() => {
    const own = tempDir();
    dir = own.path;
    return own.remove;
  });
}

export function tempDir() {
  const path = mkdtempSync(join(tmpdir(), "owm-heavy-"));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

export function env(extra: Record<string, string> = {}) {
  const e: Record<string, string | undefined> = {
    ...process.env,
    BASH_ENV: join(import.meta.dirname, "fake-clock.sh"),
    OWM_HEAVY_DIR: dir,
    ...extra,
  };
  delete e.OWM_HEAVY_LOCKED;
  return e;
}

export function machine(mib: number) {
  const meminfo = join(dir, `meminfo-${mib}`);
  writeFileSync(meminfo, `MemTotal:    ${mib * 1024} kB\nSwapTotal:    8388604 kB\n`);
  return { OWM_HEAVY_SLOTS: "", OWM_HEAVY_MEMINFO: meminfo };
}

/** Runs the script; `onStderr` sees its messages as they come. */
export function run(
  args: string[],
  extra: Record<string, string> = {},
  onStderr?: (data: string) => void,
) {
  return new Promise<{ code: number; out: string }>((done) => {
    const child = execFile(
      SCRIPT,
      args,
      { env: env(extra), timeout: 30_000 },
      (error, stdout, stderr) => {
        done({
          code: error ? (typeof error.code === "number" ? error.code : -1) : 0,
          out: stdout + stderr,
        });
      },
    );
    if (onStderr) child.stderr?.on("data", (d) => onStderr(String(d)));
  });
}

/** Waits until `done()` is true; throws after `ms`. No fixed sleeps: a busy machine is slow. */
export async function waitUntil(done: () => boolean, what: string, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`${what} within ${ms} ms`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export function waitForFile(path: string, ms = 10_000) {
  return waitUntil(() => existsSync(path), `${path} didn't appear`, ms);
}

export function exitOf(child: ChildProcess) {
  return new Promise<number | null>((r) => {
    if (child.exitCode !== null || child.signalCode !== null) r(child.exitCode);
    else child.on("exit", (code) => r(code));
  });
}

/** Starts a job that holds a slot until `release()`; resolves once it holds it. */
export async function holdSlot(extra: Record<string, string> = {}, profile = "batch") {
  const started = join(dir, `started-${Math.random()}`);
  const releaseFile = join(dir, `release-${Math.random()}`);
  const child = spawn(
    SCRIPT,
    [
      "--profile",
      profile,
      "--",
      "bash",
      "-c",
      `touch ${started}; until [ -e ${releaseFile} ]; do sleep 0.1; done`,
    ],
    { env: env(extra), stdio: "ignore" },
  );
  const exited = exitOf(child);
  const release = async () => {
    writeFileSync(releaseFile, "");
    await exited;
  };
  try {
    await waitForFile(started);
  } catch (error) {
    child.kill("SIGKILL");
    await release();
    throw error;
  }
  return { child, release };
}

/** The waiters' tickets in the queue. */
export function tickets() {
  const queue = join(dir, "queue");
  return existsSync(queue) ? readdirSync(queue).filter((name) => !name.startsWith(".")) : [];
}

export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
