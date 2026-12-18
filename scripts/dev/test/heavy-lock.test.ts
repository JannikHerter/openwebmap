// scripts/dev/heavy-lock.sh: slots in a temporary OWM_HEAVY_DIR.
import { type ChildProcess, execFile, spawn, spawnSync } from "node:child_process";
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

function machine(mib: number) {
  const meminfo = join(dir, `meminfo-${mib}`);
  writeFileSync(meminfo, `MemTotal:    ${mib * 1024} kB\nSwapTotal:    8388604 kB\n`);
  return { OWM_HEAVY_SLOTS: "", OWM_HEAVY_MEMINFO: meminfo };
}

/** Runs the script; `onStderr` sees its messages as they come. */
function run(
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
async function waitUntil(done: () => boolean, what: string, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`${what} within ${ms} ms`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function waitForFile(path: string, ms = 10_000) {
  return waitUntil(() => existsSync(path), `${path} didn't appear`, ms);
}

function exitOf(child: ChildProcess) {
  return new Promise<number | null>((r) => {
    if (child.exitCode !== null || child.signalCode !== null) r(child.exitCode);
    else child.on("exit", (code) => r(code));
  });
}

/** Starts a job that holds a slot until `release()`; resolves once it holds it. */
async function holdSlot(extra: Record<string, string> = {}, profile = "batch") {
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
  it("queues a second batch on a 16 GiB machine, including one from a two-slot checkout", async () => {
    const small = machine(15629);
    const holder = await holdSlot(small);
    const marker = join(dir, "ran");
    const attempt = ["--timeout", "0", "--", "touch", marker];
    try {
      const second = await run(attempt, small);
      expect(second.code).toBe(75);
      expect(second.out).toContain("15629 MiB");
      expect((await run(["--slots", "2", ...attempt], small)).code).toBe(75);
      expect(existsSync(marker)).toBe(false);
    } finally {
      await holder.release();
    }
    const retry = await run(attempt, small);
    expect(retry.code).toBe(0);
    expect(retry.out).toContain("back in the queue");
    expect(existsSync(marker)).toBe(true);
  });

  it("shares only enforced budgets and records each outcome without command arguments", async () => {
    const small = machine(15629);
    const holder = await holdSlot(small, "web");
    const attempt = ["--timeout", "0", "--", "echo", "private-argument"];
    try {
      // The scope is optional on CI. Without it even a small job must take both locks.
      const group = readFileSync(`/proc/${holder.child.pid}/cgroup`, "utf8").trim().split("0::")[1];
      const memory = join("/sys/fs/cgroup", group ?? "", "memory.max");
      const cpu = join("/sys/fs/cgroup", group ?? "", "cpu.max");
      const capped =
        group?.endsWith(`/owm-heavy-${holder.child.pid}.scope`) &&
        existsSync(memory) &&
        Number(readFileSync(memory, "utf8")) === 4096 * 1024 ** 2 &&
        existsSync(cpu) &&
        !readFileSync(cpu, "utf8").startsWith("max");
      expect((await run(["--profile", "focused", ...attempt], small)).code).toBe(capped ? 0 : 75);
      expect((await run(["--profile", "android", ...attempt], small)).code).toBe(75);
      expect(
        (await run(["--profile", "web", ...attempt], { ...small, XDG_RUNTIME_DIR: dir })).code,
      ).toBe(75);
    } finally {
      await holder.release();
    }
    const metrics = readFileSync(join(dir, "heavy.tsv"), "utf8");
    expect(metrics).toContain("\tandroid\t");
    expect(metrics).toContain("\ttimeout\t0\t90\n");
    expect(metrics).not.toContain("private-argument");
    expect(metrics.trim().split("\n")).toHaveLength(4);
  });

  it("waits for an older job in slot 2 even when slot 1 is free", async () => {
    const small = machine(16384);
    const twoSlots = { ...small, OWM_HEAVY_SLOTS: "2" };
    const first = await holdSlot(twoSlots);
    const second = await holdSlot(twoSlots).finally(first.release);
    try {
      const result = await run(["--timeout", "0", "--", "true"], small);
      expect(result.code).toBe(75);
      expect(result.out).toContain("slot 2: pid");
    } finally {
      await second.release();
    }
  });

  it("keeps two slots on larger machines and respects explicit slot counts", async () => {
    const large = machine(32768);
    const holder = await holdSlot(large);
    const attempt = ["--timeout", "0", "--", "true"];
    try {
      expect((await run(attempt, large)).code).toBe(0);
      expect((await run(["--slots", "1", ...attempt], large)).code).toBe(75);
      expect((await run(["--slots", "2", ...attempt], machine(15629))).code).toBe(0);
    } finally {
      await holder.release();
    }
  });

  it("lets a capped focused run share a 16 GiB machine with one Android job", async () => {
    const small = machine(15629);
    // The side slot needs enforced limits (a systemd user scope), optional on CI.
    const memoryMax = "cat /sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)/memory.max";
    const limits = await run(["--profile", "focused", "--", "bash", "-c", memoryMax], small);
    // The output has the script's own messages too: the number is on a line of its own.
    const capped = limits.out.split("\n").includes(String(3072 * 1024 ** 2));
    const attempt = ["--timeout", "0", "--", "true"];
    const android = await holdSlot(small, "android");
    let side: Awaited<ReturnType<typeof holdSlot>> | undefined;
    try {
      expect((await run(["--profile", "web", ...attempt], small)).code).toBe(75);
      expect((await run(["--profile", "batch", ...attempt], small)).code).toBe(75);
      expect((await run(["--profile", "focused", ...attempt], small)).code).toBe(capped ? 0 : 75);
      if (capped) {
        side = await holdSlot(small, "focused");
        const full = await run(["--profile", "focused", ...attempt], small);
        expect(full.code).toBe(75);
        expect(full.out).toContain("slot side: pid");
      }
    } finally {
      await android.release();
    }
    if (!side) return;
    // The Android job has ended. The focused run in the side slot counts: one more job.
    const web = await holdSlot(small, "web");
    try {
      expect((await run(["--profile", "web", ...attempt], small)).code).toBe(75);
    } finally {
      await web.release();
      await side.release();
    }
  });

  it("refuses research jobs on machines with 16 GiB or less, even inside a job", async () => {
    const small = machine(15629);
    const marker = join(dir, "ran");
    const attempt = ["--profile", "research", "--", "touch", marker];
    const refused = await run(attempt, small);
    expect(refused.code).toBe(69);
    expect(refused.out).toContain("15629 MiB");
    expect(refused.out).toContain("remote-build.sh");
    expect((await run(["--", SCRIPT, ...attempt], small)).code).toBe(69);
    expect(existsSync(marker)).toBe(false);
    expect((await run(attempt, { ...small, OWM_HEAVY_RESEARCH: "1" })).code).toBe(0);
    rmSync(marker);
    expect((await run(attempt, machine(32768))).code).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it("runs one research job at a time and lets other jobs pass one that waits", async () => {
    const large = machine(32768);
    const first = await holdSlot(large, "research");
    const second = spawn(SCRIPT, ["--profile", "research", "--timeout", "20", "--", "true"], {
      env: env(large),
      stdio: "ignore",
    });
    const secondExit = exitOf(second);
    try {
      await waitUntil(() => tickets().length === 1, "the second research job didn't queue");
      expect((await run(["--timeout", "0", "--", "true"], large)).code).toBe(0);
    } finally {
      await first.release();
    }
    expect(await secondExit).toBe(0);
  });

  it("runs the command and passes on its exit status and output", async () => {
    const r = await run(["--", "bash", "-c", "echo hello; exit 3"]);
    expect(r.code).toBe(3);
    expect(r.out).toContain("hello");
  });

  it("knows the web tests behind own-network.sh (`test:e2e`)", async () => {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "playwright"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const ownNetwork = resolve(import.meta.dirname, "../own-network.sh");
    for (const workers of ["1", "3"]) {
      const extra = { PATH: `${bin}:${process.env.PATH}`, OWM_E2E_WORKERS: workers };
      // OWM_OWN_NETWORK=0: the command as it is, without a namespace
      const r = await run(["--", ownNetwork, "playwright", "test"], {
        ...extra,
        OWM_OWN_NETWORK: "0",
      });
      expect(r.code).toBe(0);
    }
    const rows = readFileSync(join(dir, "heavy.tsv"), "utf8").trim().split("\n");
    expect(rows.map((row) => row.split("\t")[1])).toEqual(["focused", "web"]);
  });

  it("gives up after --timeout when all slots are busy, naming the job that holds them", async () => {
    const holder = await holdSlot();
    try {
      const r = await run(["--slots", "1", "--timeout", "2", "--", "true"]);
      expect(r.code).toBe(75);
      expect(r.out).toContain("no free slot after 2s");
      expect(r.out).toMatch(
        /slot 1: pid \d+ since .*, at most until \d\d:\d\d, in .*: bash -c touch/,
      );
      expect(tickets()).toEqual([]);
    } finally {
      await holder.release();
    }
  });

  it("starts the next job as soon as a slot is free", async () => {
    const holder = await holdSlot({ OWM_HEAVY_SLOTS: "1" });
    let r: Awaited<ReturnType<typeof run>>;
    try {
      let out = "";
      const waiting = run(["--slots", "1", "--timeout", "20", "--", "echo", "second"], {}, (d) => {
        out += d;
      });
      await waitUntil(() => out.includes("waiting for one of"), "the job didn't wait", 20_000);
      // a second more: it says how long it waited (whole seconds)
      await new Promise((r) => setTimeout(r, 1000));
      await holder.release();
      r = await waiting;
    } finally {
      await holder.release();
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
          run(["--slots", "1", "--timeout", "20", "--", "bash", "-c", `echo ${name} >> ${order}`]),
        );
        // the next one comes once this one is in the queue
        await waitUntil(() => tickets().length > before, `${name} didn't queue`, 20_000);
      }
      await holder.release();
      for (const r of await Promise.all(waiting)) expect(r.code).toBe(0);
    } finally {
      await holder.release();
    }
    expect(readFileSync(order, "utf8").split("\n")).toEqual(["first", "second", "third", ""]);
    expect(tickets()).toEqual([]);
  });

  describe("a job started again from its checkout", () => {
    /** Two checkouts: plain folders outside git, each its own. */
    function checkouts() {
      const a = join(dir, "a");
      const b = join(dir, "b");
      mkdirSync(a);
      mkdirSync(b);
      return { a, b };
    }

    /** The names of the jobs that ran, in the order they ran. */
    function order() {
      const file = join(dir, "order");
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
    }

    /** A job in `cwd` that adds `name` to order(); `waiting()` resolves once it queues. */
    function start(name: string, cwd: string, timeout = "30", extra: Record<string, string> = {}) {
      const child = spawn(
        SCRIPT,
        ["--timeout", timeout, "--", "bash", "-c", `echo ${name} >> ../order`],
        { cwd, env: env({ OWM_HEAVY_SLOTS: "1", ...extra }), stdio: ["pipe", "ignore", "pipe"] },
      );
      let err = "";
      child.stderr?.on("data", (d) => (err += d));
      const exited = exitOf(child);
      return {
        child,
        err: () => err,
        exited,
        waiting: () =>
          waitUntil(() => err.includes("waiting for one of"), `${name} didn't queue`, 20_000),
      };
    }

    it("keeps its place after --timeout", async () => {
      const holder = await holdSlot({ OWM_HEAVY_SLOTS: "1" });
      const { a, b } = checkouts();
      try {
        const first = start("a1", a, "3");
        await first.waiting();
        const other = start("b", b);
        await other.waiting();
        expect(await first.exited).toBe(75);
        expect(first.err()).toContain("keeps this place in the queue");
        const again = start("a2", a);
        await again.waiting();
        expect(again.err()).toContain("back in the queue at the place taken at");
        await holder.release();
        expect(await again.exited).toBe(0);
        expect(await other.exited).toBe(0);
      } finally {
        await holder.release();
      }
      expect(order()).toEqual(["a2", "b"]);
      expect(readdirSync(join(dir, "kept"))).toEqual([]);
    });

    it.each([
      { slots: 1, paired: false },
      { slots: 2, paired: false },
      { slots: 2, paired: true },
    ])(
      "keeps its place after --timeout during another waiter’s poll ($slots slots, paired: $paired)",
      async ({ slots, paired }) => {
        const holder = await holdSlot({ OWM_HEAVY_SLOTS: "1" });
        const { a, b } = checkouts();
        // Stop each waiter at its first slot probe, leaving ticket locks alone.
        // With --timeout 0 each gets exactly one attempt, so we can give b the first try.
        const hook = join(dir, "pause.sh");
        writeFileSync(
          hook,
          `
            flock() {
              if [[ ! -e probing && $2 == "$OWM_HEAVY_DIR/slot-1.lock" ]]; then
                touch probing
                read -rt 20 || exit 1
              fi
              command flock "$@"
            }
          `,
        );
        try {
          expect(await start("a1", a, "0").exited).toBe(75);
          const pause = { BASH_ENV: hook, OWM_HEAVY_SLOTS: String(slots) };
          const other = start("b", b, "0", pause);
          await waitForFile(join(b, "probing"));
          const again = start("a2", a, "0", paired ? { ...pause, ...machine(15629) } : pause);
          await waitForFile(join(a, "probing"));
          expect(tickets().sort()[0]).toMatch(new RegExp(`-${again.child.pid}$`));
          await holder.release();
          other.child.stdin.end("\n");
          const result = await other.exited;
          again.child.stdin.end("\n");
          expect(await again.exited).toBe(0);
          // b can run only if it leaves enough free slots for a2.
          const spare = slots === 2 && !paired;
          expect(order()).toEqual(spare ? ["b", "a2"] : ["a2"]);
          expect(result).toBe(spare ? 0 : 75);
        } finally {
          await holder.release();
        }
      },
    );

    // a coding agent's harness may kill a background command outright at its time limit
    it("keeps its place after it was killed while waiting", async () => {
      const holder = await holdSlot({ OWM_HEAVY_SLOTS: "1" });
      const { a, b } = checkouts();
      try {
        const first = start("a1", a, "30", machine(15629));
        await first.waiting();
        const other = start("b", b);
        await other.waiting();
        expect(other.err()).toMatch(/\b1 jobs? ahead/);
        first.child.kill("SIGKILL");
        await first.exited;
        const again = start("a2", a);
        await again.waiting();
        await holder.release();
        expect(await again.exited).toBe(0);
        expect(await other.exited).toBe(0);
      } finally {
        await holder.release();
      }
      expect(order()).toEqual(["a2", "b"]);
      expect(tickets()).toEqual([]);
    });

    it("queues at the back once the kept place has expired, or from another checkout", async () => {
      const holder = await holdSlot({ OWM_HEAVY_SLOTS: "1" });
      const { a, b } = checkouts();
      try {
        const first = start("a1", a, "3");
        await first.waiting();
        const other = start("b", b);
        await other.waiting();
        expect(await first.exited).toBe(75);
        const c = join(dir, "c");
        mkdirSync(c);
        const elsewhere = start("c", c);
        await elsewhere.waiting();
        const again = start("a2", a, "30", { OWM_HEAVY_KEEP: "0" });
        await again.waiting();
        expect(again.err()).not.toContain("back in the queue");
        await holder.release();
        for (const job of [other, elsewhere, again]) expect(await job.exited).toBe(0);
      } finally {
        await holder.release();
      }
      expect(order()).toEqual(["b", "c", "a2"]);
    });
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

  it.each([0, 143])("doesn't disturb a daemon when the job calls exit %i", async (status) => {
    const daemonPid = join(dir, "daemon.pid");
    const small = machine(15629);
    // the job starts a long-lived background process (like a Gradle daemon) and ends
    const first = await run(
      ["--", "bash", "-c", `sleep 30 >/dev/null 2>&1 & echo $! > ${daemonPid}; exit ${status}`],
      small,
    );
    const daemon = Number(readFileSync(daemonPid, "utf8"));
    try {
      expect(first.code).toBe(status);
      const second = await run(["--timeout", "2", "--", "echo", "free"], small);
      expect(second.code).toBe(0);
      expect(second.out).toContain("free");
      expect(alive(daemon)).toBe(true);
    } finally {
      if (alive(daemon)) process.kill(daemon);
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
  const signals = [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const;
  it.each(signals)("passes %s on to everything the job started", (signal, status) =>
    checkForwarding(signal, status, false),
  );
  it.each(signals)("passes %s on even before saving the job pid", (signal, status) =>
    checkForwarding(signal, status, true),
  );

  function startupEnv(pause: boolean) {
    const wrapperEnv = env();
    if (pause) {
      // Let the job run while the wrapper is descheduled just after the fork. DEBUG runs
      // before the first command with $! set, even before the wrapper saves the job pid.
      wrapperEnv.BASH_ENV = join(dir, "pause.bash");
      writeFileSync(
        wrapperEnv.BASH_ENV,
        // Install on both invocations when heavy-lock re-execs in a systemd scope.
        `if [[ $0 != *heavy-lock.sh ]]; then unset BASH_ENV; return; fi
trap 'if [[ -n \${!:-} ]]; then trap - DEBUG; kill -STOP "$$"; fi' DEBUG\n`,
      );
    }
    return wrapperEnv;
  }

  function waitForStop(pid: number | undefined) {
    return waitUntil(
      () => readFileSync(`/proc/${pid}/status`, "utf8").includes("State:\tT"),
      `process ${pid} didn't stop`,
    );
  }

  async function checkForwarding(signal: NodeJS.Signals, status: number, pause: boolean) {
    const pidFile = join(dir, "grandchild.pid");
    const child = spawn(
      SCRIPT,
      ["--", "bash", "-c", `sh -c 'echo $$ > ${pidFile}; exec sleep 300'; echo not reached`],
      { env: startupEnv(pause), stdio: "ignore" },
    );
    const exited = exitOf(child);
    let grandchild = 0;
    try {
      await waitForFile(pidFile);
      while (!grandchild) grandchild = Number(readFileSync(pidFile, "utf8"));
      if (pause) await waitForStop(child.pid);
      child.kill(signal);
      if (pause) child.kill("SIGCONT");
      expect(await exited).toBe(status);
      await waitUntil(() => !alive(grandchild), "the job's child didn't stop");
    } finally {
      if (grandchild && alive(grandchild)) process.kill(grandchild, "SIGKILL");
      child.kill("SIGKILL");
    }
  }

  // the job itself ends at once; its child (a browser, a Gradle worker) takes a while: here
  // until the test releases it, so that a slow machine can't end it before the test looks
  it.each(["wrapper", "batch", "batch after SIGINT", "outer shell"] as const)(
    "keeps the slot through worker cleanup on SIGTERM to the %s",
    checkCleanup,
  );

  async function checkCleanup(target: "wrapper" | "batch" | "batch after SIGINT" | "outer shell") {
    const jobPid = join(dir, "job.pid");
    const ready = join(dir, "ready");
    const interrupted = join(dir, "interrupted");
    const stopping = join(dir, "stopping");
    const releaseFile = join(dir, "release");
    const marker = join(dir, "cleaned-up");
    // ready holds the pid of that child
    const cleanup = `trap 'touch ${interrupted}' INT
trap 'touch ${stopping}; until [ -e ${releaseFile} ]; do sleep 0.1; done; touch ${marker}; exit 0' TERM
echo \\$\\$ > ${ready}
while :; do sleep 0.1; done`;
    // The worker has its own log, so it can't keep tee (and the pipeline) alive by itself.
    const outer = target === "outer shell";
    const shellArgs =
      target === "batch"
        ? ["-o", "pipefail", "-c", '"$@" 2>&1 | tee -a "$OWM_HEAVY_DIR/log"', "bash", SCRIPT]
        : [];
    if (outer) {
      const command =
        '"$@" >"$OWM_HEAVY_DIR/log" 2>&1; rc=$?; tail "$OWM_HEAVY_DIR/log"; exit "$rc"';
      shellArgs.push("-c", command, "bash", SCRIPT);
    }
    const child = spawn(
      shellArgs.length ? "bash" : SCRIPT,
      [
        ...shellArgs,
        "--",
        "bash",
        "-c",
        `echo $$ > ${jobPid}; sh -c "${cleanup}" > ${dir}/worker.log 2>&1; echo not reached`,
      ],
      { env: env(machine(15629)), stdio: "ignore", detached: outer },
    );
    const exited = exitOf(child);
    let cleaner = 0;
    try {
      const pid = () => (existsSync(ready) ? Number(readFileSync(ready, "utf8")) : 0);
      await waitUntil(() => pid() > 0, "the job's child didn't start");
      cleaner = pid();
      const job = Number(readFileSync(jobPid, "utf8"));
      expect(job).toBeGreaterThan(1);
      if (target === "batch after SIGINT") {
        child.kill("SIGINT");
        await waitForFile(interrupted);
      }
      if (target === "wrapper" || outer) child.kill("SIGTERM");
      else process.kill(job, "SIGTERM");
      if (outer) {
        // The harness reaps the shell, then kills the rest of its group (the wrapper).
        // detached gives this shell its own group, separate from the test runner.
        await exited;
        expect(child.signalCode).toBe("SIGTERM");
        process.kill(-Number(child.pid), "SIGKILL");
      }
      // the job has ended, its child is still cleaning up
      await waitUntil(() => !alive(job), "the job didn't end");
      // Even a two-slot checkout must wait while the worker is cleaning up.
      const during = await run(["--slots", "2", "--timeout", "0", "--", "true"]);
      expect(during.code).toBe(75);
      await waitForFile(stopping);
      expect(child.exitCode).toBe(null);
      writeFileSync(releaseFile, "");
      if (outer) {
        const after = await run(["--timeout", "5", "--", "true"], machine(15629));
        expect(after.code).toBe(0);
      } else expect(await exited).toBe(143);
      expect(existsSync(marker)).toBe(true);
    } finally {
      child.kill("SIGKILL");
      // a failed test mustn't leave that child polling for a file that is gone (it may have
      // ended meanwhile: ESRCH)
      try {
        if (cleaner) process.kill(cleaner, "SIGKILL");
      } catch {}
    }
  }

  it.each([false, true])(
    "doesn't spin while the job is stopped (pause after fork: %s)",
    checkStopped,
  );

  async function checkStopped(pause: boolean) {
    const pidFile = join(dir, "job.pid");
    const child = spawn(
      SCRIPT,
      ["--", "bash", "-c", `echo $$ > ${pidFile}; kill -STOP $$; echo resumed`],
      { env: startupEnv(pause), stdio: "ignore" },
    );
    const exited = exitOf(child);
    let job = 0;
    try {
      await waitUntil(() => {
        job = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
        return job > 1;
      }, "the job didn't start");
      await waitForStop(job);
      if (pause) {
        // The job has stopped while the wrapper still has job control on.
        await waitForStop(child.pid);
        child.kill("SIGCONT");
      }
      await new Promise((r) => setTimeout(r, 1000));
      // utime + stime of the wrapper, in clock ticks (100 a second)
      const stat = readFileSync(`/proc/${child.pid}/stat`, "utf8").split(") ")[1]?.split(" ") ?? [];
      expect(Number(stat[11]) + Number(stat[12])).toBeLessThan(20);
      process.kill(job, "SIGCONT");
      expect(await exited).toBe(0);
    } finally {
      if (job > 1 && alive(job)) process.kill(job, "SIGKILL");
      child.kill("SIGKILL");
    }
  }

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

  describe("the watchdog", () => {
    /** The rows of heavy.tsv, split into columns. */
    function metrics() {
      return readFileSync(join(dir, "heavy.tsv"), "utf8")
        .trim()
        .split("\n")
        .map((row) => row.split("\t"));
    }

    // A minute of one second. Without a systemd scope it watches the job's process group.
    const modes = [
      ["its scope", {}],
      ["its process group", { XDG_RUNTIME_DIR: "" }],
    ] as const;
    function watchEnv(mode: Record<string, string>) {
      const e: Record<string, string> = { OWM_HEAVY_MINUTE: "1", OWM_HEAVY_SLOTS: "1" };
      for (const [k, v] of Object.entries(mode)) e[k] = v || dir;
      return e;
    }

    it.each(modes)(
      "frees the slot of a job that has gone idle, for the next one (%s)",
      async (_, mode) => {
        const e = watchEnv(mode);
        const info = join(dir, "slot-1.info");
        const idle = run(["--idle", "2", "--", "bash", "-c", "sleep 300; echo not reached"], e);
        await waitForFile(info);
        const next = await run(["--timeout", "20", "--", "echo", "next"], e);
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
      },
    );

    // A job that waits for a download reads from a socket with hardly any CPU, one that
    // boots an emulator uses CPU. Neither starts new processes here.
    it.each([
      [
        "only reads and writes",
        "exec 3<>fifo; for i in {1..20}; do printf '%131072s' x >/dev/null; read -t 0.25 -u 3; done; exit 0",
      ],
      ["only computes", "end=$((SECONDS + 5)); while ((SECONDS < end)); do :; done"],
    ])("lets a job run that %s", async (_, job) => {
      spawnSync("mkfifo", [join(dir, "fifo")]);
      for (const [, mode] of modes) {
        const r = await new Promise<number | null>((done) => {
          const child = spawn(SCRIPT, ["--idle", "2", "--", "bash", "-c", job], {
            cwd: dir,
            env: env(watchEnv(mode)),
            stdio: "ignore",
          });
          exitOf(child).then(done);
        });
        expect(r).toBe(0);
      }
      expect(metrics().map((row) => row[7])).toEqual(["0", "0"]);
    });

    it.each(modes)(
      "stops a job at its hold limit, with SIGKILL if it ignores SIGTERM (%s)",
      async (_, mode) => {
        const e = { ...watchEnv(mode), OWM_HEAVY_GRACE: "1" };
        const job = "trap '' TERM; while :; do sleep 0.1; done";
        const r = await run(["--idle", "0", "--max-hold", "2", "--", "bash", "-c", job], e);
        expect(r.code).toBe(137);
        expect(r.out).toContain("until");
        expect(r.out).toContain("held slot 1 for its limit of 2 min: stopping it");
        expect(r.out).toContain("still running 1s after SIGTERM: killed it");
        expect(metrics()[0]?.slice(6)).toEqual(["137", "2", "2"]);
        expect((await run(["--timeout", "0", "--", "true"], e)).code).toBe(0);
      },
    );
  });

  it("refuses wrong usage", async () => {
    expect((await run([])).code).toBe(64);
    expect((await run(["true"])).code).toBe(64);
    expect((await run(["--slots", "0", "--", "true"])).code).toBe(64);
    expect((await run(["--max-hold", "0", "--", "true"])).code).toBe(64);
    expect((await run(["--idle", "soon", "--", "true"])).code).toBe(64);
  });
});
