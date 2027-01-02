// scripts/data/import-transit.sh: which feeds must not be imported from their zip, the import
// container's memory limit, and which feed made an import fail.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = readFileSync(resolve(import.meta.dirname, "../import-transit.sh"), "utf8");
// only the function: the script itself takes the transit lock and runs MOTIS
const fn = script.match(/^seated_transfers\(\) \{[^\n]*\n[\s\S]*?\n\}\n/m)?.[0] ?? "";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-import-transit-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A zip with a transfers.txt of this text (none if undefined). */
function zip(transfers: string | Buffer | undefined): string {
  const path = join(dir, `${Math.random().toString(36).slice(2)}.zip`);
  const text = join(dir, "transfers.txt");
  if (transfers !== undefined) writeFileSync(text, transfers);
  execFileSync("python3", [
    "-I",
    "-c",
    "import sys, zipfile\n" +
      "with zipfile.ZipFile(sys.argv[1], 'w') as z:\n" +
      "    z.writestr('stops.txt', 'stop_id\\n')\n" +
      "    if sys.argv[2] == '1': z.write(sys.argv[3], 'transfers.txt')",
    path,
    transfers === undefined ? "0" : "1",
    text,
  ]);
  return path;
}

const seated = (path: string) =>
  spawnSync("bash", ["-c", `${fn}seated_transfers "$1"`, "_", path]).status === 0;

describe("seated_transfers", () => {
  const head = "from_stop_id,to_stop_id,transfer_type,from_trip_id,to_trip_id\n";
  it("finds a stay-seated transfer, written as MOTIS reads it", () => {
    expect(fn).not.toBe("");
    expect(seated(zip(`${head}s1,s2,4,t1,t2\n`))).toBe(true);
    expect(seated(zip(`\ufeff${head}s1,s2,1,,\r\n"s1","s2"," 04 ","t1","t2"\r\n`))).toBe(true);
    // header names with blanks (MOTIS trims them), a byte that isn't UTF-8 before the row
    const spaced = "from_stop_id, to_stop_id , transfer_type ,from_trip_id,to_trip_id\n";
    const bad = Buffer.concat([
      Buffer.from(`${spaced}s1,s`),
      Buffer.from([0xff]),
      Buffer.from(",1,,\ns1,s2,4,t1,t2\n"),
    ]);
    expect(seated(zip(bad))).toBe(true);
  });

  it("lets a feed without one, without transfers.txt or not a zip be imported from the zip", () => {
    expect(seated(zip(`${head}s1,s2,1,t1,t2\ns1,s2,14,t1,t2\n`))).toBe(false);
    expect(seated(zip(undefined))).toBe(false);
    const broken = join(dir, "broken.zip");
    writeFileSync(broken, "not a zip");
    expect(seated(broken)).toBe(false);
  });
});

describe("memory_limit", () => {
  const body = script.match(/^memory_limit\(\) \{[^\n]*\n[\s\S]*?\n\}\n/m)?.[0] ?? "";
  const limit = (mem: string) =>
    spawnSync("bash", ["-euc", `${body}memory_limit "$1"`, "_", mem], { encoding: "utf8" });

  it("limits the container, with 12 GB of swap on top", () => {
    expect(limit("11g")).toMatchObject({ status: 0, stdout: "--memory 11g --memory-swap 23g\n" });
  });

  it("sets no limit for none", () => {
    expect(limit("none")).toMatchObject({ status: 0, stdout: "" });
  });

  it("refuses a value it can't add the swap to", () => {
    for (const mem of ["", "11000m", "11", "no"]) expect(limit(mem).status).toBe(1);
  });

  it("starts no import without the limit, also where build() tries it in an `if`", () => {
    const run = script.match(/^run_import\(\) \{[^\n]*\n[\s\S]*?\n\}\n/m)?.[0] ?? "";
    mkdirSync(join(dir, "build/data"), { recursive: true });
    const r = spawnSync(
      "bash",
      [
        "-euc",
        `T="$1" MEM=11 STREET_GRAPH=0 IMPORT_NAME=x MOTIS_IMAGE=x
        docker() { [[ $1 != run ]] || echo started >&2; }
        ${body}${run}if run_import config.yml; then :; fi`,
        "_",
        dir,
      ],
      { encoding: "utf8" },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).not.toContain("started");
    expect(r.stderr).toContain("whole GB like 11g");
  });
});

describe("prepare_feeds", () => {
  const body = (name: string) =>
    script.match(new RegExp(`^${name}\\(\\) \\{[^\\n]*\\n[\\s\\S]*?\\n\\}\\n`, "m"))?.[0] ?? "";
  /** Feed "short" leaves out what "long" has. `stub`: what stands for the script and its helpers. */
  const prepare = (stub: string) => {
    mkdirSync(join(dir, "feeds"), { recursive: true });
    mkdirSync(join(dir, "scripts/data"), { recursive: true });
    writeFileSync(join(dir, "scripts/data/transit-prepare-feed.py"), "");
    const r = spawnSync(
      "bash",
      [
        "-euc",
        `T="$1" ROOT="$1" FIRST_DAY=2026-12-24 DAYS=60
        TRANSIT_FEEDS=("long|u" "short|u")
        TRANSIT_PREPARE=("short|--not-in|$T/feeds/long.gtfs.zip")
        disk_full() { return 1; }
        no_room() { exit 9; }
        ${body("prepare_feed")}${body("prepare_feeds")}${stub}
        prepare_feeds`,
        "_",
        dir,
      ],
      { encoding: "utf8" },
    );
    expect(r).toMatchObject({ status: 0 });
    return readFileSync(join(dir, "calls"), "utf8").trim().split("\n").sort();
  };
  const files = () => {
    mkdirSync(join(dir, "feeds"), { recursive: true });
    for (const id of ["long", "short"]) writeFileSync(join(dir, `feeds/${id}.gtfs.zip`), id);
  };

  it("prepares a feed again when the one it leaves trips out for is broken", () => {
    files();
    const calls = prepare(`
        prepare_feed() { echo "$1" >>"$T/calls"; [[ $1 != long || ! -e $T/feeds/long.gtfs.zip ]]; }
        feed_broken() { echo "broken $1" >>"$T/calls"; rm "$T/feeds/$1.gtfs.zip"; }`);
    expect(calls).toEqual(["broken long", "long", "short", "short"]);
  });

  it("prepares it once more when both are broken, not twice at a time", () => {
    files();
    const calls = prepare(`
        prepare_feed() { echo "$1" >>"$T/calls"; [[ -e $T/older ]]; }
        feed_broken() { [[ $1 != short ]] || touch "$T/older"; }`);
    expect(calls).toEqual(["long", "long", "short", "short"]);
  });

  it("goes on without both when neither has an older file", () => {
    files();
    const calls = prepare(`
        prepare_feed() { echo "$1" >>"$T/calls"; [[ -s $T/feeds/$1.gtfs.zip ]] || exit 7; return 1; }
        feed_broken() { echo "broken $1" >>"$T/calls"; rm "$T/feeds/$1.gtfs.zip"; }`);
    expect(calls).toEqual(["broken long", "broken short", "long", "short"]);
  });

  it("never takes a feed with options of its own from its zip as it is", () => {
    // (they may leave out what we have no licence for)
    files();
    const calls = prepare(`
        python3() { return 1; }
        seated_transfers() { return 1; }
        feed_broken() { echo "broken $1" >>"$T/calls"; rm "$T/feeds/$1.gtfs.zip"; }`);
    expect(calls).toEqual(["broken short"]);
  });

  it("makes the folder anew when the other file has changed", () => {
    files();
    const stub = `
        python3() { mkdir -p "$4"; echo "$3" | sed 's/.*feeds.//' >>"$T/calls"; }`;
    prepare(stub);
    expect(prepare(stub)).toEqual(["long.gtfs.zip", "short.gtfs.zip"]);
    writeFileSync(join(dir, "feeds/long.gtfs.zip"), "another one");
    expect(prepare(stub)).toEqual([
      "long.gtfs.zip",
      "long.gtfs.zip",
      "short.gtfs.zip",
      "short.gtfs.zip",
    ]);
  });

  it("keeps what it left out for the report, also of a folder it uses again", () => {
    files();
    const stub = `
        python3() {
          mkdir -p "$4"; echo x >>"$T/calls"
          [[ $3 != *short* ]] || echo "    2 of 9 calls left out, at 1 stops in a wrong place: A (1) 72 km from B, trip t"
          [[ $3 != *long* ]] || echo "    3 trips on 2026-12-11 left out, 5 in all nights, that also run in the service day before: lines N1"
        }`;
    const line =
      "- **short**: 2 of 9 calls left out, at 1 stops in a wrong place: A (1) 72 km from B, trip t\n";
    const nights =
      "- **long**: 3 trips on 2026-12-11 left out, 5 in all nights, that also run in the service day before: lines N1\n";
    for (const _ of [1, 2]) {
      expect(prepare(stub)).toHaveLength(2);
      expect(readFileSync(join(dir, "build/misplaced.md"), "utf8")).toBe(line);
      expect(readFileSync(join(dir, "build/one-night.md"), "utf8")).toBe(nights);
    }
  });
});

describe("build", () => {
  const build = script.match(/^build\(\) \{\n[\s\S]*?\n\}\n/m)?.[0] ?? "";
  /** Which feeds it goes back with when the import fails `fails` times without blaming one. */
  const goesBack = (fails: number, ...names: string[]) => {
    mkdirSync(join(dir, "feeds"), { recursive: true });
    for (const name of names) writeFileSync(join(dir, "feeds", name), "");
    return spawnSync(
      "bash",
      [
        "-euo",
        "pipefail",
        "-c",
        `T="$1" ROOT=x WALKS="$1/walks" WALKS_WANTED="$1/wanted" STREET_GRAPH=0 KILLED=0 n=0
        mkdir -p "$T/build"
        python3() { [[ \${!#} != imported ]] || { echo imported; exit 0; }; }
        prepare_feeds() { :; }; station_exits() { :; }; disk_full() { false; }; feed_that_failed() { :; }
        write_config() { echo "    a:" >"$1"; }
        run_import() { ((++n > ${fails})); }
        # (as transit-feeds.py does: today's file first, then the one of the last import)
        feed_broken() {
          for kept in alone prev; do
            [[ -e $T/feeds/$1.gtfs.zip.$kept ]] || continue
            echo "$1 $kept"; rm "$T/feeds/$1.gtfs.zip.$kept"; return
          done
        }
        ${build}build 2>&1`,
        "_",
        dir,
      ],
      { encoding: "utf8" },
    )
      .stdout.split("\n")
      .filter((line) => /^(\w+ (alone|prev)|imported|the import failed.*)$/.test(line));
  };

  it("goes back with the joined files first when the import fails and blames none", () => {
    const files = ["a.gtfs.zip", "a.gtfs.zip.alone", "b.gtfs.zip", "b.gtfs.zip.alone"];
    const prev = ["b.gtfs.zip.prev", "c.gtfs.zip", "c.gtfs.zip.prev"];
    expect(goesBack(1, ...files, ...prev)).toEqual(["a alone", "b alone", "imported"]);
    // (it wasn't the joining: every new file)
    expect(goesBack(1)).toEqual(["b prev", "c prev", "imported"]);
    expect(goesBack(9, ...files, ...prev)).toEqual([
      "a alone",
      "b alone",
      "b prev",
      "c prev",
      "the import failed, and not in a feed",
    ]);
  });
});

it("tells MOTIS whose copy of a trip in two files stays", () => {
  const run = script.match(/^run_import\(\) \{[^\n]*\n[\s\S]*?\n\}\n/m)?.[0] ?? "";
  mkdirSync(join(dir, "build/data"), { recursive: true });
  const { stdout } = spawnSync(
    "bash",
    [
      "-euc",
      `T="$1" MEM=none STREET_GRAPH=0 IMPORT_NAME=x MOTIS_IMAGE=x TRANSIT_KEEP=(de ch)
      memory_limit() { :; }
      docker() { [[ $1 != run ]] || { printf '%s|' "$@" >&3; exit 1; }; }
      exec 3>&1; ${run}run_import config.yml`,
      "_",
      dir,
    ],
    { encoding: "utf8" },
  );
  expect(stdout).toContain("|-e|NIGIRI_MERGE_KEEP=de ch|x|/motis|import|");
});

describe("feed_that_failed", () => {
  const failed = script.match(/^feed_that_failed\(\) \{\n[\s\S]*?\n\}\n/m)?.[0] ?? "";
  /** What it says for this log of MOTIS (none: the import wrote no log). */
  const blamed = (log?: string) => {
    const logs = join(dir, "build/data/logs");
    mkdirSync(logs, { recursive: true });
    if (log !== undefined) writeFileSync(join(logs, "tt.txt"), log);
    return execFileSync("bash", ["-c", `T="$1"; ${failed}feed_that_failed`, "_", dir], {
      encoding: "utf8",
    }).trim();
  };
  const t = "2026-12-23T13:02:27Z";
  const loads = (feed: string) => `${t} | [info][x] loading /transit/build/feeds/${feed}\n`;
  const done = `${t} | [info][gtfs parser] finished gtfs parser 9.603ms\n`;

  it("reads it from MOTIS' log", () => {
    expect(
      blamed(
        `${loads("de")}${done}${loads("fr-x-1")}${t} [VERIFY FAIL] failed to load /transit/build/feeds/fr-x-1: Mars/Phobos not found\n`,
      ),
    ).toBe("fr-x-1 failed to load /transit/build/feeds/fr-x-1: Mars/Phobos not found");
    expect(
      blamed(
        `${done}${t} [VERIFY FAIL] unable to open zip at /transit/feeds/dd.gtfs.zip, error=0\n`,
      ),
    ).toBe("dd unable to open zip at /transit/feeds/dd.gtfs.zip, error=0");
    // killed without a word: the feed it was reading
    expect(blamed(`${loads("de")}${done}${loads("nl")}`)).toBe("nl MOTIS crashed while loading it");
  });

  it("blames no feed when all were read, or without a log", () => {
    expect(blamed()).toBe("");
    expect(blamed(`${loads("de")}${done}${t} [VERIFY FAIL] out of location ids\n`)).toBe("");
  });
});
