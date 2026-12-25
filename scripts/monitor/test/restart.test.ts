// What check.sh restarts, when, and what it tells the ping service (scripts/monitor/restart.py), and
// what it does with a slow answer. `docker` is a stub that keeps its containers in a file, `curl`
// one that answers for the site and notes the pings.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const MONITOR = resolve(import.meta.dirname, "..");
const MIN = 60;

const DOCKER = `#!/usr/bin/env python3
import json, os, sys
file = os.environ["STUB"] + "/containers.json"
all = json.load(open(file))
cmd, args = sys.argv[1], sys.argv[2:]
if cmd == "ps" and "--format" in args:
    for c in all.values():
        h = c["State"].get("Health", {}).get("Status")
        print(c["service"], c["State"]["Status"], f"Up ({h})" if h else "Exited")
elif cmd == "ps":
    print("\\n".join(all))
elif cmd == "inspect":
    for i in args:
        if i in all:
            print(i, all[i]["service"], json.dumps(all[i]["State"]), sep="\\t")
elif cmd == "stats":
    print("0.10% CPU, 1.4GiB / 1.5GiB")
elif cmd == "restart":
    open(os.environ["STUB"] + "/restarted", "a").write(all[args[0]]["service"] + "\\n")
    s = all[args[0]]["State"]
    s["StartedAt"] += "+"
    s["Health"] = {"Status": "healthy", "FailingStreak": 0}
    json.dump(all, open(file, "w"))
`;
const CURL = `#!/usr/bin/env bash
url=""
for a; do [[ $a == https://* ]] && url=$a; done
case $url in
  https://ping.example/*) echo "\${url#https://ping.example/}" >>"$STUB/pings"; [[ ! -f $STUB/ping-down ]] ;;
  */api/search/*) [[ ! -f $STUB/slow ]] || sleep 1.1; echo '"features":[{' ;;
  */route/route) echo '"trip"' ;;
  */v6/plan*) echo '"itineraries":[{' ;;
  */places/health) echo '"ok":true' ;;
  *.pmtiles) printf PMTiles ;;
  */v1/sources) echo "{\\"sources\\":[{\\"id\\":\\"a\\",\\"lastSuccessAt\\":\\"$(date -u +%FT%TZ)\\"}]}" ;;
  *) echo '<title>' ;;
esac
`;
const OPENSSL = `#!/usr/bin/env bash
[[ $1 != x509 ]] || echo "notAfter=$(LC_ALL=C date -d '+60 days')"
`;

let tmp = "";
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "owm-restart-"));
  // a checkout of its own: the locks of a data swap are in its data/
  for (const dir of ["bin", "state", "scripts", "data/transit"])
    mkdirSync(join(tmp, dir), { recursive: true });
  cpSync(MONITOR, join(tmp, "scripts/monitor"), { recursive: true });
  for (const [name, body] of Object.entries({ docker: DOCKER, curl: CURL, openssl: OPENSSL })) {
    writeFileSync(join(tmp, "bin", name), body);
    chmodSync(join(tmp, "bin", name), 0o755);
  }
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const lines = (file: string) =>
  existsSync(join(tmp, file)) ? readFileSync(join(tmp, file), "utf8").trim().split("\n") : [];

/** One run of the timer: what it reported and pinged. */
function run(env: Record<string, string> = {}, ...args: string[]) {
  rmSync(join(tmp, "pings"), { force: true });
  const { stdout, stderr, status } = spawnSync(join(tmp, "scripts/monitor/check.sh"), args, {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(tmp, "bin")}:${process.env.PATH}`,
      STUB: tmp,
      HOME: tmp,
      OWM_SITE: "site.invalid",
      MONITOR_CONF: join(tmp, "none"),
      MONITOR_STATE_DIR: join(tmp, "state"),
      MONITOR_RETRY_S: "0",
      MONITOR_DISK_MAX: "101",
      MONITOR_SLOW_S: "60",
      MONITOR_PING_URL: "https://ping.example/site",
      MONITOR_RESTARTS: "3",
      ...env,
    },
  });
  if (stderr) throw new Error(stderr);
  const line = (check: string) =>
    stdout.split("\n").find((l) => l.slice(5).startsWith(check)) ?? "";
  return { status, stdout, line, restart: line("restart"), pings: lines("pings") };
}

type Health = "healthy" | "unhealthy";
/** What docker says of the services from now on; the streak: health checks failed in a row. */
function containers(services: Record<string, Health | "exited">, streak = 3) {
  const state = (h: Health | "exited") =>
    h === "exited"
      ? { Status: h, StartedAt: "1" }
      : {
          Status: "running",
          StartedAt: "1",
          Health: { Status: h, FailingStreak: h === "healthy" ? 0 : streak },
        };
  const all = Object.entries(services).map(([s, h]) => [
    `id-${s}`,
    { service: s, State: state(h) },
  ]);
  writeFileSync(join(tmp, "containers.json"), JSON.stringify(Object.fromEntries(all)));
}

/** Time goes by: what the state remembers is that much longer ago. */
function wait(s: number) {
  const file = join(tmp, "state/restarts.json");
  const state = JSON.parse(readFileSync(file, "utf8")) as {
    containers: Record<string, { since?: number; at?: number }>;
    restarts: Array<{ at: number }>;
  };
  for (const c of Object.values(state.containers)) {
    if (c.since) c.since -= s;
    if (c.at) c.at -= s;
  }
  for (const r of state.restarts) r.at -= s;
  writeFileSync(file, JSON.stringify(state));
}

/** The services were well, then hang, and an earlier run has seen it. */
function hang(...names: string[]) {
  const all = (h: Health) => Object.fromEntries(names.map((n) => [n, h]));
  containers(all("healthy"));
  run();
  containers(all("unhealthy"));
  const first = run();
  wait(5 * MIN);
  containers(all("unhealthy"), 11);
  return first;
}

it("restarts a service that still hangs in the next run, and reports it as a mail of its own", () => {
  const first = hang("geocoder");
  expect(first.pings).toEqual(["site/fail"]);
  expect(first.restart).toContain("geocoder: looked at again in the next run");
  expect(lines("restarted")).toEqual([]);

  const second = run();
  expect(lines("restarted")).toEqual(["geocoder"]);
  expect(second.status).toBe(1);
  expect(second.pings).toEqual(["site", "site/fail"]);
  expect(second.stdout).toMatch(/^FAILED site.invalid: restart\n/);
  expect(second.restart).toMatch(
    /^FAIL restart +geocoder restarted after 5 min \(0.10% CPU, 1.4GiB \/ 1.5GiB\), \d\d:\d\d UTC$/,
  );
  // the checks come after it: they say whether it helped
  expect(second.line("containers")).toMatch(/^ok .*all running/);

  const third = run();
  expect([third.status, third.pings]).toEqual([0, ["site"]]);
  expect(third.restart).toMatch(/^ok +restart +last 24 h: geocoder \d\d:\d\d UTC$/);
});

it("reports a restart again until the report has arrived", () => {
  hang("geocoder");
  writeFileSync(join(tmp, "ping-down"), "");
  expect(() => run()).toThrow("could not report the restart");
  rmSync(join(tmp, "ping-down"));
  expect(run().pings).toEqual(["site", "site/fail"]);
  expect(run().pings).toEqual(["site"]);
  expect(lines("restarted")).toEqual(["geocoder"]);
});

it("leaves alone what a restart wouldn't help", () => {
  // slow, not hung: a health check has passed since the last run
  hang("geocoder");
  containers({ geocoder: "unhealthy" }, 8);
  expect(run().restart).toContain("geocoder: looked at again");
  // never healthy since its start: the data or the version is broken
  containers({ motis: "unhealthy" });
  run();
  wait(5 * MIN);
  containers({ motis: "unhealthy" }, 11);
  expect(run().restart).toContain("motis: unhealthy for 5 min, not healthy since its start");
  // stopped by somebody
  containers({ motis: "exited" });
  expect(run().restart).toContain("none in 24 h");
  // the whole box
  hang("geocoder", "motis", "traffic");
  expect(run().restart).toContain("3 services at once: look at the box itself");
  expect(lines("restarted")).toEqual([]);
});

it("restarts one service in a run and only so many in an hour", () => {
  hang("geocoder", "motis");
  expect(run().restart).toContain("one restart in a run, this one is next");
  expect(lines("restarted")).toHaveLength(1);
  run();
  expect(lines("restarted")).toHaveLength(2);
  hang("traffic");
  run({ MONITOR_RESTARTS: "2" });
  expect(lines("restarted")).toHaveLength(2);
  expect(run({ MONITOR_RESTARTS: "2" }).restart).toContain("2 restarts in the last hour");
  wait(60 * MIN);
  containers({ traffic: "unhealthy" }, 125);
  run({ MONITOR_RESTARTS: "2" });
  expect(lines("restarted")).toEqual(["geocoder", "motis", "traffic"]);
});

it("only looks when it is dry, not switched on or has nobody to tell", () => {
  hang("geocoder");
  expect(run({}, "dry").restart).toContain("geocoder: unhealthy for 5 min, would be restarted");
  expect(run({ MONITOR_RESTARTS: "" }).restart).toContain("restarts are off (MONITOR_RESTARTS)");
  expect(() => run({ MONITOR_PING_URL: "" })).toThrow("not reported");
  expect(lines("restarted")).toEqual([]);
});

it("restarts nothing during a data swap", async () => {
  hang("geocoder");
  for (const lock of [".region-stage.lock", "transit/.lock"]) {
    const swap = spawn("flock", [join(tmp, "data", lock), "sh", "-c", "echo swapping; read _"]);
    await once(swap.stdout, "data");
    expect(run().restart).toContain("geocoder: not restarted, a data swap is running");
    swap.stdin.end();
    await once(swap, "close");
  }
  const goingBack = join(tmp, "data/jobs/region-update");
  mkdirSync(goingBack, { recursive: true });
  writeFileSync(join(goingBack, "graph-back"), "");
  expect(run().restart).toContain("a data swap is running");
  expect(lines("restarted")).toEqual([]);
  rmSync(join(goingBack, "graph-back"));
  // a download for the next swap (it shares the lock) is no reason to wait
  const fetch = spawn("flock", [
    "-s",
    join(tmp, "data/.region-stage.lock"),
    "sh",
    "-c",
    "echo fetching; read _",
  ]);
  await once(fetch.stdout, "data");
  run();
  expect(lines("restarted")).toEqual(["geocoder"]);
  fetch.stdin.end();
  await once(fetch, "close");
});

it("fails a check whose answer is right but slow, and says how long each took", () => {
  containers({ geocoder: "healthy" });
  expect(run().line("search")).toMatch(/^ok +search +\d+\.\d s {2}ok$/);
  writeFileSync(join(tmp, "slow"), "");
  const { status, line, pings } = run({ MONITOR_SLOW_S: "1" });
  expect([status, pings]).toEqual([1, ["site/fail"]]);
  expect(line("search")).toMatch(
    /^FAIL search +\d+\.\d s {2}slow: over 1 s \(ok\) \(first try \d+\.\d s: slow: over 1 s \(ok\)\)$/,
  );
});

it("asks only what a visitor sees with `outside`", () => {
  const { status, stdout, pings } = run({}, "outside");
  expect([status, pings]).toEqual([0, ["site"]]);
  expect(stdout).not.toMatch(/containers|disk|restart|feeds:|data:/);
});
