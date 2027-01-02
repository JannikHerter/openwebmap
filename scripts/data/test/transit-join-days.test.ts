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

  it("gives no trip an id that a later file has for another one", () => {
    const [d28, d29] = ["20261228", "20261229"];
    const a = put(d28, d28, base(d28, d28, "5,1,x,p\n", ride("x", "08")));
    const b = base(d29, d29, "5,1,x,p\n5,1,x~2,p\n", ride("x", "10") + ride("x~2", "11"));
    expect(run(a, put(d29, d29, b)).code).toBe(0);
    expect(days()).toEqual({ [d28]: ["x 08:00"], [d29]: ["x~2 11:00", "x~3 10:00"] });
  });

  it("reads values with blanks around them like the import does", () => {
    const [d28, d29] = ["20261228", "20261229"];
    const a = base(d28, d28, "5,1,x,p\n", ride("x", "08"));
    a["calendar.txt"] = a["calendar.txt"]?.replace("1,1,1,", "1, 1 ,1 ,") ?? "";
    a["calendar_dates.txt"] += `1,${d28},1 \n`;
    const b = base(d29, d29, "5,1,x,p\n", ride("x", "12"));
    b["stop_times.txt"] = b["stop_times.txt"]?.replaceAll(":00,", ":00 ,") ?? "";
    expect(run(put(d28, d28, a), put(d29, d29, b)).code).toBe(0);
    expect(days()).toEqual({ [d28]: ["x 08:00"], [d29]: ["x~2 12:00"] });
  });

  it("keeps the trips of the night in which the first file begins", () => {
    const [d27, d28, d29] = ["20261227", "20261228", "20261229"];
    const a = base(d28, d28, "5,1,x,p\n5,n,night,p\n", ride("x", "08") + ride("night", "29"));
    a["calendar_dates.txt"] += `n,${d27},1\n`;
    // (of the later one's night before nothing: the first file has that day)
    const b = base(d28, d29, "5,1,y,p\n", ride("y", "09"));
    const want = { [d27]: ["night 29:00"], [d28]: ["x 08:00"], [d29]: ["y 09:00"] };
    expect(run(put(d28, d28, a), put(d29, d29, b)).code).toBe(0);
    expect(days()).toEqual(want);
    // (also when the other one is for the day before, too)
    const long = base(d27, d29, "5,1,y,p\n", ride("y", "09"));
    expect(run(put(d28, d28, a), put(d27, d29, long)).code).toBe(0);
    expect(days()).toEqual(want);
  });

  it("leaves a day that no name has to the file before it", () => {
    const [d27, d28, d29, d30, d31] = ["20261227", "20261228", "20261229", "20261230", "20261231"];
    const a = put(d27, d28, base(d27, d30, "5,1,x,p\n", ride("x", "08")));
    const b = put(d30, d30, base(d30, d31, "5,1,y,p\n", ride("y", "09")));
    expect(run(a, b).code).toBe(0);
    const [x, y] = [["x 08:00"], ["y 09:00"]];
    expect(days()).toEqual({ [d27]: x, [d28]: x, [d29]: x, [d30]: y, [d31]: y });
  });

  it("lets no file take a day over on which it has no trips", () => {
    const [d28, d29, d30, d31] = ["20261228", "20261229", "20261230", "20261231"];
    const a = put(d28, d30, base(d28, d30, "5,1,x,p\n", ride("x", "08")));
    // named from the 29th, but it begins on the 30th
    const late = run(a, put(d29, d30, base(d30, d30, "5,1,y,p\n", ride("y", "09"))));
    expect(late.code).toBe(1);
    expect(late.out).toContain("no trips on 2026-12-29, a day that another file has too");
    // (a service without a trip is none)
    const empty = base(d30, d30, "5,1,y,p\n", ride("y", "09"));
    empty["calendar.txt"] += `2,1,1,1,1,1,1,1,${d29},${d30}\n`;
    expect(run(a, put(d29, d30, empty)).out).toContain("no trips on 2026-12-29");
    // a day that only this one has takes nothing away
    expect(run(a, put(d30, d31, base(d30, d30, "5,1,y,p\n", ride("y", "09")))).code).toBe(0);
    expect(days()).toEqual({ [d28]: ["x 08:00"], [d29]: ["x 08:00"], [d30]: ["y 09:00"] });
  });

  it("takes a name that says decades without the days of decades", () => {
    const trips = Array.from({ length: 1000 }, (_, i) => `t${i}`);
    const a = put(
      "20261228",
      "20261228",
      base("20261228", "20261228", "5,1,x,p\n", ride("x", "08")),
    );
    const far = base(
      "20261229",
      "20991231",
      trips.map((t) => `5,1,${t},p\n`).join(""),
      trips.map((t) => ride(t, "09")).join(""),
    );
    expect(run(a, put("20261229", "20991231", far)).out).toContain("1001 trips");
    expect(new Set(table("trips.txt").map((t) => t.service_id)).size).toBe(2);
  });

  it("refuses files that don't fit together or aren't whole", () => {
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
    // (an empty field is no other value than none)
    const same = base("20261229", "20261229", "5,1,x,p\n", ride("x", "08"));
    same["routes.txt"] = "route_id,agency_id,route_short_name,route_type,route_color\n5,A,5,0,\n";
    expect(run(a, put("20261229", "20261229", same)).code).toBe(0);
    for (const [change, why] of [
      [swap("routes.txt", "5,A,5,", "5,A,6,"), "route_id 5 is another one"],
      [swap("stops.txt", "52.41", "52.42"), "stop_id s2 is another one"],
      [(t: Tables) => (t["frequencies.txt"] = "trip_id\n"), "doesn't know: frequencies.txt"],
      [swap("calendar.txt", "20261229", "soon"), "soon"],
      [swap("calendar.txt", "20261229,20261229", "20270101,20270101"), "none of its trips runs"],
      [swap("stop_times.txt", "08:00:00", "xx:00:00"), "a stop or time that is none"],
      [swap("stop_times.txt", ",s1,", ",s9,"), "a stop or time that is none"],
      [swap("stop_times.txt", ride("x", "08"), ""), "trip x has no first or last stop"],
      [swap("trips.txt", "5,1,x,p\n", "5,1,x,p\n5,1,x,\n"), "trip_id x is there twice"],
      [swap("stop_times.txt", "s2,", "s2\u00a0,"), "an id with blanks around it in stop_times.txt"],
      [swap("trips.txt", "5,1,x,p\n", "6,1,x,p\n"), "trip x has no line"],
      // (a list of trips that was cut off)
      [
        (t: Tables) => (t["stop_times.txt"] += ride("gone", "09")),
        "times of a trip that isn't there: gone",
      ],
      [swap("trips.txt", "5,1,x,p\n", "5,1,x,p\n5,9,y,p\n"), "trip y has no days"],
      [
        swap("trips.txt", "5,1,x,p\n", "5,1,x,p\n5,1, x ,\n"),
        "an id with blanks around it in trips.txt: ' x '",
      ],
      // (two services, of which only the second doesn't run on the 29th)
      [
        (t: Tables) => {
          t["calendar.txt"] += `1 ,1,1,1,1,1,1,1,20261229,20261229\n`;
          t["calendar_dates.txt"] += "1 ,20261229,2\n";
        },
        "an id with blanks around it in calendar.txt: '1 '",
      ],
      [swap("stop_times.txt", "x,08:10:00,08:10:00,s2,1\n", ""), "trip x has no first or last"],
      [swap("stop_times.txt", "08:10:00,08:10:00", ","), "trip x has no first or last stop"],
      [
        (t: Tables) => {
          t["TRIPS.TXT"] = t["trips.txt"] ?? "";
          delete t["trips.txt"];
        },
        "doesn't know: TRIPS.TXT",
      ],
      [
        (t: Tables) => {
          for (const name of Object.keys(t)) delete t[name];
          t.README = "";
        },
        "no complete timetable: agency.txt",
      ],
    ] as const) {
      const r = next(change);
      expect(r.code, why).toBe(1);
      expect(r.out).toContain(why);
    }
  });
});
