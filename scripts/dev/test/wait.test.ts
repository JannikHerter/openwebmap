// scripts/dev/wait-*.sh: run against a local HTTP server, a stub `adb` and a stub `docker`
// (first on PATH). Exit codes: 0 ready, 1 timed out, 2 failed, 64 usage.
// The machine may be busy (other worktrees' builds): a test waits for what it checks, not
// for a fixed time, and only a test of the deadline itself sets a short --timeout.
import { execFile } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const DIR = resolve(import.meta.dirname, "..");

let tmp = "";
let bin = "";
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "owm-wait-"));
  bin = join(tmp, "bin");
  mkdirSync(bin);
  return () => rmSync(tmp, { recursive: true, force: true });
});

/** Stops a script that hangs, before Vitest's limit (60 s) hides what it printed. */
const RUN_LIMIT_MS = 50_000;

/** Runs a script on a fast clock (fake-clock.sh); resolves with its exit code and output
 * (never rejects). */
function run(
  script: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(
      join(DIR, script),
      args,
      {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          BASH_ENV: join(import.meta.dirname, "fake-clock.sh"),
          ...env,
        },
        timeout: RUN_LIMIT_MS,
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
        done({ code, out: stdout + stderr });
      },
    );
  });
}

/** Runs a script that can't get ready, on the fast clock too, until its progress line, printed after every check here,
 * says `state`, then stops it. Resolves with that line; rejects if the script ends without one
 * (a "ready" or "failed" line can name the same state).
 * Not for a run that times out: its last check comes at the deadline and gives each command
 * only 1 s, which a stub can miss on a busy machine, whatever the --timeout. */
function runUntilWaiting(
  script: string,
  args: string[],
  state: string,
  env: Record<string, string> = {},
): Promise<string> {
  return new Promise((done, fail) => {
    let out = "";
    const child = execFile(
      join(DIR, script),
      [...args, "--timeout", "3600"],
      {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          BASH_ENV: join(import.meta.dirname, "fake-clock.sh"),
          OWM_WAIT_PROGRESS: "0",
          ...env,
        },
        timeout: RUN_LIMIT_MS,
      },
      () => {
        const line = progress();
        if (line) done(line);
        else fail(new Error(`no progress line says "${state}":\n${out}`));
      },
    );
    const progress = () =>
      out.split("\n").find((l) => l.startsWith("still waiting (") && l.includes(state));
    child.stdout?.on("data", (text) => {
      out += text;
      if (progress()) child.kill();
    });
  });
}

async function waitForFile(path: string, ms = 20_000) {
  const deadline = Date.now() + ms;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`${path} didn't appear within ${ms} ms`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function stub(name: string, body: string) {
  const path = join(bin, name);
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
}

let server: Server;
let base = "";
/** What the server answers, by path; `brokenOff`: the connection drops in the middle of the
 * body; `delayMs`: the answer comes that late. */
let answers: Record<
  string,
  { status: number; body: string; brokenOff?: boolean; delayMs?: number }
> = {};
beforeAll(async () => {
  server = createServer((req, res) => {
    const a = answers[req.url?.split("?")[0] ?? ""] ?? { status: 404, body: "not found" };
    if (a.brokenOff) {
      res.writeHead(a.status, { "content-length": String(a.body.length * 2) });
      res.write(a.body, () => res.socket?.destroy());
      return;
    }
    setTimeout(() => res.writeHead(a.status).end(a.body), a.delayMs ?? 0);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  answers = {};
});

describe("wait-http.sh", () => {
  it("is ready when the URL answers 2xx with a matching body", async () => {
    answers["/up"] = { status: 200, body: '{"ok":true}' };
    const r = await run("wait-http.sh", [`${base}/up`, "--match", '"ok":true']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^ready after \d+s: .*\/up \(HTTP 200\)/);
  });

  it("waits while the server answers an error, and says its status", async () => {
    answers["/down"] = { status: 503, body: "starting" };
    const state = "HTTP 503";
    expect(await runUntilWaiting("wait-http.sh", [`${base}/down`], state)).toContain(state);
  });

  it("waits for a matching body", async () => {
    answers["/up"] = { status: 200, body: "loading" };
    const state = "doesn't match /ready/";
    const args = [`${base}/up`, "--match", "ready"];
    expect(await runUntilWaiting("wait-http.sh", args, state)).toContain(state);
  });

  it("isn't ready when the answer breaks off", async () => {
    answers["/partial"] = { status: 200, body: '{"ok":tr', brokenOff: true };
    const state = "HTTP 200, but the answer broke off";
    expect(await runUntilWaiting("wait-http.sh", [`${base}/partial`], state)).toContain(state);
  });

  it("doesn't sleep past the timeout", async () => {
    answers["/down"] = { status: 503, body: "starting" };
    const sleeps = join(tmp, "sleeps");
    const r = await run("wait-http.sh", [`${base}/down`, "--timeout", "20", "--interval", "30"], {
      FAKE_SLEEPS: sleeps,
    });
    expect(r.code).toBe(1);
    // the interval, cut to what is left: 20 s, less if the first check took a second
    const slept = readFileSync(sleeps, "utf8").trim().split("\n").map(Number);
    expect(slept.reduce((a, b) => a + b)).toBeLessThanOrEqual(20);
  });

  it("cuts a slow request off at the deadline", async () => {
    answers["/slow"] = { status: 200, body: "ok", delayMs: 15_000 };
    // a stub curl around the real one that notes its arguments: the time limit is the 1 s
    // left, not the probe's usual 5 s (which the wall-clock bound, with room for a busy
    // machine, wouldn't tell apart)
    const calls = join(tmp, "curl-calls");
    stub("curl", `echo "$*" >> "${calls}"; PATH="\${PATH#*:}" exec curl "$@"`);
    const started = Date.now();
    const r = await run("wait-http.sh", [`${base}/slow`, "--timeout", "1"]);
    expect(r.code).toBe(1);
    expect(Date.now() - started).toBeLessThan(10_000);
    const limits = readFileSync(calls, "utf8").match(/--max-time \S+/g);
    expect(limits?.length).toBeGreaterThan(0);
    for (const limit of limits ?? []) expect(limit).toBe("--max-time 1");
  });

  it("refuses wrong usage", async () => {
    expect((await run("wait-http.sh", [])).code).toBe(64);
    expect((await run("wait-http.sh", [base, "--timeout", "soon"])).code).toBe(64);
  });
});

describe("wait-log.sh", () => {
  const log = () => join(tmp, "job.log");
  /** A stub `stat` around the real one: $TMP/stat-ran once the script has looked at the log
   * (with --new: where it starts). */
  const statRan = () => join(tmp, "stat-ran");
  beforeEach(() =>
    stub("stat", `PATH="\${PATH#*:}" stat "$@"; rc=$?; touch "${statRan()}"; exit $rc`),
  );

  it("is ready at the first matching line", async () => {
    writeFileSync(log(), "starting\n  VITE ready in 120 ms\n");
    const r = await run("wait-log.sh", [log(), "ready in"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("VITE ready in 120 ms");
  });

  it("fails at once on a --fail line, with the end of the log", async () => {
    writeFileSync(log(), "compiling\nBUILD FAILED in 3s\n");
    const r = await run("wait-log.sh", [log(), "BUILD SUCCESSFUL", "--fail", "BUILD FAILED"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("a line matches --fail /BUILD FAILED/: BUILD FAILED in 3s");
    expect(r.out).toContain("    compiling");
  });

  it("fails when the process ends without a match", async () => {
    writeFileSync(log(), "crashed\n");
    const r = await run("wait-log.sh", [log(), "ready", "--pid", "999999999"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("process 999999999 ended without a line matching /ready/");
  });

  it("fails when the process ends while the log can't be read", async () => {
    writeFileSync(log(), "ready\n", { mode: 0o000 });
    const r = await run("wait-log.sh", [log(), "ready", "--pid", "999999999", "--timeout", "5"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("process 999999999 ended, and");
  });

  it("waits for a file that doesn't exist yet, and times out with what it last saw", async () => {
    const r = await run("wait-log.sh", [log(), "ready", "--timeout", "2", "--interval", "1"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/timed out after 2s waiting for .* doesn't exist yet/);
  });

  it("with --new, reads a log replaced by a new file from its start", async () => {
    writeFileSync(log(), "old\n");
    const waiting = run("wait-log.sh", [
      log(),
      "ready",
      "--new",
      "--timeout",
      "3600",
      "--interval",
      "1",
    ]);
    await waitForFile(statRan());
    // a new, longer file renamed over the old one (as a job that writes its log atomically)
    writeFileSync(`${log()}.new`, "ready at once\nand more lines after it\n");
    renameSync(`${log()}.new`, log());
    const r = await waiting;
    expect(r.code).toBe(0);
    expect(r.out).toContain("(ready at once)");
  });

  it("with --new, follows a symlinked log to its file", async () => {
    const target = join(tmp, "run-1.log");
    writeFileSync(target, "x".repeat(200) + "\n");
    symlinkSync(target, log());
    const waiting = run("wait-log.sh", [
      log(),
      "ready",
      "--new",
      "--timeout",
      "3600",
      "--interval",
      "1",
    ]);
    await waitForFile(statRan());
    // a new, longer target behind the same link
    writeFileSync(`${target}.new`, `ready from the new run\n${"y".repeat(300)}\n`);
    renameSync(`${target}.new`, target);
    const r = await waiting;
    expect(r.code).toBe(0);
    expect(r.out).toContain("(ready from the new run)");
  });

  it("with --new, only counts lines written after the start", async () => {
    writeFileSync(log(), "ready (an earlier run)\n");
    const waiting = run("wait-log.sh", [
      log(),
      "ready",
      "--new",
      "--timeout",
      "3600",
      "--interval",
      "1",
    ]);
    await waitForFile(statRan());
    appendFileSync(log(), "ready now\n");
    const r = await waiting;
    expect(r.code).toBe(0);
    expect(r.out).toContain("(ready now)");
  });
});

describe("wait-device.sh", () => {
  /** A stub adb: `adb devices` prints $ADB_DEVICES, getprop prints $ADB_BOOT. */
  beforeEach(() =>
    stub(
      "adb",
      `case "$*" in
  devices) [[ -n $ADB_FAIL ]] && { echo "error: protocol fault" >&2; exit 1; }
    printf 'List of devices attached\\n%b' "$ADB_DEVICES" ;;
  "devices -l") printf 'List of devices attached\\n%b' "$ADB_DEVICES" ;;
  *getprop\\ sys.boot_completed) printf '%s\\r\\n' "$ADB_BOOT" ;;
  *pm\\ path\\ android) echo "package:/system/framework/framework-res.apk" ;;
esac`,
    ),
  );

  it("is ready when the device has booted", async () => {
    const r = await run("wait-device.sh", ["emulator-5554"], {
      ADB_DEVICES: "emulator-5554\\tdevice\\n",
      ADB_BOOT: "1",
    });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/ready after \d+s: emulator-5554 \(booted\)/);
  });

  it("waits while it boots", async () => {
    const state = "booting (sys.boot_completed: not set)";
    const env = { ADB_DEVICES: "emulator-5554\\tdevice\\n", ADB_BOOT: "" };
    expect(await runUntilWaiting("wait-device.sh", ["emulator-5554"], state, env)).toContain(state);
  });

  it("waits for an emulator that adb doesn't list yet", async () => {
    const state = "not in adb devices yet";
    const env = { ADB_DEVICES: "" };
    expect(await runUntilWaiting("wait-device.sh", ["emulator-5556"], state, env)).toContain(state);
  });

  it("fails at once for a phone that isn't connected, or unauthorized", async () => {
    const missing = await run("wait-device.sh", ["R5PHONE0001"], {
      ADB_DEVICES: "emulator-5554\\tdevice\\n",
    });
    expect(missing.code).toBe(2);
    expect(missing.out).toContain("failed: R5PHONE0001: not connected");
    expect(missing.out).toContain("    emulator-5554");
    const locked = await run("wait-device.sh", ["R5PHONE0001"], {
      ADB_DEVICES: "R5PHONE0001\\tunauthorized\\n",
    });
    expect(locked.code).toBe(2);
    expect(locked.out).toContain("accept the USB debugging prompt");
  });

  it("keeps waiting while adb itself fails, instead of calling the phone missing", async () => {
    const state = "adb devices failed (error: protocol fault)";
    const env = { ADB_FAIL: "1" };
    expect(await runUntilWaiting("wait-device.sh", ["R5PHONE0001"], state, env)).toContain(state);
  });
});

describe("wait-stack.sh", () => {
  /** A stub docker: `docker ps` prints $TMP/ps (tab-separated), then adds a line to
   * $TMP/ps-calls; `docker logs` prints a fixed line. */
  beforeEach(() =>
    stub(
      "docker",
      `case "$1" in
  ps) sleep "\${DOCKER_DELAY:-0}"; cat "${tmp}/ps"; echo >> "${tmp}/ps-calls" ;;
  logs) echo "fatal: tiles missing" ;;
esac`,
    ),
  );
  const ps = (...rows: string[]) => writeFileSync(join(tmp, "ps"), `${rows.join("\n")}\n`);
  const row = (svc: string, state: string, status: string) =>
    `${svc}\topenwebmap-${svc}-1\t${state}\t${status}`;
  const env = () => ({ OWM_GATEWAY_URL: base });

  it("is ready when the containers run and answer through the gateway", async () => {
    ps(row("places", "running", "Up 3 minutes"), row("gateway", "running", "Up 3 minutes"));
    answers["/api/places/health"] = { status: 200, body: '{"ok":true}' };
    answers["/"] = { status: 200, body: "<title>OpenWebMap</title>" };
    const r = await run("wait-stack.sh", [], env());
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/ready after \d+s: the stack \(gateway places\)/);
  });

  it("waits for a health check that is starting and a service that doesn't answer", async () => {
    ps(
      row("valhalla", "running", "Up 1 minute (health: starting)"),
      row("places", "running", "Up"),
    );
    answers["/api/places/health"] = { status: 502, body: "bad gateway" };
    const state = "valhalla: health check starting; places: ";
    const args = ["valhalla", "places"];
    expect(await runUntilWaiting("wait-stack.sh", args, state, env())).toContain(state);
  });

  it("fails when a named container stays exited or is unhealthy, with its logs", async () => {
    ps(row("valhalla", "exited", "Exited (1) 5 seconds ago"));
    const exited = await run("wait-stack.sh", ["valhalla", "--interval", "1"], {
      ...env(),
      OWM_WAIT_EXITED_GRACE: "1",
    });
    expect(exited.code).toBe(2);
    expect(exited.out).toContain("valhalla has stopped (Exited (1) 5 seconds ago)");
    expect(exited.out).toContain("    fatal: tiles missing");
    ps(row("geocoder", "running", "Up 2 hours (unhealthy)"));
    const unhealthy = await run("wait-stack.sh", ["geocoder"], env());
    expect(unhealthy.code).toBe(2);
    expect(unhealthy.out).toContain("geocoder is unhealthy");
    // a full archive is for the monitoring, not a reason to roll the stack back
    ps(row("archive", "running", "Up 2 hours (unhealthy)"));
    expect((await run("wait-stack.sh", ["archive"], env())).code).toBe(0);
  });

  it("keeps waiting through a restart, when the container is exited for a moment", async () => {
    ps(row("places", "exited", "Exited (0) 1 second ago"));
    answers["/api/places/health"] = { status: 200, body: '{"ok":true}' };
    // on the real clock: the 15 s it lets a container be exited have to outlast this test
    const waiting = run("wait-stack.sh", ["places", "--interval", "1"], {
      ...env(),
      BASH_ENV: "",
    });
    // the first docker ps finds the containers, the second is the first check: it saw "exited"
    const calls = join(tmp, "ps-calls");
    await waitForFile(calls);
    const deadline = Date.now() + 20_000;
    while (readFileSync(calls, "utf8").length < 2 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 50));
    ps(row("places", "running", "Up 1 second"));
    const r = await waiting;
    expect(r.code).toBe(0);
  });

  it("fails for a service without a container, except traffic/places (a dev process)", async () => {
    ps(row("gateway", "running", "Up"));
    const motis = await run("wait-stack.sh", ["motis"], env());
    expect(motis.code).toBe(2);
    expect(motis.out).toContain("motis: no container in the compose project 'openwebmap'");
    answers["/api/traffic/v1/sources"] = { status: 200, body: '{"sources":[]}' };
    const traffic = await run("wait-stack.sh", ["traffic"], env());
    expect(traffic.code).toBe(0);
  });

  it("by default waits for restarting containers too, but not for long-stopped ones", async () => {
    ps(
      row("valhalla", "restarting", "Restarting (1) 2 seconds ago"),
      row("photon", "exited", "Exited (143) 10 days ago"),
      row("gateway", "running", "Up"),
    );
    answers["/"] = { status: 200, body: "" };
    const state = "valhalla: restarting; ready: gateway";
    const line = await runUntilWaiting("wait-stack.sh", [], state, env());
    expect(line).toContain(state);
    expect(line).not.toContain("photon");
  });

  it("checks MOTIS by its health, the transit service by a plan", async () => {
    ps(row("motis", "running", "Up"), row("transit", "running", "Up (healthy)"));
    answers["/api/transit/v1/health"] = { status: 200, body: '{"rt":true}' };
    answers["/api/transit/v6/plan"] = { status: 503, body: "no plan" };
    const state = "transit: no transit plan through the gateway yet; ready: motis";
    const args = ["motis", "transit"];
    expect(await runUntilWaiting("wait-stack.sh", args, state, env())).toContain(state);
  });

  it("keeps its deadline with a slow docker and slow services", async () => {
    const docker = await run("wait-stack.sh", ["--timeout", "1"], { ...env(), DOCKER_DELAY: "15" });
    expect(docker.code).toBe(1);
    expect(docker.out).toContain("docker ps doesn't answer");
    // cut off before it was done
    expect(existsSync(join(tmp, "ps-calls"))).toBe(false);
    ps(...["valhalla", "geocoder", "places", "traffic"].map((s) => row(s, "running", "Up")));
    for (const path of ["/api/route/route", "/api/search/api", "/api/places/health"])
      answers[path] = { status: 200, body: "{}", delayMs: 15_000 };
    answers["/api/traffic/v1/sources"] = { status: 200, body: "{}", delayMs: 15_000 };
    const calls = join(tmp, "curl-calls");
    stub("curl", `echo "$*" >> "${calls}"; PATH="\${PATH#*:}" exec curl "$@"`);
    // 10 s: docker ps has to answer twice within it
    const slow = await run(
      "wait-stack.sh",
      ["valhalla", "geocoder", "places", "traffic", "--timeout", "10"],
      env(),
    );
    expect(slow.code).toBe(1);
    expect(slow.out).toContain("not checked, out of time");
    // each request's limit is the time left, not its usual 20 s
    const limits = [...readFileSync(calls, "utf8").matchAll(/--max-time (\d+)/g)];
    expect(limits.length).toBeGreaterThan(0);
    for (const [, limit] of limits) expect(Number(limit)).toBeLessThanOrEqual(10);
  });

  it("fails when the project has no container at all", async () => {
    writeFileSync(join(tmp, "ps"), "");
    const r = await run("wait-stack.sh", [], env());
    expect(r.code).toBe(2);
    expect(r.out).toContain("failed: no container of the compose project 'openwebmap' runs");
  });

  it("fails when no container of the project runs", async () => {
    ps(row("photon", "exited", "Exited (143) 10 days ago"));
    const r = await run("wait-stack.sh", [], env());
    expect(r.code).toBe(2);
    expect(r.out).toContain("no container of the compose project 'openwebmap' runs");
  });
});
