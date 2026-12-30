// scripts/data/transit-ended.py: which stops lose their timetable, and which only have no service.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
import { gtfs, SCRIPTS } from "./transit-fixture.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "transit-ended-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const DAILY = "1,1,1,1,1,1,1";
const WEEKDAYS = "1,1,1,1,1,0,0";

interface Line {
  /** Its stops, by name: each is a stop of its own. */
  stops: string[];
  /** "1,1,1,1,1,1,1", from, to (YYYYMMDD), for each timetable it has. */
  runs: [week: string, from: string, to: string][];
  /** Trips a day. */
  trips?: number;
  type?: number;
  agency?: string;
}

/** A file with these lines. `off`: days (YYYYMMDD) on which nothing runs. */
function feed(lines: Line[], off: string[] = []): Buffer {
  const stops = [...new Set(lines.flatMap((l) => l.stops))];
  const routes: string[] = [];
  const calendar: string[] = [];
  const dates: string[] = [];
  const trips: string[] = [];
  const times: string[] = [];
  for (const [i, line] of lines.entries()) {
    routes.push(`r${i},${line.agency ?? "A"},${i},${line.type ?? 3}`);
    for (const [j, run] of line.runs.entries()) {
      calendar.push(`s${i}-${j},${run.join(",")}`);
      dates.push(...off.map((day) => `s${i}-${j},${day},2`));
      for (let n = 0; n < (line.trips ?? 40); n++) {
        trips.push(`r${i},s${i}-${j},t${i}-${j}-${n}`);
        for (const [k, stop] of line.stops.entries())
          times.push(`t${i}-${j}-${n},8:0${k}:00,8:0${k}:00,${stop},${k}`);
      }
    }
  }
  const table = (head: string, rows: string[]) => `${[head, ...rows].join("\n")}\n`;
  return gtfs(1, undefined, undefined, {
    "agency.txt": table("agency_id,agency_name,agency_url,agency_timezone", [
      "A,City,https://a,Europe/Rome",
      "B,Coaches,https://b,Europe/Rome",
    ]),
    "stops.txt": table(
      "stop_id,stop_name,stop_lat,stop_lon",
      stops.map((s, i) => `${s},${s},45.${i + 10},9.1`),
    ),
    "routes.txt": table("route_id,agency_id,route_short_name,route_type", routes),
    "calendar.txt": table(
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date",
      calendar,
    ),
    "calendar_dates.txt": table("service_id,date,exception_type", dates),
    "trips.txt": table("route_id,service_id,trip_id", trips),
    "stop_times.txt": table("trip_id,arrival_time,departure_time,stop_id,stop_sequence", times),
  });
}

/** The stops the import on that day tells about: "stop from day". (The stops' positions name them.) */
function told(file: Buffer, names: string[], today = "2026-12-30", options = "") {
  writeFileSync(join(dir, "it-x.gtfs.zip"), file);
  const out = join(dir, "ended.sqlite");
  const script = join(SCRIPTS, "transit-ended.py");
  execFileSync("python3", ["-I", script, dir, out, today, "60", "it-x", "it-missing"], {
    input: options,
  });
  const db = new DatabaseSync(out, { readOnly: true });
  const rows = db
    .prepare("SELECT * FROM stops JOIN ends ON ends.id = stops.ended ORDER BY lat")
    .all();
  db.close();
  return rows.map((r) => ({
    stop: names[Math.round((Number(r.lat) - 45.1) * 100)],
    day: r.day,
    departures: r.departures,
    kinds: r.kinds,
    at: new Date(Number(r.at) * 1000).toISOString(),
  }));
}
const days = (rows: ReturnType<typeof told>) => rows.map((r) => `${r.stop} ${r.day}`);
const YEAR: Line["runs"][number] = [DAILY, "20260901", "20261231"];

test("a city's file ends with the year: every stop, from the morning after", () => {
  const file = feed([{ stops: ["a", "b"], runs: [YEAR], type: 0 }]);
  // (4 is a tram; the night's last trips leave after midnight)
  const both = { day: "2027-01-01", departures: 40, kinds: 4, at: "2027-01-01T02:00:00.000Z" };
  expect(told(file, ["a", "b"])).toEqual([
    { stop: "a", ...both },
    { stop: "b", ...both },
  ]);
  // still so weeks later, but not for ever, and not before the import has those days
  expect(told(file, ["a", "b"], "2027-02-01")).toHaveLength(2);
  expect(told(file, ["a", "b"], "2027-06-01")).toEqual([]);
  expect(told(file, ["a", "b"], "2026-10-01")).toEqual([]);
});

test("a new file, or one that begins only today, is all it takes to know better", () => {
  const next: Line["runs"][number] = [DAILY, "20270101", "20270630"];
  expect(told(feed([{ stops: ["a", "b"], runs: [YEAR, next] }]), ["a", "b"])).toEqual([]);
  // two days are enough to say that there were departures
  const short = feed([{ stops: ["a", "b"], runs: [[DAILY, "20261230", "20261231"]] }]);
  expect(days(told(short, ["a", "b"]))).toEqual(["a 2027-01-01", "b 2027-01-01"]);
});

test("a file that ends in steps: each stop from the day it is left without a timetable", () => {
  // Milan's trams end three days before the metro, whose stops would be forgotten otherwise
  const file = feed([
    { stops: ["tram", "both"], runs: [[DAILY, "20260901", "20261227"]], trips: 100 },
    { stops: ["metro", "both"], runs: [YEAR], trips: 20, type: 1 },
  ]);
  const names = ["tram", "both", "metro"];
  expect(days(told(file, names))).toEqual([
    "tram 2026-12-28",
    "both 2026-12-28",
    "metro 2027-01-01",
  ]);
});

test("a file that runs on without the city's buses: their stops, not the station", () => {
  const bus: Line = { stops: ["a", "station"], runs: [YEAR], trips: 100 };
  const train: Line = {
    stops: ["station", "z"],
    runs: [[DAILY, "20260901", "20271231"]],
    trips: 20,
    type: 2,
  };
  const names = ["a", "station", "z"];
  // the station has lost most of its departures too
  expect(days(told(feed([bus, train]), names))).toEqual(["a 2027-01-01", "station 2027-01-01"]);
  // half of a file's trips can well be a holiday's timetable
  expect(told(feed([{ ...bus, trips: 25 }, train]), names)).toEqual([]);
});

test("the days go on in the file, but nothing runs on them", () => {
  const off = Array.from({ length: 7 }, (_, i) => `2027010${i + 1}`);
  const file = feed([{ stops: ["a", "b"], runs: [[DAILY, "20260901", "20270107"]] }], off);
  expect(days(told(file, ["a", "b"]))).toEqual(["a 2027-01-01", "b 2027-01-01"]);
});

test("a break after which the trips come back is none", () => {
  const spring: Line["runs"][number] = [DAILY, "20270601", "20270930"];
  // a ferry in winter, school holidays
  expect(told(feed([{ stops: ["a", "b"], runs: [YEAR, spring] }]), ["a", "b"])).toEqual([]);
  const school: Line["runs"][number] = [WEEKDAYS, "20260901", "20261218"];
  const january: Line["runs"][number] = [WEEKDAYS, "20270104", "20270702"];
  expect(told(feed([{ stops: ["a", "b"], runs: [school, january] }]), ["a", "b"])).toEqual([]);
});

test("in a file that ends, only the stops that had departures all the time", () => {
  const summer = "20270702";
  const file = feed([
    { stops: ["a", "b"], runs: [[DAILY, "20260901", summer]] },
    { stops: ["b", "weekdays"], runs: [[WEEKDAYS, "20260901", summer]] },
    {
      stops: ["school"],
      runs: [
        [WEEKDAYS, "20260901", "20261218"],
        [WEEKDAYS, "20270104", summer],
      ],
    },
    { stops: ["closed"], runs: [[DAILY, "20260901", "20270620"]] },
  ]);
  const names = ["a", "b", "weekdays", "school", "closed"];
  expect(days(told(file, names, "2027-06-30"))).toEqual([
    "a 2027-07-03",
    "b 2027-07-03",
    "weekdays 2027-07-03",
  ]);
});

test("the last Sunday is a Sunday, not the end", () => {
  // 3 January 2027 is one
  const file = feed([
    { stops: ["a", "b"], runs: [["1,1,1,1,1,1,0", "20261101", "20270103"]], trips: 100 },
    { stops: ["a", "b"], runs: [["0,0,0,0,0,0,1", "20261101", "20270103"]], trips: 10 },
  ]);
  expect(days(told(file, ["a", "b"]))).toEqual(["a 2027-01-04", "b 2027-01-04"]);
});

test("an operator that another feed has doesn't count, and a file that can't be read stops nothing", () => {
  const file = feed([
    { stops: ["a"], runs: [YEAR], agency: "B" },
    { stops: ["b"], runs: [[DAILY, "20260901", "20270630"]] },
  ]);
  const lines = "it-x|--drop-agency|Coaches\nit-x|--same-trips|merge\n";
  expect(told(file, ["a", "b"], undefined, lines)).toEqual([]);
  expect(told(Buffer.from("<html>"), [])).toEqual([]);
});
