// scripts/dev/heavy-lock.sh: slots in a temporary OWM_HEAVY_DIR.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../heavy-lock.sh");

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-heavy-"));
  return () => rmSync(dir, { recursive: true, force: true });
});

function env(extra: Record<string, string> = {}) {
  const e: Record<string, string | undefined> = { ...process.env, OWM_HEAVY_DIR: dir, ...extra };
  delete e.OWM_HEAVY_LOCKED;
  return e;
}

function run(args: string[], extra: Record<string, string> = {}) {
  return new Promise<{ code: number; out: string }>((done) => {
    execFile(SCRIPT, args, { env: env(extra), timeout: 30_000 }, (error, stdout, stderr) => {
      done({
        code: error ? (typeof error.code === "number" ? error.code : -1) : 0,
        out: stdout + stderr,
      });
    });
  });
}

/** Starts a job that holds a slot until `release` exists; resolves once it holds it. */
async function holdSlot(release: string, extra: Record<string, string> = {}) {
  const started = join(dir, `started-${Math.random()}`);
  const child = spawn(
    SCRIPT,
    ["--", "bash", "-c", `touch ${started}; until [ -e ${release} ]; do sleep 0.1; done`],
    { env: env(extra), stdio: "ignore" },
  );
  while (!existsSync(started)) await new Promise((r) => setTimeout(r, 50));
  return child;
}

describe("heavy-lock.sh", () => {
  it("runs the command and passes on its exit status and output", async () => {
    const r = await run(["--", "bash", "-c", "echo hello; exit 3"]);
    expect(r.code).toBe(3);
    expect(r.out).toContain("hello");
  });

  it("gives up after --timeout when all slots are busy, naming the job that holds them", async () => {
    const release = join(dir, "release");
    const holder = await holdSlot(release);
    const r = await run(["--slots", "1", "--timeout", "2", "--", "true"]);
    expect(r.code).toBe(75);
    expect(r.out).toContain("no free slot after 2s");
    expect(r.out).toMatch(/slot 1: pid \d+ since .*: bash -c touch/);
    await Promise.all([new Promise((r) => holder.on("exit", r)), run(["--", "touch", release])]);
  });

  it("starts the next job as soon as a slot is free", { timeout: 15_000 }, async () => {
    const release = join(dir, "release");
    const holder = await holdSlot(release, { OWM_HEAVY_SLOTS: "1" });
    const holderExit = new Promise((r) => holder.on("exit", r));
    const waiting = run(["--slots", "1", "--timeout", "20", "--", "echo", "second"]);
    await new Promise((r) => setTimeout(r, 1000));
    await run(["--slots", "2", "--", "touch", release]); // the second slot is free
    const r = await waiting;
    await holderExit;
    expect(r.code).toBe(0);
    expect(r.out).toContain("all 1 slots are busy");
    expect(r.out).toMatch(/got slot 1 after \d+s/);
    expect(r.out).toContain("second");
  });

  it("doesn't leave the slot to a daemon the job started", async () => {
    const daemonPid = join(dir, "daemon.pid");
    // the job starts a long-lived background process (like a Gradle daemon) and ends
    const first = await run([
      "--slots",
      "1",
      "--",
      "bash",
      "-c",
      `sleep 30 >/dev/null 2>&1 & echo $! > ${daemonPid}`,
    ]);
    expect(first.code).toBe(0);
    try {
      const second = await run(["--slots", "1", "--timeout", "2", "--", "echo", "free"]);
      expect(second.code).toBe(0);
      expect(second.out).toContain("free");
    } finally {
      process.kill(Number(readFileSync(daemonPid, "utf8")));
    }
  });

  it("runs a job inside a job at once", async () => {
    const r = await run([
      "--slots",
      "1",
      "--timeout",
      "2",
      "--",
      SCRIPT,
      "--slots",
      "1",
      "--timeout",
      "2",
      "--",
      "echo",
      "nested",
    ]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("nested");
  });

  it("passes SIGTERM on to the job", async () => {
    const marker = join(dir, "terminated");
    const child = spawn(
      SCRIPT,
      ["--", "bash", "-c", `trap 'touch ${marker}; exit 143' TERM; while :; do sleep 0.1; done`],
      { env: env(), stdio: "ignore" },
    );
    await new Promise((r) => setTimeout(r, 500));
    child.kill("SIGTERM");
    const code = await new Promise((r) => child.on("exit", (c) => r(c)));
    expect(code).toBe(143);
    expect(existsSync(marker)).toBe(true);
  });

  it("refuses wrong usage", async () => {
    expect((await run([])).code).toBe(64);
    expect((await run(["true"])).code).toBe(64);
    expect((await run(["--slots", "0", "--", "true"])).code).toBe(64);
  });
});
