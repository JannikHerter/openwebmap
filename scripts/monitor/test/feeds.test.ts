// scripts/monitor/feeds.py (which feeds are too old, over several runs) and what check.sh tells
// the ping service about them, with a stub `curl` that answers from files and notes the pings.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { FeedStatus } from "@openwebmap/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const MONITOR = resolve(import.meta.dirname, "..");
const HOUR = 3600;

let tmp = "";
let state = "";
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "owm-feeds-"));
  state = join(tmp, "state/feeds.json");
  mkdirSync(join(tmp, "state"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
const feed = (id: string, status: Partial<FeedStatus>) => ({ id, ...status });

/** One run, `sources` by service (undefined: no answer); its state is kept, as check.sh does. */
function run(sources: Record<string, Array<Partial<FeedStatus>> | undefined>) {
  const answers = Object.entries(sources).map(([service, list]) => {
    const file = join(tmp, `${service}.json`);
    writeFileSync(file, list ? JSON.stringify({ sources: list }) : "");
    return `${service}=${file}`;
  });
  const { status, stdout, stderr } = spawnSync(
    "python3",
    ["-I", join(MONITOR, "feeds.py"), state, state, ...answers],
    { encoding: "utf8" },
  );
  expect(stderr).toBe("");
  return { status, lines: stdout.trimEnd().split("\n") };
}

/** Time goes by: everything the state remembers is that much longer ago. */
function wait(s: number) {
  const feeds = JSON.parse(readFileSync(state, "utf8")) as Record<string, Record<string, unknown>>;
  for (const f of Object.values(feeds))
    for (const key of ["seen", "news", "data", "old"])
      if (typeof f[key] === "number") f[key] = (f[key] as number) - s;
  writeFileSync(state, JSON.stringify(feeds));
}

describe("feeds.py", () => {
  it("reports a feed past its own limit, once it has been for half an hour", () => {
    const places = [
      feed("warnings-de", {
        lastSuccessAt: ago(3 * HOUR),
        maxAgeS: 2 * HOUR,
        lastError: "HTTP 503",
      }),
      feed("fuel-fr", { lastSuccessAt: ago(3 * HOUR) }),
    ];
    expect(run({ places })).toEqual({ status: 0, lines: ["feeds: 2 of 2 have news"] });
    wait(HOUR / 2);
    expect(run({ places })).toEqual({
      status: 3,
      lines: [
        "feeds: 1 of 2 have news, 1 too old:",
        "  NEW places/warnings-de: no news for 3 h (limit 2 h): HTTP 503",
      ],
    });
    const again = run({ places });
    expect(again.status).toBe(3);
    expect(again.lines[1]).not.toContain("NEW");
    places[0] = feed("warnings-de", { lastSuccessAt: ago(60), maxAgeS: 2 * HOUR });
    expect(run({ places }).status).toBe(0);
  });

  it("goes by the time in the data when a feed keeps answering with the same old file", () => {
    const places = [feed("fuel-it", { lastSuccessAt: ago(60), dataAt: ago(50 * HOUR) })];
    run({ places });
    wait(HOUR);
    expect(run({ places }).lines[1]).toContain("places/fuel-it: no news for 2 d (limit 24 h)");
  });

  it("gives data that changes seldom a limit of its own, and its server still a day", () => {
    const DAY = 24 * HOUR;
    const status = (success: number, data: number) => [
      feed("saxony", { lastSuccessAt: ago(success), dataAt: ago(data), maxDataAgeS: 20 * DAY }),
    ];
    // (each twice, half an hour apart)
    const settled = (success: number, data: number) => {
      rmSync(state, { force: true });
      run({ traffic: status(success, data) });
      wait(HOUR);
      return run({ traffic: status(success, data) });
    };
    expect(settled(60, 19 * DAY).status).toBe(0);
    expect(settled(60, 21 * DAY).lines[1]).toContain("no news for 21 d (limit 20 d)");
    expect(settled(26 * HOUR, 3 * DAY).lines[1]).toContain("no news for 26 h (limit 24 h)");
    expect(settled(26 * HOUR, 21 * DAY).lines[1]).toContain("no news for 26 h (limit 24 h)");
    // the service has restarted and the server doesn't answer: both times are kept
    settled(60, 19 * DAY);
    wait(2 * DAY);
    const silent = [feed("saxony", { maxDataAgeS: 20 * DAY })];
    run({ traffic: silent });
    wait(HOUR);
    expect(run({ traffic: silent }).status).toBe(3);
    expect(run({ traffic: status(60, HOUR) }).status).toBe(0);
  });

  it("remembers the last success over restarts of the service", () => {
    run({ traffic: [feed("dgt", { lastSuccessAt: ago(60) })] });
    // restarted again and again, and the feed has been dead since
    const restarted = [feed("dgt", { lastAttemptAt: ago(10), lastError: "HTTP 503" })];
    wait(23 * HOUR);
    expect(run({ traffic: restarted }).status).toBe(0);
    wait(2 * HOUR);
    run({ traffic: restarted });
    wait(HOUR);
    expect(run({ traffic: restarted }).lines[1]).toContain("no news for 26 h (limit 24 h)");
  });

  it("gives a feed that never worked its limit from the first time it was seen", () => {
    const traffic = [feed("hamburg", { lastError: "HTTP 503" })];
    expect(run({ traffic }).status).toBe(0);
    wait(25 * HOUR);
    run({ traffic });
    wait(HOUR);
    const { status, lines } = run({ traffic });
    expect(status).toBe(3);
    expect(lines[1]).toMatch(/traffic\/hamburg: nothing since \d{4}-\d\d-\d\d, when it was first/);
  });

  it("says when another feed joins those that are too old", () => {
    const old = { lastSuccessAt: ago(30 * HOUR) };
    const traffic = [feed("a", old), feed("b", { lastSuccessAt: ago(60) })];
    run({ traffic });
    wait(HOUR);
    expect(run({ traffic }).status).toBe(3);
    // (the state knows b's success of a minute ago)
    wait(30 * HOUR);
    traffic[1] = feed("b", old);
    run({ traffic });
    wait(HOUR);
    const { status, lines } = run({ traffic });
    expect(status).toBe(4);
    expect(lines.slice(1).map((l) => l.trim().split(":")[0])).toEqual([
      "NEW traffic/b",
      "traffic/a",
    ]);
    expect(run({ traffic }).status).toBe(3);
  });

  it("also says so when the one before has recovered in the same run", () => {
    const old = { lastSuccessAt: ago(30 * HOUR) };
    const fresh = { lastSuccessAt: ago(60) };
    run({ traffic: [feed("a", old), feed("b", fresh)] });
    wait(HOUR);
    expect(run({ traffic: [feed("a", old), feed("b", fresh)] }).status).toBe(3);
    wait(30 * HOUR);
    run({ traffic: [feed("a", old), feed("b", old)] });
    wait(HOUR);
    const now = { lastSuccessAt: ago(0) };
    const { status, lines } = run({ traffic: [feed("a", now), feed("b", old)] });
    expect([status, lines.length]).toEqual([4, 2]);
  });

  it("leaves a service's feeds as they were while it doesn't answer, and gives them time after", () => {
    const warnings = (s: number) => [
      feed("warnings-de", { lastSuccessAt: ago(s), maxAgeS: 2 * HOUR }),
    ];
    run({ places: warnings(60) });
    wait(5 * HOUR);
    const { status, lines } = run({ places: undefined });
    expect(status).toBe(0);
    expect(lines).toEqual(["feeds: 1 of 1 have news (no answer from: places)"]);
    // back, not polled yet; then polled
    expect(run({ places: [feed("warnings-de", { maxAgeS: 2 * HOUR })] }).status).toBe(0);
    expect(run({ places: warnings(5) }).status).toBe(0);
    // one that was reported stays so: no "up" mail because its service restarts
    wait(5 * HOUR);
    run({ places: warnings(5 * HOUR) });
    wait(HOUR);
    expect(run({ places: warnings(6 * HOUR) }).status).toBe(3);
    expect(run({ places: undefined }).status).toBe(3);
  });

  it("forgets a feed that is switched off", () => {
    run({ traffic: [feed("a", {})] });
    wait(30 * HOUR);
    run({ traffic: [feed("b", { lastSuccessAt: ago(60) })] });
    expect(Object.keys(JSON.parse(readFileSync(state, "utf8")))).toEqual(["traffic/b"]);
  });
});

describe("check.sh", () => {
  const CURL = `#!/usr/bin/env bash
url="" body=""
while (( $# )); do
  case $1 in
    https://*) url=$1 ;;
    --data-binary) body="\${2#@}"; shift ;;
  esac
  shift
done
case $url in
  https://ping.example/*)
    echo "\${url#https://ping.example/}" >>"$STUB/pings"
    cp "$body" "$STUB/body"
    [[ ! -f $STUB/ping-down ]] ;;
  */api/traffic/v1/sources) cat "$STUB/traffic.json" ;;
  *) exit 22 ;;
esac
`;
  /** One run of the monitor; the site's other checks fail, there is no site. */
  function monitor(traffic: Array<Partial<FeedStatus>>, args: string[] = []) {
    writeFileSync(join(tmp, "traffic.json"), JSON.stringify({ sources: traffic }));
    rmSync(join(tmp, "pings"), { force: true });
    const { stdout } = spawnSync(join(MONITOR, "check.sh"), args, {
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
        MONITOR_PING_URL: "https://ping.example/site",
        FEEDS_PING_URL: "https://ping.example/feeds",
      },
    });
    const pings = existsSync(join(tmp, "pings")) ? readFileSync(join(tmp, "pings"), "utf8") : "";
    return { stdout, pings: pings.split("\n").filter((p) => p.startsWith("feeds")) };
  }
  beforeEach(() => {
    mkdirSync(join(tmp, "bin"));
    for (const [name, body] of [
      ["curl", CURL],
      // The feed checks don't depend on the machine's disk usage.
      ["df", '#!/bin/sh\ncase "$*" in *pcent*) echo 40% ;; *) echo 20G ;; esac\n'],
      ["docker", "#!/bin/sh\nexit 1\n"],
      ["openssl", "#!/bin/sh\nexit 1\n"],
    ] as const) {
      writeFileSync(join(tmp, "bin", name), body);
      chmodSync(join(tmp, "bin", name), 0o755);
    }
  });

  const old = { lastSuccessAt: ago(30 * HOUR) };
  const fresh = () => ({ lastSuccessAt: ago(60) });

  it("fails the feeds' own ping while one is too old, and up and down again for another", () => {
    const both = () => [feed("a", old), feed("b", fresh())];
    expect(monitor(both()).pings).toEqual(["feeds"]);
    wait(HOUR);
    const { pings, stdout } = monitor(both());
    expect(pings).toEqual(["feeds/fail"]);
    expect(stdout).toContain("NEW traffic/a: no news for");
    expect(readFileSync(join(tmp, "body"), "utf8")).toMatch(/^feeds: 1 of 2 have news, 1 too old:/);
    wait(30 * HOUR);
    monitor([feed("a", old), feed("b", old)]);
    wait(HOUR);
    expect(monitor([feed("a", old), feed("b", old)]).pings).toEqual(["feeds", "feeds/fail"]);
    expect(monitor([feed("a", old), feed("b", old)]).pings).toEqual(["feeds/fail"]);
    expect(monitor([feed("a", fresh()), feed("b", fresh())]).pings).toEqual(["feeds"]);
  });

  it("only prints with `dry`, and reports a feed again whose report didn't arrive", () => {
    monitor([feed("a", old)]);
    wait(HOUR);
    const dry = monitor([feed("a", old)], ["dry"]);
    expect(dry.pings).toEqual([]);
    expect(dry.stdout).toContain("NEW traffic/a");
    writeFileSync(join(tmp, "ping-down"), "");
    expect(monitor([feed("a", old)]).pings).toEqual(["feeds/fail"]);
    rmSync(join(tmp, "ping-down"));
    expect(monitor([feed("a", old)]).stdout).toContain("NEW traffic/a");
    expect(monitor([feed("a", old)]).stdout).not.toContain("NEW traffic/a");
  });
});
