// scripts/data/import-transit.sh: which feeds must not be imported from their zip, and the
// import container's memory limit.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
});
