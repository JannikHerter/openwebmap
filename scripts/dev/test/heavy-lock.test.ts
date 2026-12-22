// scripts/dev/heavy-lock.sh: its slots and its queue. The job it runs is tested in
// heavy-lock-job.test.ts, the watchdog in heavy-lock-watchdog.test.ts.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  dir,
  env,
  exitOf,
  holdSlot,
  machine,
  run,
  SCRIPT,
  tickets,
  useDir,
  waitForFile,
  waitUntil,
} from "./heavy-lock-sandbox.ts";

useDir();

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
    const second = spawn(SCRIPT, ["--profile", "research", "--timeout", "3600", "--", "true"], {
      env: env(large),
      stdio: "ignore",
    });
    const secondExit = exitOf(second);
    try {
      await waitUntil(() => tickets().length === 1, "the second research job didn't queue");
      // It may have to look twice: a waiter's look at a free slot locks it for a moment. If it
      // couldn't pass, it would wait until run() gives up.
      expect((await run(["--timeout", "3600", "--", "true"], large)).code).toBe(0);
    } finally {
      await first.release();
    }
    expect(await secondExit).toBe(0);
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
      const waiting = run(
        ["--slots", "1", "--timeout", "3600", "--", "echo", "second"],
        {},
        (d) => {
          out += d;
        },
      );
      await waitUntil(() => out.includes("waiting for one of"), "the job didn't wait", 20_000);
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
          run([
            "--slots",
            "1",
            "--timeout",
            "3600",
            "--",
            "bash",
            "-c",
            `echo ${name} >> ${order}`,
          ]),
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
    function start(
      name: string,
      cwd: string,
      timeout = "3600",
      extra: Record<string, string> = {},
    ) {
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
        const first = start("a1", a, "3600", machine(15629));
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
        const again = start("a2", a, "3600", { OWM_HEAVY_KEEP: "0" });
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
    const r = await run(["--slots", "1", "--timeout", "3600", "--", "echo", "ran"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("ran");
    expect(tickets()).toEqual([]);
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

  it("refuses wrong usage", async () => {
    expect((await run([])).code).toBe(64);
    expect((await run(["true"])).code).toBe(64);
    expect((await run(["--slots", "0", "--", "true"])).code).toBe(64);
    expect((await run(["--max-hold", "0", "--", "true"])).code).toBe(64);
    expect((await run(["--idle", "soon", "--", "true"])).code).toBe(64);
  });
});
