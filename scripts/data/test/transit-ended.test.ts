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
  /** Where one can only get off. */
  terminus?: string;
  /** One can only get on, everywhere. */
  boarding?: boolean;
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
          times.push(
            `t${i}-${j}-${n},8:0${k}:00,8:0${k}:00,${stop},${k},${stop === line.terminus ? 1 : 0},${line.boarding ? 1 : 0}`,
          );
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
    "stop_times.txt": table(
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type",
      times,
    ),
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
    arrivals: r.arrivals,
    at: new Date(Number(r.at) * 1000).toISOString(),
  }));
}
const days = (rows: ReturnType<typeof told>) => rows.map((r) => `${r.stop} ${r.day}`);
const YEAR: Line["runs"][number] = [DAILY, "20260901", "20261231"];

test("a city's file ends with the year: every stop, from the morning after", () => {
  const file = feed([{ stops: ["a", "b"], runs: [YEAR], type: 0 }]);
  // (4 is a tram; the night's last trips leave after midnight)
  const both = {
    day: "2027-01-01",
    departures: 40,
    kinds: 4,
    arrivals: 1,
    at: "2027-01-01T02:00:00.000Z",
  };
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

test("a file that has only a few trips of the days that are over", () => {
  const file = feed([
    { stops: ["a", "b"], runs: [[DAILY, "20261230", "20270112"]], trips: 100 },
    { stops: ["event"], runs: [[DAILY, "20261212", "20271211"]], trips: 5 },
  ]);
  expect(days(told(file, ["a", "b", "event"]))).toEqual(["a 2027-01-13", "b 2027-01-13"]);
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
    // (its trams, its metro)
    "both 2026-12-28",
    "both 2027-01-01",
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

test("a file's last weekend without trips is a weekend like those before", () => {
  // Friday 1 January is a day without a timetable, Saturday 2 January isn't
  const until = (day: string) =>
    told(feed([{ stops: ["a", "b"], runs: [[WEEKDAYS, "20260901", day]] }]), ["a", "b"]);
  expect(days(until("20261231"))).toEqual(["a 2027-01-01", "b 2027-01-01"]);
  expect(days(until("20270103"))).toEqual(["a 2027-01-04", "b 2027-01-04"]);
  expect(days(until("20270101"))).toEqual(["a 2027-01-04", "b 2027-01-04"]);
  // … in a file from this week too, whose calendar has the weekend
  const short = feed([{ stops: ["a", "b"], runs: [[WEEKDAYS, "20261228", "20270103"]] }]);
  expect(days(told(short, ["a", "b"]))).toEqual(["a 2027-01-04", "b 2027-01-04"]);
});

test("one busy Sunday before Christmas doesn't make a Sunday timetable", () => {
  const week: Line["runs"][number] = ["1,1,1,1,1,1,0", "20260901", "20270103"];
  const extra: Line["runs"][number] = [DAILY, "20261220", "20261220"];
  const shops: Line = { stops: ["shop"], runs: [week, extra] };
  expect(days(told(feed([shops]), ["shop"]))).toEqual(["shop 2027-01-04"]);
  const daily: Line = { stops: ["a"], runs: [[DAILY, "20260901", "20270103"]] };
  expect(days(told(feed([daily, shops]), ["a", "shop"]))).toEqual([
    "a 2027-01-04",
    "shop 2027-01-04",
  ]);
});

test("after a first step, the lines that are left are compared with themselves", () => {
  const trams: Line = { stops: ["tram"], runs: [[DAILY, "20260901", "20261227"]], trips: 100 };
  const weekdays: Line = {
    stops: ["bus"],
    runs: [[WEEKDAYS, "20260901", "20270103"]],
    trips: 20,
  };
  expect(days(told(feed([trams, weekdays]), ["tram", "bus"]))).toEqual([
    "tram 2026-12-28",
    "bus 2027-01-04",
  ]);
  const daily: Line = { ...weekdays, runs: [YEAR] };
  const closed: Line = { stops: ["closed"], runs: [[DAILY, "20260901", "20261228"]], trips: 5 };
  expect(days(told(feed([trams, daily, closed]), ["tram", "bus", "closed"]))).toEqual([
    "tram 2026-12-28",
    "bus 2027-01-01",
  ]);
});

test("a stop that closed some days before the file ends is closed", () => {
  const rest: Line = { stops: ["a", "b"], runs: [YEAR] };
  const closed: Line = { stops: ["closed"], runs: [[DAILY, "20260901", "20261225"]], trips: 5 };
  // … also in a file that is only two weeks old
  const fresh = feed([
    { ...rest, runs: [[DAILY, "20261218", "20261231"]] },
    { ...closed, runs: [[DAILY, "20261218", "20261226"]] },
  ]);
  expect(days(told(fresh, ["a", "b", "closed"]))).toEqual(["a 2027-01-01", "b 2027-01-01"]);
  // … but one that has no trips on holidays, when the others have few, isn't
  const holidays: Line = {
    stops: ["office"],
    runs: [[WEEKDAYS, "20260901", "20261224"]],
    trips: 5,
  };
  expect(days(told(feed([rest, closed]), ["a", "b", "closed"]))).toEqual([
    "a 2027-01-01",
    "b 2027-01-01",
  ]);
  const christmas = feed([
    { ...rest, runs: [[DAILY, "20260901", "20261224"]] },
    { ...rest, runs: [[DAILY, "20261225", "20261227"]], trips: 15 },
    holidays,
  ]);
  expect(days(told(christmas, ["a", "b", "office"]))).toContain("office 2026-12-28");
});

test("each kind of vehicle for itself, and no departures where one can only get off", () => {
  const file = feed([
    { stops: ["both", "end"], runs: [YEAR], trips: 100, terminus: "end" },
    { stops: ["both"], runs: [[DAILY, "20260901", "20270630"]], trips: 20, type: 2 },
  ]);
  // (403 and 404 are suburban trains to MOTIS, 1 is a train)
  const suburban = feed([{ stops: ["s"], runs: [YEAR], type: 403 }]);
  expect(told(suburban, ["s"])).toMatchObject([{ kinds: 1 }]);
  // (8 is a bus)
  expect(told(file, ["both", "end"])).toMatchObject([
    { stop: "both", departures: 100, kinds: 8, arrivals: 1 },
  ]);
  // Buses end that nobody arrives with. Those that people arrive with go on.
  const start = feed([
    { stops: ["start"], runs: [YEAR], trips: 100, boarding: true },
    { stops: ["start"], runs: [[DAILY, "20260901", "20270630"]], trips: 20 },
  ]);
  expect(told(start, ["start"])).toMatchObject([{ departures: 120, arrivals: 0 }]);
});

test("a line or an operator that another feed has doesn't count, and a file that can't be read stops nothing", () => {
  const file = feed([
    { stops: ["a"], runs: [YEAR], agency: "B" },
    { stops: ["b"], runs: [[DAILY, "20260901", "20270630"]] },
  ]);
  const lines = "it-x|--drop-agency|Coaches\nit-x|--same-trips|merge\n";
  expect(told(file, ["a", "b"], undefined, lines)).toEqual([]);
  expect(told(file, ["a", "b"], undefined, "it-x|--drop-line|0@Coaches\n")).toEqual([]);
  expect(told(Buffer.from("<html>"), [])).toEqual([]);
});
