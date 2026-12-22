// The watchdog of scripts/dev/heavy-lock.sh, which stops idle jobs and those over their time.
// It measures a job's CPU time and I/O, so its minute lasts a real second here. The tests
// mostly wait: they run at the same time, each in an OWM_HEAVY_DIR of its own.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { env, exitOf, run, SCRIPT, tempDir, waitForFile } from "./heavy-lock-sandbox.ts";

// Without a systemd scope it watches the job's process group.
const modes = ["its scope", "its process group"] as const;

const removers: (() => void)[] = [];
afterAll(() => {
  for (const remove of removers) remove();
});

function setUp(mode: (typeof modes)[number]) {
  const { path: dir, remove } = tempDir();
  removers.push(remove);
  const e: Record<string, string> = {
    OWM_HEAVY_DIR: dir,
    OWM_HEAVY_MINUTE: "1",
    OWM_HEAVY_SLOTS: "1",
  };
  if (mode === "its process group") e.XDG_RUNTIME_DIR = dir;
  /** The rows of heavy.tsv, split into columns. */
  const metrics = () =>
    readFileSync(join(dir, "heavy.tsv"), "utf8")
      .trim()
      .split("\n")
      .map((row) => row.split("\t"));
  return { dir, e, metrics };
}

describe.concurrent.each(modes)("heavy-lock.sh, the watchdog (%s)", (mode) => {
  it("frees the slot of a job that has gone idle, for the next one", async () => {
    const { dir, e, metrics } = setUp(mode);
    const idle = run(["--idle", "2", "--", "bash", "-c", "sleep 300; echo not reached"], e);
    await waitForFile(join(dir, "slot-1.info"));
    const next = await run(["--timeout", "3600", "--", "echo", "next"], e);
    expect(next.code).toBe(0);
    // Waiters see how long the job may keep the slot.
    expect(next.out).toMatch(/slot 1: pid \d+ since .*, at most until \d\d:\d\d, in /);
    expect(next.out).toContain("next");
    const r = await idle;
    expect(r.code).toBe(143);
    expect(r.out).toContain("has used no CPU or I/O for 2 min: stopping it");
    expect(r.out).not.toContain("not reached");
    // exit status, stopped as idle, limit in minutes
    expect(metrics()[0]?.slice(6)).toEqual(["143", "1", "90"]);
    expect(metrics()[1]?.slice(6)).toEqual(["0", "0", "90"]);
  });

  // A job that waits for a download reads from a socket with hardly any CPU, one that
  // boots an emulator uses CPU. Neither starts new processes here.
  it.each([
    [
      "only reads and writes",
      "exec 3<>fifo; for i in {1..20}; do printf '%131072s' x >/dev/null; read -t 0.25 -u 3; done; exit 0",
    ],
    // (a fraction of a core: the limit is 1%, and a whole one slows down the other tests)
    [
      "only computes",
      "exec 3<>fifo; for i in {1..20}; do for j in {1..50000}; do :; done; read -t 0.25 -u 3; done; exit 0",
    ],
  ])("lets a job run that %s", async (_, job) => {
    const { dir, e, metrics } = setUp(mode);
    spawnSync("mkfifo", [join(dir, "fifo")]);
    const child = spawn(SCRIPT, ["--idle", "2", "--", "bash", "-c", job], {
      cwd: dir,
      env: env(e),
      stdio: "ignore",
    });
    expect(await exitOf(child)).toBe(0);
    expect(metrics().map((row) => row[7])).toEqual(["0"]);
  });

  it("stops a job at its hold limit, with SIGKILL if it ignores SIGTERM", async () => {
    const { e, metrics } = setUp(mode);
    const job = "trap '' TERM; while :; do sleep 0.1; done";
    const args = ["--idle", "0", "--max-hold", "2", "--", "bash", "-c", job];
    const r = await run(args, { ...e, OWM_HEAVY_GRACE: "1" });
    expect(r.code).toBe(137);
    expect(r.out).toContain("until");
    expect(r.out).toContain("held slot 1 for its limit of 2 min: stopping it");
    expect(r.out).toContain("still running 1s after SIGTERM: killed it");
    expect(metrics()[0]?.slice(6)).toEqual(["137", "2", "2"]);
    expect((await run(["--timeout", "0", "--", "true"], e)).code).toBe(0);
  });
});
