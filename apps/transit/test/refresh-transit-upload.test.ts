// scripts/data/refresh-transit.sh in upload mode (TRANSIT_REFRESH=upload): an upload from the
// GitHub Actions import, swapped in by a stub swap-staged.sh in a temporary checkout.
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPTS = resolve(import.meta.dirname, "../../../scripts/data");

let root = "";
const T = () => join(root, "data/transit");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-refresh-"));
  mkdirSync(join(root, "scripts/data"), { recursive: true });
  for (const f of [
    "refresh-transit.sh",
    "transit-lock.sh",
    "transit-feeds.sh",
    "sharing-feeds.py",
    "sharing-feeds.jsonl",
    "transit-feeds.py",
    "transit-feeds.jsonl",
    "transit-hosts.json",
    "regions.sh",
    "packed-files.sh",
  ]) {
    copyFileSync(join(SCRIPTS, f), join(root, "scripts/data", f));
  }
  // the swap: what swap-staged.sh does when the check passes, without docker
  const stub = join(root, "scripts/data/swap-staged.sh");
  writeFileSync(
    stub,
    `#!/bin/sh
echo "$2 $STAGED" >>"${root}/swap.log"
[ "$2" = transit ] || exit 0
rm -rf "${root}/data/transit/live" && mv "${root}/data/transit/live$STAGED" "${root}/data/transit/live"
`,
  );
  chmodSync(stub, 0o755);
  mkdirSync(join(T(), "live"), { recursive: true });
  writeFileSync(join(T(), "live/.import-done"), "2026-12-10T07:56:21+00:00");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Leaves an upload as upload-transit.sh does: data/, then its manifest, whose time (kept by
 * rsync) is from before the data was sent. */
function upload(extra: Record<string, string> = {}) {
  const d = join(T(), "upload/data");
  mkdirSync(d, { recursive: true });
  const files: Record<string, string> = {
    // (feed ids may have digits)
    "config.yml":
      "server:\n  port: 8080\ntimetable:\n  datasets:\n    fr-3cma-2:\n      path: /transit/build/feeds/fr-3cma-2\n",
    "gbfs-feeds.json": "[]",
    "gtfsrt-feeds.json": "[]",
    ".import-done": new Date().toISOString(),
    ".built-by": "https://github.com/owner/repo/actions/runs/1",
    ...extra,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(d, name)), { recursive: true });
    writeFileSync(join(d, name), text);
  }
  return new Promise<void>((done, fail) =>
    execFile(
      "bash",
      [
        "-c",
        "cd data && find . -type f -print0 | LC_ALL=C sort -z | xargs -0r sha256sum >../manifest.sha256",
      ],
      { cwd: join(T(), "upload") },
      (err) => {
        if (err) return fail(err);
        const made = new Date(Date.now() - 600_000);
        utimesSync(join(T(), "upload/manifest.sha256"), made, made);
        done();
      },
    ),
  );
}

function refresh(): Promise<{ code: number; out: string }> {
  return new Promise((done) =>
    execFile(
      "bash",
      [join(root, "scripts/data/refresh-transit.sh")],
      { env: { PATH: process.env.PATH ?? "", TRANSIT_REFRESH: "upload" } },
      (err, stdout, stderr) =>
        done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    ),
  );
}

const swapped = () =>
  existsSync(join(root, "swap.log")) &&
  readFileSync(join(root, "swap.log"), "utf8").includes("transit .upload");

// Each test runs real shell scripts, which can take over 5 s on a busy machine. Same timeout
// as the scripts project in vitest.config.ts.
describe("refresh-transit.sh upload", { timeout: 60_000 }, () => {
  it("swaps a complete upload in and succeeds", async () => {
    await upload();
    const r = await refresh();
    expect(r.code, r.out).toBe(0);
    expect(swapped()).toBe(true);
    expect(r.out).not.toContain("need a look");
    // live now: not kept a second time
    expect(existsSync(join(T(), "upload/data"))).toBe(false);
  });

  it("keeps the next upload's files when it began during the swap", async () => {
    await upload();
    const stub = join(root, "scripts/data/swap-staged.sh");
    const next = join(T(), "upload/data/tt.bin");
    writeFileSync(stub, `${readFileSync(stub, "utf8")}echo next >"${next}"\n`);
    const r = await refresh();
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(next, "utf8")).toBe("next\n");
  });

  it.each(["packed.erofs", "packed/tt.bin"])("rejects an upload with %s in it", async (name) => {
    await upload({ [name]: "an image from elsewhere" });
    const r = await refresh();
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("has a packed image: rejected");
    expect(swapped()).toBe(false);
  });

  it("swaps an upload with feeds to look at in, then fails naming them", async () => {
    await upload({ ".stale-feeds": "lu\nch-sbb\n" });
    const r = await refresh();
    expect(r.code, r.out).toBe(1);
    expect(swapped()).toBe(true);
    expect(readFileSync(join(T(), "live/.stale-feeds"), "utf8")).toBe("lu\nch-sbb\n");
    expect(r.out).toContain(
      "(too old, many failed at once, realtime against rt_trips, or many stops in a wrong place, see the report): lu ch-sbb",
    );
  });

  // The import runs main's list, the box has the list of its last deploy.
  const LIST = readFileSync(join(SCRIPTS, "sharing-feeds.jsonl"), "utf8");
  const [first] = LIST.split("\n") as [string];
  const recredited = LIST.replace(first, first.replace('"credit": "', '"credit": "New '));
  const off = LIST.replace(first, first.replace("{", '{"off": "gone", '));
  const without = LIST.slice(first.length + 1);
  const SHARING = ["gbfs-feeds.json", "gbfs-header-feeds.json"];
  /** What the feed lists are on a checkout with this list; it stays there. */
  const checkout = (list: string) => {
    const at = (name: string) => join(root, "scripts/data", name);
    writeFileSync(at("sharing-feeds.jsonl"), list);
    return ["json", "json-header"].map((command) =>
      execFileSync("python3", ["-I", at("sharing-feeds.py"), command], { encoding: "utf8" }),
    ) as [string, string];
  };
  const live = () => SHARING.map((name) => readFileSync(join(T(), "live", name), "utf8"));

  it.each([
    ["a changed credit, deployed first", recredited, LIST],
    ["a changed credit, imported first", LIST, recredited],
    ["a system that is off, deployed first", off, LIST],
    ["a new system, imported first", without, LIST],
  ])("takes an import with %s, and shares what the box lists", async (_, box, main) => {
    const [plain, header] = checkout(main);
    const own = checkout(box);
    expect(own[0]).not.toBe(plain);
    await upload({ "gbfs-feeds.json": plain, "gbfs-header-feeds.json": header });
    const r = await refresh();
    expect(r.code, r.out).toBe(0);
    expect(live()).toEqual(own);
  });

  it("takes no address, header or credit of a sharing system from an upload", async () => {
    const own = checkout(LIST);
    const [feed] = JSON.parse(own[0]);
    const evil = JSON.stringify([
      { ...feed, url: "https://elsewhere.example/gbfs.json" },
      { ...feed, id: "other", header: "Authorization" },
      { ...feed, id: "unnamed", credit: { name: "Nobody", licence: "CC0" } },
    ]);
    await upload({ "gbfs-feeds.json": evil, "gbfs-header-feeds.json": evil });
    const r = await refresh();
    expect(r.code, r.out).toBe(0);
    expect(live()).toEqual(own);
    // one from before the systems with a header
    rmSync(join(T(), "upload"), { recursive: true, force: true });
    await upload({ ".import-done": new Date(Date.now() + 60_000).toISOString() });
    expect((await refresh()).code).toBe(0);
    expect(live()).toEqual(own);
  });

  it.each([
    ["anything but feed ids", "lu; curl evil\n"],
    ["an empty list", ""],
  ])("rejects an upload whose .stale-feeds holds %s", async (_, text) => {
    await upload({ ".stale-feeds": text });
    const r = await refresh();
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("has an unreadable .stale-feeds: rejected");
    expect(swapped()).toBe(false);
    expect(readFileSync(join(T(), "live/.import-done"), "utf8")).toBe("2026-12-10T07:56:21+00:00");
  });
});
