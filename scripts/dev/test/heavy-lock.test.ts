// scripts/dev/heavy-lock.sh: slots in a temporary OWM_HEAVY_DIR.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

// Deadlines for what should happen at once: generous, as the machine may be busy (it only
// costs time when a test fails)
/** Waits until `done()` is true; throws after `ms`. */
async function waitFor(what: string, done: () => boolean, ms = 20_000) {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`${what} didn't happen within ${ms} ms`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const waitForFile = (path: string) => waitFor(`${path} to appear`, () => existsSync(path));

function exitOf(child: ChildProcess) {
  return new Promise<number | null>((r) => {
    if (child.exitCode !== null || child.signalCode !== null) r(child.exitCode);
    else child.on("exit", (code) => r(code));
  });
}

/** Starts a job that holds a slot until `release()`; resolves once it holds it. */
async function holdSlot(extra: Record<string, string> = {}) {
  const started = join(dir, `started-${Math.random()}`);
  const releaseFile = join(dir, `release-${Math.random()}`);
  const child = spawn(
    SCRIPT,
    ["--", "bash", "-c", `touch ${started}; until [ -e ${releaseFile} ]; do sleep 0.1; done`],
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
function tickets() {
  const queue = join(dir, "queue");
  return existsSync(queue) ? readdirSync(queue).filter((name) => !name.startsWith(".")) : [];
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("heavy-lock.sh", () => {
  it("runs the command and passes on its exit status and output", async () => {
    const r = await run(["--", "bash", "-c", "echo hello; exit 3"]);
    expect(r.code).toBe(3);
    expect(r.out).toContain("hello");
  });

  it("gives up after --timeout when all slots are busy, naming the job that holds them", async () => {
    const holder = await holdSlot();
    try {
      const r = await run(["--slots", "1", "--timeout", "2", "--", "true"]);
      expect(r.code).toBe(75);
      expect(r.out).toContain("no free slot after 2s");
      expect(r.out).toMatch(/slot 1: pid \d+ since .*: bash -c touch/);
      expect(tickets()).toEqual([]);
    } finally {
      await holder.release();
    }
  });

  it("starts the next job as soon as a slot is free", async () => {
    const holder = await holdSlot({ OWM_HEAVY_SLOTS: "1" });
    let r: { code: number | null; out: string };
    let child: ChildProcess | undefined;
    try {
      child = spawn(SCRIPT, ["--slots", "1", "--timeout", "30", "--", "echo", "second"], {
        env: env(),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const closed = new Promise<number | null>((r) => child.on("close", r));
      // released once it waits (a fixed time could pass before a slow start even looks)
      await waitFor("the waiting line", () => out.includes("heavy-lock: waiting"));
      await holder.release();
      r = { code: await closed, out };
    } finally {
      await holder.release();
      child?.kill();
    }
    expect(r.code).toBe(0);
    expect(r.out).toContain("waiting for one of 1 slots, 0 jobs ahead in the queue");
    expect(r.out).toMatch(/got slot 1 after \d+s/);
    expect(r.out).toContain("second");
  });

  it("starts waiting jobs in the order they came", async () => {
    const holder = await holdSlot({ OWM_HEAVY_SLOTS: "1" });
    const order = join(dir, "order");
    const waiting: Promise<{ code: number; out: string }>[] = [];
    try {
      for (const name of ["first", "second", "third"]) {
        const before = tickets().length;
        waiting.push(
          run(["--slots", "1", "--timeout", "30", "--", "bash", "-c", `echo ${name} >> ${order}`]),
        );
        // the next one comes once this one is in the queue
        await waitFor(`${name}'s ticket`, () => tickets().length > before);
      }
      await holder.release();
      for (const r of await Promise.all(waiting)) expect(r.code).toBe(0);
    } finally {
      await holder.release();
    }
    expect(readFileSync(order, "utf8").split("\n")).toEqual(["first", "second", "third", ""]);
    expect(tickets()).toEqual([]);
  });

  it("isn't held up by the ticket of a waiter that is gone", async () => {
    mkdirSync(join(dir, "queue"));
    // a pid that has ended, and a live one whose process holds no lock on the ticket (reused)
    const ended = spawn("true");
    await exitOf(ended);
    writeFileSync(join(dir, "queue", `1000000000000000000-${ended.pid}`), "");
    writeFileSync(join(dir, "queue", `1000000000000000001-${process.pid}`), "");
    const r = await run(["--slots", "1", "--timeout", "3", "--", "echo", "ran"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("ran");
    expect(tickets()).toEqual([]);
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

  // `flock ~/.cache/openwebmap/heavy.lock …` from an old brief: that file is a link to slot 1
  /** A plain `flock` of slot 1, through a link to it like that one, that runs `command`. */
  async function plainFlock(command: string) {
    const started = join(dir, `started-${Math.random()}`);
    const link = join(dir, "heavy.lock");
    if (!existsSync(link)) symlinkSync(join(dir, "slot-1.lock"), link);
    const child = spawn("flock", [link, "bash", "-c", `touch ${started}; ${command}`], {
      env: env(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout?.on("data", (d) => (out += d));
    child.stderr?.on("data", (d) => (out += d));
    const exited = exitOf(child);
    await waitForFile(started);
    return { child, done: async () => ({ code: await exited, out }) };
  }

  it("names a plain flock that holds a slot, not the slot's last heavy-lock job", async () => {
    // the .info of a job that has ended long ago
    writeFileSync(join(dir, "slot-1.info"), "pid 999999 since 09:51:21 in ~/x: old job\n");
    const releaseFile = join(dir, "release");
    const holder = await plainFlock(`until [ -e ${releaseFile} ]; do sleep 0.1; done`);
    try {
      const r = await run(["--slots", "1", "--timeout", "1", "--", "true"]);
      expect(r.code).toBe(75);
      expect(r.out).not.toContain("old job");
      expect(r.out).toMatch(
        new RegExp(`slot 1: pid ${holder.child.pid} since .*: flock .*heavy\\.lock bash -c`),
      );
    } finally {
      writeFileSync(releaseFile, "");
      await holder.done();
    }
  });

  it("runs a job inside a plain flock of a slot at once, without taking another slot", async () => {
    const holder = await plainFlock(
      `${SCRIPT} --slots 2 --timeout 2 -- bash -c 'echo nested; [ ! -e ${join(dir, "slot-2.info")} ]'`,
    );
    const r = await holder.done();
    expect(r.out).toContain("nested");
    expect(r.code).toBe(0);
  });

  // the job's own child (Gradle's workers, Playwright's browsers) must stop too
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("passes %s on to everything the job started", async (signal, status) => {
    const pidFile = join(dir, "grandchild.pid");
    const child = spawn(
      SCRIPT,
      ["--", "bash", "-c", `sh -c 'echo $$ > ${pidFile}; exec sleep 300'; echo not reached`],
      { env: env(), stdio: "ignore" },
    );
    const exited = exitOf(child);
    let grandchild = 0;
    try {
      await waitForFile(pidFile);
      while (!grandchild) grandchild = Number(readFileSync(pidFile, "utf8"));
      child.kill(signal);
      expect(await exited).toBe(status);
      await waitFor("the grandchild's end", () => !alive(grandchild));
    } finally {
      if (grandchild && alive(grandchild)) process.kill(grandchild, "SIGKILL");
      child.kill("SIGKILL");
    }
  });

  // the job itself ends at once; its child (a browser, a Gradle worker) takes a while: here
  // until the test lets it end
  it("keeps the slot after a signal until everything the job started has ended", async () => {
    const marker = join(dir, "cleaned-up");
    const ready = join(dir, "ready");
    const stopping = join(dir, "stopping");
    const releaseFile = join(dir, "release");
    const cleanup = `trap 'touch ${stopping}; until [ -e ${releaseFile} ]; do sleep 0.1; done; touch ${marker}; exit 0' TERM; touch ${ready}; while :; do sleep 0.1; done`;
    const child = spawn(
      SCRIPT,
      ["--slots", "1", "--", "bash", "-c", `sh -c "${cleanup}"; echo not reached`],
      { env: env(), stdio: "ignore" },
    );
    const exited = exitOf(child);
    try {
      await waitForFile(ready);
      child.kill("SIGTERM");
      await waitForFile(stopping);
      const during = await run(["--slots", "1", "--timeout", "0", "--", "true"]);
      expect(during.code).toBe(75);
      writeFileSync(releaseFile, "");
      expect(await exited).toBe(143);
      expect(existsSync(marker)).toBe(true);
    } finally {
      writeFileSync(releaseFile, "");
      child.kill("SIGKILL");
    }
  });

  it("doesn't spin while the job is stopped", async () => {
    const pidFile = join(dir, "job.pid");
    const child = spawn(
      SCRIPT,
      ["--", "bash", "-c", `echo $$ > ${pidFile}; kill -STOP $$; echo resumed`],
      { env: env(), stdio: "ignore" },
    );
    const exited = exitOf(child);
    try {
      await waitForFile(pidFile);
      await new Promise((r) => setTimeout(r, 1000));
      // utime + stime of the wrapper, in clock ticks (100 a second)
      const stat = readFileSync(`/proc/${child.pid}/stat`, "utf8").split(") ")[1]?.split(" ") ?? [];
      expect(Number(stat[11]) + Number(stat[12])).toBeLessThan(20);
      process.kill(Number(readFileSync(pidFile, "utf8")), "SIGCONT");
      expect(await exited).toBe(0);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("stops the job when the wrapper itself is killed", async () => {
    const marker = join(dir, "terminated");
    const ready = join(dir, "ready");
    const child = spawn(
      SCRIPT,
      [
        "--",
        "bash",
        "-c",
        `trap 'touch ${marker}; exit' TERM; touch ${ready}; while :; do sleep 0.1; done`,
      ],
      { env: env(), stdio: "ignore" },
    );
    await waitForFile(ready);
    child.kill("SIGKILL");
    await waitForFile(marker);
  });

  it("refuses wrong usage", async () => {
    expect((await run([])).code).toBe(64);
    expect((await run(["true"])).code).toBe(64);
    expect((await run(["--slots", "0", "--", "true"])).code).toBe(64);
  });
});
