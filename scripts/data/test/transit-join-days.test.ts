// scripts/data/transit-join-days.py: GTFS files that follow each other as one, each for its own days.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../transit-join-days.py");
type Tables = Record<string, string>;
let dir: string;

const python = (code: string, args: string[], input = "") =>
  execFileSync("python3", ["-I", "-c", code, ...args], { input }).toString();

/** A file whose name says from–to, in the test's folder. */
function put(from: string, to: string, tables: Tables, written = "2026-12-20") {
  const path = join(dir, `${from}_${to}.zip`);
  python(
    "import json, sys, zipfile\n" +
      "with zipfile.ZipFile(sys.argv[1], 'w') as z:\n" +
      "    for n, t in json.load(sys.stdin).items():\n" +
      "        z.writestr(zipfile.ZipInfo(n, (*map(int, sys.argv[2].split('-')), 0, 0, 0)), t)",
    [path, written],
    JSON.stringify(tables),
  );
  return `${path}:${from}:${to}`;
}

const WEEK = "monday,tuesday,wednesday,thursday,friday,saturday,sunday";
const base = (from: string, to: string, trips: string, times: string): Tables => ({
  "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\nA,A,https://a,Europe/Warsaw\n",
  "stops.txt": "stop_id,stop_name,stop_lat,stop_lon\ns1,One,52.4,16.9\ns2,Two,52.41,16.9\n",
  "routes.txt": `route_id,agency_id,route_short_name,route_desc,route_type\n5,A,5,ways of ${from},0\n`,
  "calendar.txt": `service_id,${WEEK},start_date,end_date\n1,1,1,1,1,1,1,1,${from},${to}\n`,
  "calendar_dates.txt": "service_id,date,exception_type\n",
  "trips.txt": `route_id,service_id,trip_id,shape_id\n${trips}`,
  "stop_times.txt": `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${times}`,
  "shapes.txt":
    "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\np,52.4,16.9,0\np,52.41,16.9,1\n",
  "feed_info.txt": `feed_publisher_name,feed_start_date,feed_end_date\nA,${from},${to}\n`,
});
const ride = (id: string, hour: string) =>
  `${id},${hour}:00:00,${hour}:00:00,s1,0\n${id},${hour}:10:00,${hour}:10:00,s2,1\n`;

const run = (...files: string[]) => {
  const r = spawnSync("python3", ["-I", SCRIPT, join(dir, "out.zip"), ...files], {
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout + r.stderr };
};
const table = (name: string): Record<string, string>[] =>
  JSON.parse(
    python(
      "import csv, io, json, sys, zipfile\n" +
        "z = zipfile.ZipFile(sys.argv[1])\n" +
        "print(json.dumps(list(csv.DictReader(io.TextIOWrapper(z.open(sys.argv[2]), 'utf-8')))))",
      [join(dir, "out.zip"), name],
    ),
  );
/** Each day's trips: "id first departure". */
function days() {
  const at = Object.fromEntries(
    table("stop_times.txt")
      .filter((s) => s.stop_sequence === "0")
      .map((s) => [s.trip_id, s.departure_time?.slice(0, 5)]),
  );
  const found: Record<string, string[]> = {};
  for (const { service_id, date = "" } of table("calendar_dates.txt")) {
    found[date] ??= [];
    for (const t of table("trips.txt"))
      if (t.service_id === service_id) found[date].push(`${t.trip_id} ${at[t.trip_id ?? ""]}`);
    found[date].sort();
  }
  return found;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-join-days-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("transit-join-days.py", { timeout: 60_000 }, () => {
  it("runs each file's trips on its own days, and a trip of both once under its id", () => {
    const a = put(
      "20261227",
      "20261229",
      base("20261227", "20261229", "5,1,x,p\n5,1,old,p\n", ride("x", "08") + ride("old", "09")),
    );
    const b = put(
      "20261230",
      "20261231",
      base("20261230", "20261231", "5,1,x,p\n5,1,new,p\n", ride("x", "08") + ride("new", "10")),
      "2026-12-28",
    );
    const { code, out } = run(a, b);
    expect(code, out).toBe(0);
    expect(out).toContain("2 files joined: 3 trips, 0 of them under an id of ours");
    const [first, next] = [
      ["old 09:00", "x 08:00"],
      ["new 10:00", "x 08:00"],
    ];
    expect(days()).toEqual({
      "20261227": first,
      "20261228": first,
      "20261229": first,
      "20261230": next,
      "20261231": next,
    });
    // what both have is there once, as the first file says it
    expect(table("stops.txt")).toHaveLength(2);
    expect(table("shapes.txt")).toHaveLength(2);
    expect(table("stop_times.txt")).toHaveLength(6);
    expect(table("routes.txt").map((r) => r.route_desc)).toEqual(["ways of 20261227"]);
    // the same files give the same zip, dated like the newest table
    const zip = readFileSync(join(dir, "out.zip"));
    run(a, b);
    expect(readFileSync(join(dir, "out.zip")).equals(zip)).toBe(true);
    expect(
      python(
        "import sys, zipfile\nprint({i.date_time[:3] for i in zipfile.ZipFile(sys.argv[1]).infolist()})",
        [join(dir, "out.zip")],
      ).trim(),
    ).toBe("{(2026, 12, 28)}");
  });

  it("gives a day to the file that starts last, also between two parts of another one", () => {
    const long = put(
      "20261215",
      "20261223",
      base("20261215", "20261223", "5,1,x,p\n", ride("x", "08")),
    );
    const holidays = put(
      "20261221",
      "20261222",
      base("20261221", "20261222", "5,1,y,p\n", ride("y", "09")),
    );
    expect(run(holidays, long).code).toBe(0);
    const found = days();
    expect(found["20261220"]).toEqual(["x 08:00"]);
    expect(found["20261221"]).toEqual(["y 09:00"]);
    expect(found["20261222"]).toEqual(["y 09:00"]);
    expect(found["20261223"]).toEqual(["x 08:00"]);
  });

  it("never mixes two trips that share an id, nor their ways", () => {
    const a = put(
      "20261228",
      "20261228",
      base("20261228", "20261228", "5,1,x,p\n", ride("x", "08")),
    );
    const other = base(
      "20261229",
      "20261229",
      "5,1,x,p\n5,1,y,p\n",
      ride("x", "12") + ride("y", "13"),
    );
    other["shapes.txt"] = other["shapes.txt"]?.replace("52.41", "52.42") ?? "";
    expect(run(a, put("20261229", "20261229", other)).out).toContain(
      "1 of them under an id of ours",
    );
    expect(days()).toEqual({ "20261228": ["x 08:00"], "20261229": ["x~2 12:00", "y 13:00"] });
    expect(table("trips.txt").map((t) => [t.trip_id, t.shape_id])).toEqual([
      ["x", "p"],
      ["x~2", "p~2"],
      ["y", "p~2"],
    ]);
    expect(table("shapes.txt").map((s) => `${s.shape_id} ${s.shape_pt_lat}`)).toEqual([
      "p 52.4",
      "p 52.41",
      "p~2 52.4",
      "p~2 52.42",
    ]);
  });

  it("refuses files that don't fit together", () => {
    const a = put(
      "20261228",
      "20261228",
      base("20261228", "20261228", "5,1,x,p\n", ride("x", "08")),
    );
    const next = (change: (t: Tables) => void) => {
      const t = base("20261229", "20261229", "5,1,x,p\n", ride("x", "08"));
      change(t);
      return run(a, put("20261229", "20261229", t));
    };
    const swap = (name: string, from: string, to: string) => (t: Tables) => {
      t[name] = t[name]?.replace(from, to) ?? "";
    };
    expect(next(() => {}).code).toBe(0);
    for (const [change, why] of [
      [swap("routes.txt", "5,A,5,", "5,A,6,"), "route_id 5 is another one"],
      [swap("stops.txt", "52.41", "52.42"), "stop_id s2 is another one"],
      [(t: Tables) => (t["frequencies.txt"] = "trip_id\n"), "doesn't know: frequencies.txt"],
      [swap("calendar.txt", "20261229", "soon"), "soon"],
    ] as const) {
      const r = next(change);
      expect(r.code, why).toBe(1);
      expect(r.out).toContain(why);
    }
  });
});
