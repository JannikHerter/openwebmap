// scripts/data/swap-staged.sh, the transit parts (import-transit.sh swaps its builds with it):
// run against a stub `docker compose` and a stub gateway in a temporary checkout.
import { execFile, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../../../scripts/data/swap-staged.sh");

let server: Server;
let healthy = true;
let port = 0;
/** Paths the health checks asked for. */
const asked: string[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push(req.url?.split("?")[0] ?? "");
    if (!healthy) res.writeHead(502).end("bad gateway");
    else if (req.url?.startsWith("/api/v1/map/stops")) res.end('[{"stopId":"de:1","name":"Hbf"}]');
    else res.end('{"itineraries":[{"duration":600}]}');
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let root = "";
const T = () => join(root, "data/transit");
/** Which data a directory holds ("old", "new" …), or undefined if it doesn't exist. */
const version = (dir: string) => {
  const f = join(T(), dir, "version");
  return existsSync(f) ? readFileSync(f, "utf8") : undefined;
};
const put = (dir: string, v: string) => {
  mkdirSync(join(T(), dir), { recursive: true });
  writeFileSync(join(T(), dir, "version"), v);
};
const composeCalls = () =>
  existsSync(join(root, "compose.log")) ? readFileSync(join(root, "compose.log"), "utf8") : "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-swap-"));
  mkdirSync(T(), { recursive: true });
  const stub = join(root, "compose");
  writeFileSync(
    stub,
    `#!/bin/sh
echo "$*" >>"${root}/compose.log"
case "$1" in
  ps) case " $STUB_PS " in
        " fail ") echo "Cannot connect to the Docker daemon" >&2; exit 1 ;;
        " running "|*" $3 "*) echo 0123abcd ;;
      esac ;;
  restart)
    [ "$STUB_RESTART" = fail ] && exit 1
    if [ "$STUB_RESTART" = once ] && [ ! -e "${root}/restarted" ]; then touch "${root}/restarted"; exit 1; fi
    exit 0 ;;
esac
`,
  );
  chmodSync(stub, 0o755);
  healthy = true;
  asked.length = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function swap(
  parts: string[],
  env: Record<string, string> = {},
): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(
      "bash",
      [SCRIPT, root, ...parts],
      {
        env: {
          PATH: process.env.PATH ?? "",
          COMPOSE: join(root, "compose"),
          STUB_PS: "running",
          TRANSIT_URL: `http://127.0.0.1:${port}/api/transit`,
          MOTIS_URL: `http://127.0.0.1:${port}`,
          HEALTH_TIMEOUT: "0",
          ...env,
        },
      },
      (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

describe("swap-staged.sh transit", () => {
  it("swaps a staged build in, restarts and checks it, and deletes the previous data", async () => {
    put("live", "old");
    put("live.local", "new");
    const r = await swap(["transit"], { STAGED: ".local" });
    expect(r.code, r.out).toBe(0);
    expect([version("live"), version("live.old"), version("live.local")]).toEqual([
      "new",
      undefined,
      undefined,
    ]);
    expect(existsSync(join(T(), "live.swapping"))).toBe(false);
    expect(composeCalls()).toContain("restart motis transit");
  });

  it("keeps the live car parks when the new build has none (built without the region file)", async () => {
    put("live", "old");
    writeFileSync(join(T(), "live/carparks.json"), "[1]");
    put("live.upload", "new");
    const r = await swap(["transit"], { STAGED: ".upload" });
    expect(r.code, r.out).toBe(0);
    expect(version("live")).toBe("new");
    expect(readFileSync(join(T(), "live/carparks.json"), "utf8")).toBe("[1]");
    // a build with its own car parks brings them
    put("live.upload", "newer");
    writeFileSync(join(T(), "live.upload/carparks.json"), "[2]");
    expect((await swap(["transit"], { STAGED: ".upload" })).code).toBe(0);
    expect(readFileSync(join(T(), "live/carparks.json"), "utf8")).toBe("[2]");
  });

  it("restarts only what runs, and checks MOTIS alone while the transit container is stopped", async () => {
    // pnpm dev:transit has the port: the container stays stopped, the gateway can't plan
    put("live", "old");
    put("live.next", "new");
    put("live.failed", "from an earlier failure");
    const r = await swap(["transit"], { STUB_PS: "motis" });
    expect(r.code, r.out).toBe(0);
    expect(composeCalls()).toContain("restart motis\n");
    expect(composeCalls()).not.toContain("restart motis transit");
    expect(asked).toEqual(["/api/v1/map/stops"]);
    // a healthy swap also clears what an earlier failed one left
    expect([version("live"), version("live.failed")]).toEqual(["new", undefined]);
  });

  it("puts the previous data back when the check fails", async () => {
    put("live", "old");
    put("live.next", "new");
    healthy = false;
    const r = await swap(["transit"]);
    expect(r.code).toBe(1);
    expect([version("live"), version("live.failed")]).toEqual(["old", "new"]);
    expect(existsSync(join(T(), "live.swapping"))).toBe(false);
  });

  it("swaps nothing when docker compose can't say whether MOTIS runs", async () => {
    put("live", "old");
    put("live.next", "new");
    const r = await swap(["transit"], { STUB_PS: "fail" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("not swapped: can't tell whether motis transit run");
    expect([version("live"), version("live.next"), version("live.old")]).toEqual([
      "old",
      "new",
      undefined,
    ]);
  });

  it("swaps without a check when MOTIS doesn't run", async () => {
    put("live", "old");
    put("live.next", "new");
    const r = await swap(["transit"], { STUB_PS: "stopped" });
    expect(r.code, r.out).toBe(0);
    expect([version("live"), version("live.old")]).toEqual(["new", undefined]);
    expect(composeCalls()).not.toContain("restart");
  });

  it("leaves a fetched build (live.next) alone when swapping its own (live.local)", async () => {
    put("live", "old");
    put("live.next", "fetched");
    put("live.local", "imported");
    expect((await swap(["transit"], { STAGED: ".local" })).code).toBe(0);
    expect([version("live"), version("live.next")]).toEqual(["imported", "fetched"]);
  });

  describe("after a swap interrupted before its check (a reboot)", () => {
    // what the renames leave: the unverified new data live, the verified one as live.old
    // (the marker names where the new data was staged)
    const interrupted = (staged = ".local") => {
      put("live", "unverified");
      put("live.old", "verified");
      writeFileSync(join(T(), "live.swapping"), `${staged}\n`);
    };

    it("transit-repair puts the verified data back and restarts", async () => {
      interrupted();
      const r = await swap(["transit-repair"]);
      expect(r.code, r.out).toBe(0);
      expect([version("live"), version("live.local"), version("live.old")]).toEqual([
        "verified",
        "unverified",
        undefined,
      ]);
      expect(existsSync(join(T(), "live.swapping"))).toBe(false);
      expect(composeCalls()).toContain("restart motis transit");
    });

    it("running the swap again resumes a fetched build", async () => {
      interrupted(".next");
      const r = await swap(["transit"]);
      expect(r.code, r.out).toBe(0);
      expect([version("live"), version("live.next"), version("live.old")]).toEqual([
        "unverified",
        undefined,
        undefined,
      ]);
    });

    it("a failing next swap still ends on the verified data", async () => {
      interrupted(".next");
      put("live.next", "newer");
      healthy = false;
      expect((await swap(["transit"])).code).toBe(1);
      expect(version("live")).toBe("verified");
    });

    it("checks an interrupted first swap (no previous data) instead of taking it", async () => {
      put("live", "first");
      writeFileSync(join(T(), "live.swapping"), ".next\n");
      expect((await swap(["transit-repair"])).code).toBe(0);
      expect(version("live")).toBe("first");
      expect(composeCalls()).toContain("restart motis transit");
      expect(existsSync(join(T(), "live.swapping"))).toBe(false);
    });

    it("moves an interrupted first swap out when its check fails", async () => {
      put("live", "first");
      writeFileSync(join(T(), "live.swapping"), ".next\n");
      healthy = false;
      expect((await swap(["transit-repair"])).code).toBe(1);
      expect([version("live"), version("live.next")]).toEqual([undefined, "first"]);
      expect(existsSync(join(T(), "live.swapping"))).toBe(false);
      expect(existsSync(join(T(), "live.restore"))).toBe(false);
    });
  });

  it("keeps the failed data when a rollback stopped between its renames", async () => {
    put("live.old", "verified");
    put("live.failed", "new");
    writeFileSync(join(T(), "live.swapping"), ".next\n");
    expect((await swap(["transit-repair"])).code).toBe(0);
    expect([version("live"), version("live.failed")]).toEqual(["verified", "new"]);
  });

  it("restarts the transit container even when MOTIS doesn't run (its feed lists)", async () => {
    put("live", "old");
    put("live.next", "new");
    expect((await swap(["transit"], { STUB_PS: "transit" })).code).toBe(0);
    expect(composeCalls()).toContain("restart transit");
    expect(asked).toEqual([]);
  });

  it("waits for another transit data job's lock", async () => {
    put("live", "old");
    put("live.next", "new");
    const holder = spawn("flock", [join(T(), ".lock"), "sleep", "2"]);
    await new Promise((r) => setTimeout(r, 300));
    const r = await swap(["transit"]);
    holder.kill();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("waiting for another transit data job");
    expect(version("live")).toBe("new");
  });

  it("retries a rollback's failed restart until the previous data is healthy again", async () => {
    put("live", "old");
    put("live.next", "new");
    healthy = false;
    expect((await swap(["transit"])).code).toBe(1);
    // the rollback's restart failed too (the check above stays failing): remembered
    expect([version("live"), version("live.failed")]).toEqual(["old", "new"]);
    expect(readFileSync(join(T(), "live.restore"), "utf8")).toBe("motis transit|motis\n");
    // the next run (the daily refresh's repair) fails while it fails …
    // (exit 3: only the restart failed, refresh-transit.sh imports anyway)
    expect((await swap(["transit-repair"], { STUB_RESTART: "fail" })).code).toBe(3);
    expect(existsSync(join(T(), "live.restore"))).toBe(true);
    // … and clears it once the restart and the check work
    healthy = true;
    const r = await swap(["transit-repair"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("restarting motis transit on data/transit/live");
    expect(existsSync(join(T(), "live.restore"))).toBe(false);
  });

  it("finishes a rollback that stopped after its renames, before the restart", async () => {
    // the rejected data moved away, the verified one back: only the restart is missing
    put("live", "verified");
    put("live.failed", "rejected");
    writeFileSync(join(T(), "live.restore"), "motis transit|motis\n");
    const r = await swap(["transit-repair"]);
    expect(r.code, r.out).toBe(0);
    expect(composeCalls()).toContain("restart motis transit");
    expect(existsSync(join(T(), "live.restore"))).toBe(false);
  });

  it("lets a later swap try again after a failed first swap (no previous data)", async () => {
    put("live.next", "first");
    healthy = false;
    expect((await swap(["transit"])).code).toBe(1);
    expect([version("live"), version("live.failed")]).toEqual([undefined, "first"]);
    expect(existsSync(join(T(), "live.restore"))).toBe(false);
    // the next candidate isn't blocked by a restart of data that doesn't exist
    put("live.next", "second");
    healthy = true;
    const r = await swap(["transit"]);
    expect(r.code, r.out).toBe(0);
    expect(version("live")).toBe("second");
  });

  it("doesn't put unverified data back to live.next while a fetch is filling it", async () => {
    put("live", "unverified");
    put("live.old", "verified");
    put("live.next.partial", "half fetched");
    writeFileSync(join(T(), "live.swapping"), ".next\n");
    expect((await swap(["transit-repair"])).code).toBe(0);
    expect([version("live"), version("live.failed"), version("live.next")]).toEqual([
      "verified",
      "unverified",
      undefined,
    ]);
  });

  it("retries a failed restart of the transit container when MOTIS doesn't run", async () => {
    put("live", "old");
    put("live.next", "new");
    expect((await swap(["transit"], { STUB_PS: "transit", STUB_RESTART: "fail" })).code).toBe(1);
    // the new data stays (MOTIS doesn't run), the restart is remembered
    expect(version("live")).toBe("new");
    expect(readFileSync(join(T(), "live.restore"), "utf8")).toBe("transit|none\n");
    const r = await swap(["transit-repair"], { STUB_PS: "transit" });
    expect(r.code, r.out).toBe(0);
    expect(existsSync(join(T(), "live.restore"))).toBe(false);
  });

  it("retries a pending restart only for the services that run now", async () => {
    put("live", "verified");
    writeFileSync(join(T(), "live.restore"), "motis transit|motis\n");
    // stopped since (docker compose stop, or a failed start: can't tell): nothing started,
    // the note stays and the run says so (3: refresh-transit.sh imports anyway)
    let r = await swap(["transit-repair"], { STUB_PS: "none" });
    expect(r.code, r.out).toBe(3);
    expect(composeCalls()).not.toContain("restart");
    expect(existsSync(join(T(), "live.restore"))).toBe(true);
    // transit not running: only motis restarted, checked alone; still unresolved for transit
    r = await swap(["transit-repair"], { STUB_PS: "motis" });
    expect(r.code, r.out).toBe(3);
    expect(composeCalls()).toContain("restart motis\n");
    expect(composeCalls()).not.toContain("restart motis transit");
    expect(asked).toEqual(["/api/v1/map/stops"]);
    expect(existsSync(join(T(), "live.restore"))).toBe(true);
    // a swap with the services as they are now ends it
    put("live.next", "new");
    r = await swap(["transit"], { STUB_PS: "motis" });
    expect(r.code, r.out).toBe(0);
    expect(existsSync(join(T(), "live.restore"))).toBe(false);
  });

  it("swaps staged data in while a restart is pending, with one restart", async () => {
    // the pending restart of the previous data isn't done first: the swap's covers it, and a
    // broken previous version mustn't block the one that fixes it
    put("live", "broken");
    put("live.next", "new");
    writeFileSync(join(T(), "live.restore"), "motis transit|motis\n");
    const r = await swap(["transit"]);
    expect(r.code, r.out).toBe(0);
    expect(version("live")).toBe("new");
    expect(composeCalls().match(/restart/g)).toHaveLength(1);
    expect(existsSync(join(T(), "live.restore"))).toBe(false);
  });

  it("checks nothing through the gateway when only transit of a pending restart runs", async () => {
    put("live", "verified");
    writeFileSync(join(T(), "live.restore"), "motis transit|motis\n");
    const r = await swap(["transit-repair"], { STUB_PS: "transit" });
    expect(r.code, r.out).toBe(3); // (motis doesn't run: still pending)
    expect(composeCalls()).toContain("restart transit");
    expect(asked).toEqual([]);
  });

  it("fails (1, not 3) when compose can't tell what runs for a pending restart", async () => {
    put("live", "verified");
    writeFileSync(join(T(), "live.restore"), "motis transit|motis\n");
    expect((await swap(["transit-repair"], { STUB_PS: "fail" })).code).toBe(1);
  });

  it("lets another part's failure win over a pending restart's 3", async () => {
    put("live", "verified");
    writeFileSync(join(T(), "live.restore"), "motis transit|motis\n");
    // (search: nothing staged → that part fails)
    expect((await swap(["search", "transit-repair"], { STUB_PS: "none" })).code).toBe(1);
    expect((await swap(["transit-repair"], { STUB_PS: "none" })).code).toBe(3);
  });

  it("resumes an interrupted swap with one restart, not two", async () => {
    put("live", "unverified");
    put("live.old", "verified");
    writeFileSync(join(T(), "live.swapping"), ".next\n");
    expect((await swap(["transit"])).code).toBe(0);
    expect(version("live")).toBe("unverified");
    expect(composeCalls().match(/restart/g)).toHaveLength(1);
    expect(existsSync(join(T(), "live.restore"))).toBe(false);
  });

  it("never deletes a build a fetch has just published to make room", async () => {
    put("live", "unverified");
    put("live.old", "verified");
    put("live.next", "just fetched");
    writeFileSync(join(T(), "live.swapping"), ".next\n");
    expect((await swap(["transit-repair"])).code).toBe(0);
    expect([version("live"), version("live.next"), version("live.failed")]).toEqual([
      "verified",
      "just fetched",
      "unverified",
    ]);
  });

  it("exits 3, not 1, when only the restart of a repaired swap fails", async () => {
    put("live", "unverified");
    put("live.old", "verified");
    writeFileSync(join(T(), "live.swapping"), ".local\n");
    const r = await swap(["transit-repair"], { STUB_RESTART: "fail" });
    expect(r.code, r.out).toBe(3);
    expect([version("live"), version("live.local")]).toEqual(["verified", "unverified"]);
    expect(existsSync(join(T(), "live.restore"))).toBe(true);
  });

  describe("a rollback interrupted around its last rename, with the check still failing", () => {
    // the rejected data is out, the restart remembered; Valhalla (say) is still down
    const rolledBackHalf = () => {
      put("live.failed", "rejected");
      writeFileSync(join(T(), "live.restore"), "motis transit|motis\n");
      healthy = false;
    };

    it("before the marker went: the verified data comes back", async () => {
      rolledBackHalf();
      put("live.old", "verified");
      writeFileSync(join(T(), "live.swapping"), ".next\n");
      expect((await swap(["transit-repair"])).code).toBe(3);
      expect([version("live"), version("live.failed")]).toEqual(["verified", "rejected"]);
    });

    it("between the marker and the rename: the verified data comes back", async () => {
      rolledBackHalf();
      put("live.old", "verified");
      expect((await swap(["transit-repair"])).code).toBe(3);
      expect(version("live")).toBe("verified");
    });

    it("after the rename: the verified data stays (no marker to mistake it for new)", async () => {
      rolledBackHalf();
      put("live", "verified");
      expect((await swap(["transit-repair"])).code).toBe(3);
      expect(version("live")).toBe("verified");
      expect(existsSync(join(T(), "live.restore"))).toBe(true);
    });
  });

  it("never loses the verified data when a rollback is cut off at the marker", async () => {
    // an `rm` that kills the script when it would remove the swap marker (a reboot there), then a
    // repair while the check still fails. (With the marker removed only after "live.old →
    // live", that left verified data under a marker saying it was unchecked.)
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "rm"),
      `#!/bin/sh\ncase "$*" in *live.swapping*) [ -n "$STUB_RM_DIE" ] && kill -KILL $PPID && exit 1 ;; esac\nexec /usr/bin/env -u STUB_RM_DIE PATH=/usr/bin:/bin rm "$@"\n`,
    );
    chmodSync(join(bin, "rm"), 0o755);
    const path = `${bin}:${process.env.PATH ?? ""}`;
    put("live", "verified");
    put("live.next", "new");
    healthy = false;
    expect((await swap(["transit"], { PATH: path, STUB_RM_DIE: "1" })).code).toBe(1);
    expect((await swap(["transit-repair"], { PATH: path })).code).toBe(3);
    expect([version("live"), version("live.failed")]).toEqual(["verified", "new"]);
  });

  it.each([1, 2])(
    "never takes the verified data for a first swap when a swap is cut off before rename %i",
    async (n) => {
      // an `mv` that kills the script before its n-th call (a reboot there), then a repair while
      // the check fails. (With the marker written before "live → live.old", a cut before that
      // rename left verified data under a marker saying it was an unchecked first swap.)
      const bin = join(root, "bin");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "mv"),
        `#!/bin/sh\nif [ -n "$STUB_MV_DIE" ]; then c=$(($(cat "$STUB_MV_COUNT" 2>/dev/null || echo 0) + 1)); echo $c >"$STUB_MV_COUNT"; [ "$c" = "$STUB_MV_DIE" ] && kill -KILL $PPID && exit 1; fi\nexec /usr/bin/env PATH=/usr/bin:/bin mv "$@"\n`,
      );
      chmodSync(join(bin, "mv"), 0o755);
      const path = `${bin}:${process.env.PATH ?? ""}`;
      put("live", "verified");
      put("live.next", "new");
      const env = { PATH: path, STUB_MV_DIE: String(n), STUB_MV_COUNT: join(root, "mv-count") };
      expect((await swap(["transit"], env)).code).not.toBe(0);
      healthy = false;
      await swap(["transit-repair"], { PATH: path });
      expect(version("live")).toBe("verified");
      expect(existsSync(join(T(), "live.swapping"))).toBe(false);
      // the staged data is still there for the next swap, which then passes
      healthy = true;
      expect((await swap(["transit"], { PATH: path })).code).toBe(0);
      expect(version("live")).toBe("new");
    },
  );

  it("keeps the new data when a swap with MOTIS stopped is cut off while deleting live.old", async () => {
    // an `rm` that kills the script when it would delete an existing live.old (a reboot during
    // that long rm -rf). (With live.old deleted before the marker, the repair rolled back to it.)
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "rm"),
      `#!/bin/sh\nfor a; do case "$a" in *live.old) [ -n "$STUB_RM_DIE" ] && [ -d "$a" ] && kill -KILL $PPID && exit 1 ;; esac; done\nexec /usr/bin/env -u STUB_RM_DIE PATH=/usr/bin:/bin rm "$@"\n`,
    );
    chmodSync(join(bin, "rm"), 0o755);
    const path = `${bin}:${process.env.PATH ?? ""}`;
    put("live", "old");
    put("live.next", "new");
    expect(
      (await swap(["transit"], { PATH: path, STUB_PS: "transit", STUB_RM_DIE: "1" })).code,
    ).not.toBe(0);
    healthy = false;
    await swap(["transit-repair"], { PATH: path, STUB_PS: "transit" });
    expect(version("live")).toBe("new");
    expect(existsSync(join(T(), "live.swapping"))).toBe(false);
  });

  it("never loses the verified data when a failed staged rename is cut off before the marker goes", async () => {
    // the staged rename fails (an `mv` refusing live.next), and the script is killed when it
    // removes the marker. (With live.old put back before the marker went, the verified data sat
    // under a marker saying it was an unchecked first swap.)
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "mv"),
      `#!/bin/sh\ncase "$*" in *live.next*) [ -n "$STUB_DIE" ] && exit 1 ;; esac\nexec /usr/bin/env PATH=/usr/bin:/bin mv "$@"\n`,
    );
    writeFileSync(
      join(bin, "rm"),
      `#!/bin/sh\ncase "$*" in *live.swapping) [ -n "$STUB_DIE" ] && kill -KILL $PPID && exit 1 ;; esac\nexec /usr/bin/env -u STUB_DIE PATH=/usr/bin:/bin rm "$@"\n`,
    );
    chmodSync(join(bin, "mv"), 0o755);
    chmodSync(join(bin, "rm"), 0o755);
    const path = `${bin}:${process.env.PATH ?? ""}`;
    put("live", "verified");
    put("live.next", "new");
    expect((await swap(["transit"], { PATH: path, STUB_DIE: "1" })).code).not.toBe(0);
    healthy = false;
    await swap(["transit-repair"], { PATH: path });
    expect(version("live")).toBe("verified");
    expect(version("live.next")).toBe("new");
  });

  it("restarts the transit container after an interrupted first swap with MOTIS stopped", async () => {
    put("live", "first");
    writeFileSync(join(T(), "live.swapping"), ".next\n");
    const r = await swap(["transit-repair"], { STUB_PS: "transit" });
    expect(r.code, r.out).toBe(0);
    expect(composeCalls()).toContain("restart transit");
    expect(asked).toEqual([]);
    expect(existsSync(join(T(), "live.swapping"))).toBe(false);
    expect(existsSync(join(T(), "live.restore"))).toBe(false);
  });

  it("restores live.old when the swap stopped between its renames", async () => {
    put("live.old", "old");
    expect((await swap(["transit-repair"])).code).toBe(0);
    expect(version("live")).toBe("old");
  });
});
