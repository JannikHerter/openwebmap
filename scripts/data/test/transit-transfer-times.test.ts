// scripts/data/transit-transfer-times.py: a publisher's transfers.txt with the times to change that our
// timetable uses. The cases are those of our patch's own test (nigiri-transfers.patch): the rule is the same.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../transit-transfer-times.py");
const HEAD =
  "from_stop_id,to_stop_id,transfer_type,min_transfer_time,from_trip_id,to_trip_id,from_route_id";
// (A, B, C and D are 21 to 43 m apart from N; F is 900 m away, 10 minutes)
const STOPS = `stop_id,stop_lat,stop_lon,parent_station
N,48.8600,2.3470,
A,48.8602,2.3470,
B,48.8598,2.3470,
C,48.8600,2.3474,P
P,48.8600,2.3474,
D,48.8600,2.3466,
F,48.8681,2.3470,
`;

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-transfer-times-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The rows of the new transfers.txt for these. */
function adjusted(...rows: string[]): string[] {
  const zip = join(dir, "feed.gtfs.zip");
  const out = join(dir, "out.txt");
  execFileSync("python3", [
    "-I",
    "-c",
    "import sys, zipfile\n" +
      "with zipfile.ZipFile(sys.argv[1], 'w') as z:\n" +
      "    z.writestr('stops.txt', sys.argv[2]); z.writestr('transfers.txt', sys.argv[3])",
    zip,
    STOPS,
    `${[HEAD, ...rows].join("\n")}\n`,
  ]);
  execFileSync("python3", ["-I", SCRIPT, zip, out]);
  const [head, ...lines] = readFileSync(out, "utf8").trimEnd().split("\n");
  expect(head).toBe(HEAD);
  return lines;
}

it("rounds a time up to whole minutes", () => {
  expect(adjusted("A,B,2,468,,,", "A,C,2,1500,,,", "A,A,2,30,,,")).toEqual([
    "A,B,2,480,,,",
    "A,C,2,1500,,,",
    "A,A,2,60,,,",
  ]);
});

it("takes longer where a stop or the walk needs longer", () => {
  expect(adjusted("A,N,2,60,,,", "N,N,2,200,,,", "B,N,2,60,,,", "A,F,2,120,,,")).toEqual([
    "A,N,2,180,,,", // (N's own time counts in whole minutes here, as in MOTIS)
    "N,N,2,240,,,",
    "B,N,2,180,,,",
    "A,F,2,540,,,",
  ]);
  expect(adjusted("A,D,2,60,,,")).toEqual(["A,D,2,120,,,"]); // (no time of their own: 2 minutes)
});

it("keeps a shorter change that the file allows certain trips or lines", () => {
  expect(
    adjusted(
      "C,A,2,600,,,",
      "C,A,2,250,,,R",
      "D,A,2,600,,,",
      "D,A,1,,T1,T2,",
      "C,B,2,600,,,",
      "P,B,2,250,T1,T2,",
      "B,C,2,600,,,",
      "B,C,2,900,T1,T2,",
    ),
  ).toEqual([
    "C,A,2,300,,,",
    "C,A,2,250,,,R",
    "D,A,2,120,,,",
    "D,A,1,,T1,T2,",
    "C,B,2,300,,,",
    "P,B,2,250,T1,T2,",
    "B,C,2,600,,,",
    "B,C,2,900,T1,T2,",
  ]);
});

it("leaves rows without a time as they are", () => {
  const rows = ["A,B,0,,,,", "B,A,2,0,,,", "A,C,3,,,,", "A,D,4,,T1,T2,"];
  expect(adjusted(...rows)).toEqual(rows);
});
