// scripts/dev/heavy-lock.sh: the job it runs, its exit status, signals and cleanup.
// The queue is tested in heavy-lock.test.ts, the watchdog in heavy-lock-watchdog.test.ts.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  alive,
  dir,
  env,
  exitOf,
  machine,
  run,
  SCRIPT,
  useDir,
  waitForFile,
  waitUntil,
} from "./heavy-lock-sandbox.ts";

useDir();

describe("heavy-lock.sh, the job", () => {
  it("runs the command and passes on its exit status and output", async () => {
    const r = await run(["--", "bash", "-c", "echo hello; exit 3"]);
    expect(r.code).toBe(3);
    expect(r.out).toContain("hello");
  });

  it.each([0, 143])("doesn't disturb a daemon when the job calls exit %i", async (status) => {
    const daemonPid = join(dir, "daemon.pid");
    const small = machine(15629);
    // the job starts a long-lived background process (like a Gradle daemon) and ends
    const first = await run(
      ["--", "bash", "-c", `sleep 300 >/dev/null 2>&1 & echo $! > ${daemonPid}; exit ${status}`],
      small,
    );
    const daemon = Number(readFileSync(daemonPid, "utf8"));
    try {
      expect(first.code).toBe(status);
      const second = await run(["--timeout", "3600", "--", "echo", "free"], small);
      expect(second.code).toBe(0);
      expect(second.out).toContain("free");
      expect(alive(daemon)).toBe(true);
    } finally {
      if (alive(daemon)) process.kill(daemon);
    }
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

  function waitForState(pid: number | undefined, state: "T" | "Z") {
    return waitUntil(
      () => readFileSync(`/proc/${pid}/status`, "utf8").includes(`State:\t${state}`),
      `process ${pid} didn't get into state ${state}`,
    );
  }
  const waitForStop = (pid: number | undefined) => waitForState(pid, "T");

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
  const targets = [
    "wrapper",
    "batch",
    "batch after SIGINT",
    "batch while the wrapper handles SIGINT",
    "outer shell",
  ] as const;
  it.each(targets)("keeps the slot through worker cleanup on SIGTERM to the %s", checkCleanup);

  async function checkCleanup(target: (typeof targets)[number]) {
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
    const wrapperEnv = env(machine(15629));
    const handling = target === "batch while the wrapper handles SIGINT";
    if (handling) {
      // Stop the wrapper between its interrupted `wait` and its look whether the job still runs.
      wrapperEnv.BASH_ENV = join(dir, "pause.bash");
      writeFileSync(
        wrapperEnv.BASH_ENV,
        `if [[ $0 != *heavy-lock.sh ]]; then unset BASH_ENV; return; fi
set -T
trap 'if [[ $BASH_COMMAND == "kill -0 \\"\\$1\\""* && \${forwarded[INT]:-} ]]; then
  trap - DEBUG; kill -STOP "$$"; fi' DEBUG\n`,
      );
    }
    const child = spawn(
      shellArgs.length ? "bash" : SCRIPT,
      [
        ...shellArgs,
        "--",
        "bash",
        "-c",
        // Without a trap bash survives a SIGINT only once it waits for its child. One that
        // comes between fork and wait kills it, and then there is no batch left to SIGTERM.
        `trap : INT; echo $$ > ${jobPid}; sh -c "${cleanup}" > ${dir}/worker.log 2>&1; echo not reached`,
      ],
      { env: wrapperEnv, stdio: "ignore", detached: outer },
    );
    const exited = exitOf(child);
    let cleaner = 0;
    try {
      const pid = () => (existsSync(ready) ? Number(readFileSync(ready, "utf8")) : 0);
      await waitUntil(() => pid() > 0, "the job's child didn't start");
      cleaner = pid();
      const job = Number(readFileSync(jobPid, "utf8"));
      expect(job).toBeGreaterThan(1);
      if (target === "batch after SIGINT" || handling) {
        child.kill("SIGINT");
        await waitForFile(interrupted);
      }
      if (handling) {
        // One that comes before the wrapper waits doesn't interrupt a `wait`: send another.
        await waitUntil(() => {
          if (readFileSync(`/proc/${child.pid}/status`, "utf8").includes("State:\tT")) return true;
          child.kill("SIGINT");
          return false;
        }, "the wrapper didn't stop");
      }
      if (target === "wrapper" || outer) child.kill("SIGTERM");
      else process.kill(job, "SIGTERM");
      if (handling) {
        await waitForState(job, "Z");
        child.kill("SIGCONT");
      }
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
        const after = await run(["--timeout", "3600", "--", "true"], machine(15629));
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
});
