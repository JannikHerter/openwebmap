// scripts/data/transit-prepare-feed.py: unpacks a GTFS zip into a folder for the MOTIS import,
// keeps only the trips that run in the imported days, classes long-distance trains.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../transit-prepare-feed.py");

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-prepare-feed-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A zip of these files (written with python's zipfile, like the feeds are read). */
function feed(files: Record<string, string | Buffer>, id = "feed"): string {
  const src = join(dir, id);
  mkdirSync(src);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(src, name), text);
  const zip = join(dir, `${id}.gtfs.zip`);
  execFileSync("python3", [
    "-I",
    "-c",
    "import os, sys, zipfile\n" +
      "with zipfile.ZipFile(sys.argv[2], 'w', zipfile.ZIP_DEFLATED) as z:\n" +
      "    for f in sorted(os.listdir(sys.argv[1])): z.write(os.path.join(sys.argv[1], f), f)",
    src,
    zip,
  ]);
  return zip;
}

const run = (zip: string, ...args: string[]) =>
  execFileSync("python3", ["-I", SCRIPT, zip, join(dir, "out"), ...args], { encoding: "utf8" });
const out = (name: string) => readFileSync(join(dir, "out", name), "utf8");

// window: 2026-12-10 + 10 days (kept: 2026-12-03 … 2026-12-27 with the 7-day margin)
const FILES = {
  "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\nA,A,https://a,Europe/Berlin\n",
  "routes.txt":
    "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
    "r1,A,ICE,,2\nr2,A,RE 1,,2\nr3,A,ICE,,3\n",
  "calendar.txt":
    "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
    "now,1,1,1,1,1,0,0,20261201,20270301\n" + // runs in the window
    "past,1,1,1,1,1,1,1,20260101,20261130\n" + // ended before the window
    "later,1,1,1,1,1,1,1,20270101,20270301\n" + // starts after it
    "margin,0,0,0,0,0,0,1,20261201,20261206\n" + // only a Sunday in the margin (12-06)
    "cancelled,0,0,0,1,0,0,0,20261210,20261216\n", // one Thursday, removed below
  "calendar_dates.txt":
    "service_id,date,exception_type\n" +
    "extra,20261224,1\n" + // only an added day
    "cancelled,20261210,2\n" +
    "past,20261215,1\n", // an added day brings it back
  "trips.txt":
    "route_id,service_id,trip_id,trip_headsign\n" +
    'r1,now,t1,"Köln, Hbf"\nr1,past,t2,x\nr2,later,t3,x\nr2,margin,t4,x\nr2,extra,"t,5",x\n' +
    "r2,cancelled,t6,x\nr3,later,t7,x\n",
  "stop_times.txt":
    "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_headsign\n" +
    't1,08:00:00,08:00:00,s1,1,"two\nlines"\nt1,08:10:00,08:10:00,s2,2,\n' +
    't2,08:00:00,08:00:00,s1,1,"also\ntwo, lines"\nt2,08:10:00,08:10:00,s2,2,\n' +
    "t3,08:00:00,08:00:00,s1,1,\nt4,25:00:00,25:00:00,s1,1,\n" +
    '"t,5",08:00:00,08:00:00,s1,1,\nt6,08:00:00,08:00:00,s1,1,\nt7,08:00:00,08:00:00,s1,1,\n',
  "frequencies.txt":
    "trip_id,start_time,end_time,headway_secs\nt1,06:00:00,07:00:00,600\nt3,06:00:00,07:00:00,600\n",
  "stops.txt": "stop_id,stop_name,stop_lat,stop_lon\ns1,One,50,7\ns2,Two,50.1,7.1\n",
  "transfers.txt": "from_stop_id,to_stop_id,transfer_type,from_trip_id,to_trip_id\ns1,s2,4,t1,t2\n",
};

describe("transit-prepare-feed.py", () => {
  it("unpacks everything unchanged without a window, but classes plain-rail ICEs", () => {
    const zip = feed(FILES);
    const log = run(zip);
    expect(log).toContain("1 routes classed as long-distance: ICE");
    expect(out("routes.txt")).toBe(
      "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        "r1,A,ICE,,101\nr2,A,RE 1,,2\nr3,A,ICE,,3\n",
    );
    for (const f of [
      "stop_times.txt",
      "trips.txt",
      "frequencies.txt",
      "calendar.txt",
      "transfers.txt",
    ])
      expect(out(f)).toBe(FILES[f as keyof typeof FILES]);
    expect(existsSync(join(dir, "out.part"))).toBe(false);
  });

  it("classes and names DELFI's long-distance trains without a line (DRF) by their operator", () => {
    const head =
      '"route_id","agency_id","route_short_name","route_long_name","route_type","route_color"\n';
    const same =
      '"r3",3,"DRB","",106,""\n' + // the regional ones
      '"r4",1,"RE1","",106,""\n' +
      '"r5",1,"DRF","",3,""\n'; // a bus
    const log = run(
      feed({
        ...FILES,
        "agency.txt": '"agency_id","agency_name"\n1,"European Sleeper"\n2,"WESTbahn"\n3,"Molli"\n',
        "routes.txt": `${head}"r1",1,"DRF","",106,""\n"r2",2,"DRF","",106,""\n${same}"r6",9,"DRF","",106,""\n`,
      }),
    );
    expect(log).toContain("3 routes classed as long-distance: DRF, European Sleeper, WESTbahn");
    // (r6's operator isn't in agency.txt: it keeps its name)
    expect(out("routes.txt")).toBe(
      `${head}r1,1,European Sleeper,,105,\nr2,2,WESTbahn,,102,\n${same}r6,9,DRF,,102,\n`,
    );
  });

  it("keeps only the trips with a day in the window (± 7 days), their rows byte for byte", () => {
    const zip = feed(FILES);
    const log = run(zip, "--first-day", "2026-12-10", "--days", "10");
    expect(log).toContain("trips.txt: 4 of 7 rows run in the imported days");
    // (11 lines: a line break inside quotes ends the row, as for MOTIS, which reads line by
    // line; the two rest lines are no trip's rows)
    expect(log).toContain("stop_times.txt: 6 of 11 rows run in the imported days");
    expect(out("trips.txt")).toBe(
      "route_id,service_id,trip_id,trip_headsign\n" +
        'r1,now,t1,"Köln, Hbf"\nr1,past,t2,x\nr2,margin,t4,x\nr2,extra,"t,5",x\n',
    );
    expect(out("stop_times.txt")).toBe(
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_headsign\n" +
        't1,08:00:00,08:00:00,s1,1,"two\nt1,08:10:00,08:10:00,s2,2,\n' +
        't2,08:00:00,08:00:00,s1,1,"also\nt2,08:10:00,08:10:00,s2,2,\n' +
        't4,25:00:00,25:00:00,s1,1,\n"t,5",08:00:00,08:00:00,s1,1,\n',
    );
    expect(out("frequencies.txt")).toBe(
      "trip_id,start_time,end_time,headway_secs\nt1,06:00:00,07:00:00,600\n",
    );
    // the rest stays complete
    for (const f of ["calendar.txt", "calendar_dates.txt", "stops.txt", "transfers.txt"])
      expect(out(f)).toBe(FILES[f as keyof typeof FILES]);
  });

  it("leaves out transfers between two trips at one stop, and puts those after everybody's time", () => {
    const head =
      "from_stop_id,to_stop_id,transfer_type,min_transfer_time,from_trip_id,to_trip_id\n";
    const kept =
      "s1,s1,2,180,,\n" + // the stop's own time
      "s1,s2,2,240,,\n" +
      "s2,s1,1,,t1,t2\n" + // the only link from s2 to s1
      "s1,s2,4,,t1,t2\n" + // the vehicle runs on
      "s1,s3,4,,t1,t2\ns1,s3,3,,,\ns1,s3,2,0,t1,t2\n"; // neither of the first two is a way to change
    const zip = feed({
      ...FILES,
      "transfers.txt": `${head}s1,s1,2,0,t1,t2\ns1,s2,2,0,t1,\n${kept}s2,s2,1,,t1,t2\ns2,s2,5,,t1,t2`,
    });
    expect(run(zip, "--trip-transfers", "drop")).toContain(
      "3 transfers between two trips left out: MOTIS would take them for all trips. 1 between two stops come last",
    );
    // (MOTIS makes the way from s1 to s2 from the first row)
    expect(out("transfers.txt")).toBe(`${head}${kept}s1,s2,2,0,t1,\n`);
  });

  it("never joins lines at a quote: every row is kept or dropped by its own trip", () => {
    // t3 doesn't run in the window. One of its headsigns has a quote inside, two start with
    // one: none of them takes the rows after it along (joined until the quotes were even,
    // t1's rows went with t3's, in time that grew with the square of the rows)
    const many = Array.from({ length: 20_000 }, (_, i) => `t1,09:00:00,09:00:00,s${i},${i + 3},\n`);
    const stopTimes =
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_headsign\n" +
      't3,08:00:00,08:00:00,s1,1,Bahnhof "Nord\n' +
      "t1,08:00:00,08:00:00,s1,1,\nt1,08:10:00,08:10:00,s2,2,\n" +
      many.join("") +
      't3,08:30:00,08:30:00,s1,3,"Nord\n' +
      "t1,23:00:00,23:00:00,s1,20003,\n" +
      't3,08:40:00,08:40:00,s2,4,"Nord\n' +
      "t4,25:00:00,25:00:00,s1,1,\n";
    // the same in trips.txt, which also decides which trips are kept at all: t1 and t4 stand
    // between two such headsigns and stay
    const trips =
      "route_id,service_id,trip_id,trip_headsign\n" +
      'r2,later,t3,"Nord\nr1,now,t1,Süd\nr2,margin,t4,x\nr3,later,t7,"Nord\nr1,past,t2,x\n';
    // and in routes.txt: the ICE between two long names that start with a quote is still
    // classed, and every other row stays as it is, quotes included
    const routes =
      "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
      'r0,A,S1,"Nord,3\nr1,A,ICE,,2\n"r2",A,RE 1,"Süd",2\nr3,A,ICE,"Nord,3\n';
    const log = run(
      feed({ ...FILES, "routes.txt": routes, "trips.txt": trips, "stop_times.txt": stopTimes }),
      "--first-day",
      "2026-12-10",
      "--days",
      "10",
    );
    expect(log).toContain("1 routes classed as long-distance: ICE");
    expect(out("routes.txt")).toBe(routes.replace("r1,A,ICE,,2", "r1,A,ICE,,101"));
    expect(log).toContain("trips.txt: 3 of 5 rows run in the imported days");
    expect(out("trips.txt")).toBe(
      "route_id,service_id,trip_id,trip_headsign\nr1,now,t1,Süd\nr2,margin,t4,x\nr1,past,t2,x\n",
    );
    expect(log).toContain("stop_times.txt: 20004 of 20007 rows run in the imported days");
    expect(out("stop_times.txt")).toBe(
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_headsign\n" +
        "t1,08:00:00,08:00:00,s1,1,\nt1,08:10:00,08:10:00,s2,2,\n" +
        many.join("") +
        "t1,23:00:00,23:00:00,s1,20003,\n" +
        "t4,25:00:00,25:00:00,s1,1,\n",
    );
  });

  it("reads header names and a frequency's trip as MOTIS does: without the blanks around them", () => {
    const files = {
      ...FILES,
      "trips.txt": FILES["trips.txt"].replace(
        "route_id,service_id,trip_id",
        "route_id, service_id ,trip_id",
      ),
      "calendar.txt": FILES["calendar.txt"].replace("monday,tuesday", "monday , tuesday"),
      "frequencies.txt":
        "trip_id,start_time,end_time,headway_secs\n t1 ,06:00:00,07:00:00,600\nt3,06:00:00,07:00:00,600\n",
    };
    const log = run(feed(files), "--first-day", "2026-12-10", "--days", "10");
    // (a padded service_id column kept no trip at all, without an error)
    expect(log).toContain("trips.txt: 4 of 7 rows run in the imported days");
    expect(log).toContain("stop_times.txt: 6 of 11 rows run in the imported days");
    expect(out("frequencies.txt")).toBe(
      "trip_id,start_time,end_time,headway_secs\n t1 ,06:00:00,07:00:00,600\n",
    );
  });

  it("unpacks a feed whole when none of its trips runs in the window", () => {
    // (next year's timetable as a feed of its own, or a feed this script misreads: MOTIS
    // gets every trip, from a folder)
    const log = run(feed(FILES), "--first-day", "2030-06-01", "--days", "10");
    expect(log).toContain("none of the 7 trips runs in the imported days: all kept");
    for (const f of ["trips.txt", "stop_times.txt", "frequencies.txt"])
      expect(out(f)).toBe(FILES[f as keyof typeof FILES]);
  });

  it("keeps the trips a stay-seated transfer names, whenever they run", () => {
    // t3 (later) is named by a type 4 transfer from t1: without it MOTIS would join t1's
    // block in another way. t7 (later too) is only named by a timed transfer and goes.
    const transfers =
      "from_stop_id,to_stop_id,transfer_type,from_trip_id,to_trip_id\n" +
      "s1,s2,4,t1,t3\ns1,s2,1,t1,t7\ns1,s2,2,,\n";
    const log = run(
      feed({ ...FILES, "transfers.txt": transfers }),
      "--first-day",
      "2026-12-10",
      "--days",
      "10",
    );
    expect(log).toContain(
      "1 trips outside the imported days kept: stay-seated transfers name them",
    );
    expect(log).toContain("trips.txt: 5 of 7 rows run in the imported days");
    expect(out("trips.txt")).toContain("r2,later,t3,x\n");
    expect(out("trips.txt")).not.toContain("t7");
    expect(out("stop_times.txt")).toContain("t3,08:00:00,08:00:00,s1,1,\n");
    expect(out("frequencies.txt")).toContain("t3,06:00:00,07:00:00,600\n");
    expect(out("transfers.txt")).toBe(transfers);
  });

  it("leaves out the stay-seated transfers of a group that chains in more than 10,000 ways", () => {
    // 15 levels of two trips (a trip listed twice, as in the Swiss feed), each linked to both
    // trips of the next level: 2^15 chains. nigiri stops unrolling after 10,000 steps
    // (motis-project/nigiri#433, after MOTIS 2.11.4); before that it ran for an hour.
    let big = "";
    for (let i = 0; i < 14; i++)
      for (const a of ["a", "b"])
        for (const b of ["a", "b"]) big += `s1,s2,4,x${i}${a},x${i + 1}${b}\n`;
    const head = "from_stop_id,to_stop_id,transfer_type,from_trip_id,to_trip_id\n";
    // a small chain (one row quoted, with CRLF, as in the Swiss feed), and a timed transfer
    const kept = 's1,s2,4,t1,t3\n"s1","s2","4","t4","t1"\r\ns1,s2,1,x0a,x1a\n';
    const cycle = "s1,s2,4,c1,c2\ns1,s2,4,c2,c1\n"; // can't be unrolled at all
    // a trip of the big group outside the imported days: no longer kept for its transfers
    const trips = `${FILES["trips.txt"]}r2,later,x5a,x\n`;
    const log = run(
      feed({ ...FILES, "trips.txt": trips, "transfers.txt": head + kept + big + cycle }),
      "--first-day",
      "2026-12-10",
      "--days",
      "10",
    );
    expect(log).toContain(
      "58 stay-seated transfers left out: their 32 trips chain in more than 10,000 ways or in a circle",
    );
    // (none of the big group's trips is imported: MOTIS ignores their rows, none is lost)
    expect(log).toContain(" 0 of them are lost");
    expect(out("transfers.txt")).toBe(head + kept);
    // the small chain's trip is still kept outside the imported days, the big group's not
    expect(out("trips.txt")).toContain("r2,later,t3,x\n");
    expect(out("trips.txt")).not.toContain("x5a");
    expect(log).toContain("1 trips outside the imported days kept");
  });

  it("counts a left-out link as lost unless MOTIS joins its trips by block or doesn't import them", () => {
    const head = "from_stop_id,to_stop_id,transfer_type,from_trip_id,to_trip_id\n";
    // circles, left out: c in one block (joined by MOTIS), d in a block that keeps a stay-seated
    // transfer ("04" is 4 too: nigiri leaves that block to its transfers), f across blocks
    const transfers =
      head +
      "s1,s2,4,c1,c2\ns1,s2,4,c2,c1\ns1,s2,4,d1,d2\ns1,s2,4,d2,d1\ns1,s2,4,f1,f2\ns1,s2,4,f2,f1\n" +
      "s1,s2,04,e1,e2\n" +
      // g: a circle across blocks whose trips don't run in the imported days
      "s1,s2,4,g1,g2\ns1,s2,4,g2,g1\n";
    const trips =
      "route_id,service_id,trip_id,trip_headsign,block_id\n" +
      ["c1,B1", "c2,B1", "d1,B2", "d2,B2", "e1,B2", "e2,B4", "f1,B3", "f2,"]
        .map((t) => `r1,now,${t.split(",")[0]},x,${t.split(",")[1]}\n`)
        .join("") +
      "r1,later,g1,x,B5\nr1,later,g2,x,B6\n";
    const log = run(
      feed({ ...FILES, "trips.txt": trips, "transfers.txt": transfers }),
      "--first-day",
      "2026-12-10",
      "--days",
      "10",
    );
    expect(log).toContain("8 stay-seated transfers left out: their 8 trips");
    expect(log).toContain(" 4 of them are lost");
    expect(out("transfers.txt")).toBe(`${head}s1,s2,04,e1,e2\n`);
  });

  // one trip running on as any of n others: n + 1 chains (the first trip alone, then each)
  it.each([
    [9_999, false],
    [10_000, true],
  ])(
    "counts chains and their beginnings as nigiri does: one trip and %i next ones, left out: %s",
    (n, left) => {
      const head = "from_stop_id,to_stop_id,transfer_type,from_trip_id,to_trip_id\n";
      const star = head + Array.from({ length: n }, (_, i) => `s1,s2,4,t1,y${i}\n`).join("");
      const log = run(feed({ ...FILES, "transfers.txt": star }));
      expect(log.includes("stay-seated transfers left out")).toBe(left);
      expect(out("transfers.txt")).toBe(left ? head : star);
    },
  );

  it("prepares a feed whose routes have long names only (no route_short_name column)", () => {
    const routes =
      "route_id,agency_id,route_long_name,route_type\nr1,A,ICE,2\nr2,A,Regio,2\nr3,A,Bus,3\n";
    const log = run(
      feed({ ...FILES, "routes.txt": routes }),
      "--first-day",
      "2026-12-10",
      "--days",
      "10",
    );
    expect(out("routes.txt")).toBe(routes);
    expect(log).toContain("trips.txt: 4 of 7 rows run in the imported days");
  });

  it("shortens a filler time to change between bus poles close together, and nothing else", () => {
    const head =
      "from_stop_id,to_stop_id,transfer_type,min_transfer_time,from_route_id,to_route_id\n";
    // b1, b2: two poles of a bus stop (45 m apart), b3 230 m on; r1: a platform with a bus pole's
    // distance to b1 (its train doesn't run in the window); m: buses and a tram; x: not in stops
    const row = (a: string, b: string, s = "180", rest = ",") => `"${a}","${b}",2,${s},${rest}\n`;
    const short = [
      ["b1", "b1"],
      ["b1", "b2"],
      ["b2", "b1"],
    ] as const;
    const others =
      row("b1", "b3") + // too far for a minute's walk
      row("b1", "r1") + // to the train
      row("r1", "r1") +
      row("m", "m") +
      row("b1", "x") +
      row("b3", "b3", "300") + // a time of its own
      row("b2", "b2", "180", "bus,bus") + // for certain lines
      '"b2","b2",1,,,\n'; // a guaranteed change
    const files = {
      "routes.txt":
        "route_id,route_short_name,route_type\nbus,1,3\ncoach,2,715\ntrain,RE,106\ntram,3,0\n",
      "calendar.txt": FILES["calendar.txt"],
      "trips.txt":
        "route_id,service_id,trip_id\nbus,now,t1\ncoach,now,t2\ntrain,later,t3\ntram,now,t4\n",
      "stop_times.txt":
        "trip_id,stop_headsign,stop_id\n" +
        't1,"a, b","b1"\nt1,,"b3"\nt1,,"m"\nt2,,"b2"\nt3,"a, b","r1"\nt4,,"m"\n',
      "stops.txt":
        "stop_id,stop_lat,stop_lon\n" +
        "b1,50,7\nb2,50.0004,7\nb3,50.0025,7\nr1,50.0003,7\nm,50.1,7\n",
      "transfers.txt": head + short.map(([a, b]) => row(a, b)).join("") + others,
    };
    const zip = feed(files);
    const changed = `${head + short.map(([a, b]) => `${a},${b},2,120,,\n`).join("")}${others}`;
    const window = ["--first-day", "2026-12-10", "--days", "10"];
    expect(run(zip, ...window, "--filler-transfer", "180")).toContain(
      "3 changes between buses take 120 s instead of the filler 180",
    );
    expect(out("transfers.txt")).toBe(changed);
    expect(out("stop_times.txt")).not.toContain("t3");
    // the same without a window, whose stop times are copied whole
    run(zip, "--filler-transfer", "180");
    expect(out("transfers.txt")).toBe(changed);
    expect(out("stop_times.txt")).toBe(files["stop_times.txt"]);
    // only for the feeds it is asked for
    run(zip, ...window);
    expect(out("transfers.txt")).toBe(files["transfers.txt"]);
  });

  it("gives the files the same times again for the same download and window (MOTIS hashes them)", () => {
    const zip = feed(FILES);
    const times = () =>
      readdirSync(join(dir, "out"))
        .sort()
        .map((f) => statSync(join(dir, "out", f)).mtimeMs);
    run(zip, "--first-day", "2026-12-10", "--days", "10");
    const first = times();
    expect(new Set(first).size).toBe(1);
    run(zip, "--first-day", "2026-12-10", "--days", "10");
    expect(times()).toEqual(first);
    run(zip, "--first-day", "2026-12-11", "--days", "10");
    expect(times()).not.toEqual(first);
    utimesSync(zip, new Date("2026-12-12T00:00:00Z"), new Date("2026-12-12T00:00:00Z"));
    run(zip, "--first-day", "2026-12-10", "--days", "10");
    expect(times()).not.toEqual(first);
  });

  it("replaces an older folder, and fails on a broken zip without leaving one", () => {
    const zip = feed(FILES);
    mkdirSync(join(dir, "out"));
    writeFileSync(join(dir, "out", "stale.txt"), "x");
    run(zip);
    expect(existsSync(join(dir, "out", "stale.txt"))).toBe(false);
    writeFileSync(join(dir, "broken.zip"), "not a zip");
    expect(() =>
      execFileSync("python3", ["-I", SCRIPT, join(dir, "broken.zip"), join(dir, "o2")], {
        stdio: "pipe",
      }),
    ).toThrow();
    expect(existsSync(join(dir, "o2"))).toBe(false);
    expect(existsSync(join(dir, "o2.part"))).toBe(false);
  });

  it("leaves out the operators another feed has", () => {
    const zip = feed({
      ...FILES,
      "agency.txt":
        "agency_id,agency_name,agency_url,agency_timezone\n" +
        "A,A,https://a,Europe/Berlin\nF,FlixBus,https://f,Europe/Berlin\n",
      "routes.txt":
        "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        "r1,A,1,,3\nr2,F,FLX,,3\n",
      "calendar.txt":
        "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
        "now,1,1,1,1,1,1,1,20261201,20270301\n",
      "calendar_dates.txt": "service_id,date,exception_type\n",
      "trips.txt": "route_id,service_id,trip_id\nr1,now,t1\nr2,now,t2\n",
    });
    run(zip, "--drop-agency", "FlixBus", "--first-day", "2026-12-10", "--days", "10");
    expect(out("trips.txt")).toBe("route_id,service_id,trip_id\nr1,now,t1\n");
    // a name that no operator has leaves the feed as it is
    rmSync(join(dir, "out"), { recursive: true });
    run(zip, "--drop-agency", "Flixbus GmbH", "--first-day", "2026-12-10", "--days", "10");
    expect(out("trips.txt")).toContain("r2,now,t2");
    // one line of an operator, not another operator's of that name
    rmSync(join(dir, "out"), { recursive: true });
    run(
      zip,
      "--drop-line",
      "FLX@FlixBus",
      "--drop-line",
      "1@FlixBus",
      "--first-day",
      "2026-12-10",
      "--days",
      "10",
    );
    expect(out("trips.txt")).toBe("route_id,service_id,trip_id\nr1,now,t1\n");
  });

  it("leaves out one of several lines with the same number by its long name", () => {
    // (TEC has six lines 14, and one of them goes to Aachen)
    const zip = feed({
      ...FILES,
      "agency.txt":
        "agency_id,agency_name,agency_url,agency_timezone\nT,TEC,https://t,Europe/Brussels\n",
      "routes.txt":
        "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        "r1,T,14,Eupen - Aachen,3\nr2,T,14,Mons - Saint-Ghislain,3\n",
      "trips.txt": "route_id,service_id,trip_id\nr1,now,t1\nr2,now,t2\n",
    });
    const log = run(zip, "--drop-line", "14 Eupen - Aachen@TEC", "--drop-line", "14 Arlon@TEC");
    expect(out("trips.txt")).toBe("route_id,service_id,trip_id\nr2,now,t2\n");
    expect(log).toContain("no line is 14 Arlon@TEC any more");
  });

  it("imports only the named operators of a collection", () => {
    const zip = feed({
      ...FILES,
      "agency.txt":
        "agency_id,agency_name,agency_url,agency_timezone\n" +
        "A,A,https://a,Europe/Berlin\nB,B,https://b,Europe/Berlin\nC,C,https://c,Europe/Berlin\n",
      "routes.txt":
        "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        "r1,A,1,,3\nr2,B,2,,3\nr3,C,3,,3\nr4,,4,,3\n",
      "calendar.txt":
        "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
        "now,1,1,1,1,1,1,1,20261201,20270301\n",
      "calendar_dates.txt": "service_id,date,exception_type\n",
      "trips.txt": "route_id,service_id,trip_id\nr1,now,t1\nr2,now,t2\nr3,now,t3\nr4,now,t4\n",
      "stop_times.txt":
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
        "t1,08:00:00,08:00:00,a1,1\nt2,08:00:00,08:00:00,b1,1\nt3,08:00:00,08:00:00,c1,1\n",
      "stops.txt":
        "stop_id,stop_name,stop_lat,stop_lon,parent_station\n" +
        'a,A,50,7,\na1,"A, 1",50,7,a\nb1,B,50,7,\nc1,C,50,7,\n',
      "transfers.txt":
        "from_stop_id,to_stop_id,transfer_type,min_transfer_time\na1,c1,2,60\na1,b1,2,60\n",
    });
    const window = ["--first-day", "2026-12-10", "--days", "10"];
    const log = run(zip, "--only-agency", "A", "--only-agency", "C", ...window);
    expect(out("trips.txt")).toBe("route_id,service_id,trip_id\nr1,now,t1\nr3,now,t3\n");
    expect(log).not.toContain("no agency");
    // and only their stops, with the stations
    expect(out("stops.txt")).toBe(
      'stop_id,stop_name,stop_lat,stop_lon,parent_station\na,A,50,7,\na1,"A, 1",50,7,a\nc1,C,50,7,\n',
    );
    expect(out("transfers.txt")).toBe(
      "from_stop_id,to_stop_id,transfer_type,min_transfer_time\na1,c1,2,60\n",
    );
    // one has another name now: the rest still comes, and the log says so
    expect(run(zip, "--only-agency", "A", "--only-agency", "D", ...window)).toContain(
      "no agency is named D",
    );
    expect(out("trips.txt")).toBe("route_id,service_id,trip_id\nr1,now,t1\n");
    const fails = (file: string, name: string) =>
      expect(() =>
        execFileSync("python3", ["-I", SCRIPT, file, join(dir, "o2"), "--only-agency", name], {
          stdio: "pipe",
        }),
      ).toThrow();
    // none is there: a broken feed, not an empty one
    fails(zip, "D");
    // two agencies with one id: nobody knows whose the routes are, so none may come in
    const routes = "route_id,agency_id,route_type\nr1,a,3\nr2,a,2\n";
    for (const names of ["a,A\na,CP", "a,CP\na,A"]) {
      const agencies = `agency_id,agency_name\n${names}\n`;
      fails(feed({ ...FILES, "agency.txt": agencies, "routes.txt": routes }, names.slice(-2)), "A");
    }
    // an id with a space in one of the files, and one that no route has
    const padded = { ...FILES, "agency.txt": "agency_id,agency_name\na,A\nb,B\n" };
    const file = feed(
      { ...padded, "routes.txt": "route_id,agency_id,route_type\nr1, a,3\n" },
      "padded",
    );
    expect(run(file, "--only-agency", "A")).not.toContain("no agency");
    fails(file, "B");
  });

  it("classes all the plain rail of an operator with only such trains", () => {
    const zip = feed({
      ...FILES,
      "routes.txt":
        "route_id,agency_id,route_long_name,route_type\n" +
        'r1,A,"Paris, Lyon",2\nr2,A,Bus,3\nr3,A,Sleeper,105\n',
    });
    run(zip, "--rail-class", "101");
    expect(out("routes.txt")).toBe(
      "route_id,agency_id,route_long_name,route_type\n" +
        'r1,A,"Paris, Lyon",101\nr2,A,Bus,3\nr3,A,Sleeper,105\n',
    );
  });

  it("names the trains it classes, and nothing else", () => {
    const zip = feed({
      ...FILES,
      "routes.txt":
        "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        "r1,A,NLAMA -> FRPNO,Amsterdam -> Paris,2\nr2,A,Bus 1,,3\nr3,A,NJ,,105\n",
    });
    run(zip, "--rail-class", "101", "--rail-name", "Eurostar");
    expect(out("routes.txt")).toBe(
      "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        "r1,A,Eurostar,Amsterdam -> Paris,101\nr2,A,Bus 1,,3\nr3,A,NJ,,105\n",
    );
  });

  it("classes an operator's coaches, and shows no codes for a direction", () => {
    const zip = feed({
      ...FILES,
      "routes.txt":
        "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        'r1,A,Coach 1,"Nice, Lyon",3\nr2,A,FLX,,2\nr3,A,Night,,201\n',
      "trips.txt": "route_id,service_id,trip_id,trip_headsign\nr1,now,t1,NCE\n",
      "stop_times.txt":
        "trip_id,stop_id,stop_sequence,departure_time,stop_headsign\nt1,a,1,08:00:00,AM\nt1,b,2,09:00:00,AM\n",
    });
    run(zip, "--bus-class", "200", "--rail-class", "102", "--headsigns", "none");
    expect(out("routes.txt")).toBe(
      "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        'r1,A,Coach 1,"Nice, Lyon",200\nr2,A,FLX,,102\nr3,A,Night,,201\n',
    );
    expect(out("trips.txt")).toBe(
      "route_id,service_id,trip_id,trip_headsign_code\nr1,now,t1,NCE\n",
    );
    expect(out("stop_times.txt").split("\n")[0]).toMatch(/,stop_headsign_code$/);
  });

  it("shows a destination without the line in front of it", () => {
    const zip = feed({
      ...FILES,
      "routes.txt":
        "route_id,agency_id,route_short_name,route_long_name,route_type\nr1,A,E-1,,3\nr2,A,,Ferry,4\n",
      "trips.txt":
        "route_id,service_id,trip_id,trip_headsign\n" +
        'r1,now,t1,"E-1 -> Dworzec, Wschodni"\nr1,now,t2,Nord -> Süd\nr2,now,t3, -> Hel\n',
    });
    run(zip);
    expect(out("trips.txt")).toBe(
      "route_id,service_id,trip_id,trip_headsign\n" +
        'r1,now,t1,"Dworzec, Wschodni"\nr1,now,t2,Nord -> Süd\nr2,now,t3,-> Hel\n',
    );
  });

  it("shows a train's last stop instead of a code in capitals, but keeps a place's name", () => {
    const trips = (code: string) =>
      "route_id,service_id,trip_id,trip_headsign\n" +
      `r1,now,t1,${code}\nr1,now,t2,EVRY\nr2,now,t3,UZAR\nr1,now,t4,Uzar\n`;
    const zip = feed({
      ...FILES,
      "routes.txt":
        "route_id,agency_id,route_short_name,route_long_name,route_type\nr1,A,D,,2\nr2,A,7,,3\n",
      "stops.txt": "stop_id,stop_name,stop_lat,stop_lon\na,Évry - Centre,48,2\nb,Rue Uzar,48,2.1\n",
      "trips.txt": trips("UZAR"),
      // the stop with that word in its name is only the bus's
      "stop_times.txt":
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
        "t1,08:00:00,08:00:00,a,1\nt2,08:00:00,08:00:00,a,1\nt3,08:00:00,08:00:00,b,1\n",
    });
    const log = run(zip);
    expect(out("trips.txt")).toBe(trips(""));
    expect(log).toContain("1 trips have a code as headsign (UZAR)");
  });

  it("gives the trams of a file of buses their class", () => {
    const routes = (types: number[]) =>
      "route_id,route_short_name,route_type\n" +
      ["28E", "53E", "728", "28E"].map((name, i) => `r${i + 1},${name},${types[i]}\n`).join("");
    const zip = feed({ ...FILES, "routes.txt": routes([3, 3, 3, 700]) });
    run(zip, "--bus-lines", "28E=0,53E=7");
    // (only plain buses: if the file has a class itself one day, that one stays)
    expect(out("routes.txt")).toBe(routes([0, 7, 3, 700]));
    // spaces are fine, and the log names a line that is gone
    const spaced = routes([3, 3, 3, 700]).replace(",3\n", ", 3\n");
    const spaces = feed({ ...FILES, "routes.txt": spaced }, "spaces");
    const log = run(spaces, "--bus-lines", "28E=0, 53E=7, 54E=7");
    expect(out("routes.txt")).toBe(routes([0, 7, 3, 700]));
    expect(log).toContain("no line is 54E any more");
    expect(log).not.toContain("53E any more");
  });

  it("classes trains whose line has the train's number in its name", () => {
    const routes = (types: number[]) =>
      "route_id,route_short_name,route_type\n" +
      ["EC 114", "EN 415", "ICS 11", "IC 503", "IC14", "LP 3164", "RE 5"]
        .map((name, i) => `r${i + 1},${name},${types[i]}\n`)
        .join("");
    run(feed({ ...FILES, "routes.txt": routes([2, 2, 2, 2, 2, 2, 2]) }));
    // "IC14" is a line of the Dutch Intercitys, no train
    expect(out("routes.txt")).toBe(routes([102, 105, 102, 102, 2, 2, 2]));
  });

  it("empties the colours of white lines, which GTFS means by no colour", () => {
    const routes = (rows: string[]) =>
      `route_id,route_short_name,route_type,route_color,route_text_color\n${rows.join("\n")}`;
    const zip = feed({
      ...FILES,
      "routes.txt": routes([
        "r1,1,0,ffffff,000000",
        'r2,"2, a",3,#FFFFFF,007f7f',
        "r3,3,3,fffffe,000000",
        "r4,4,3,,FFFFFF",
        "r5,5,3,FFFFFF,000000", // no line break at the end
      ]),
    });
    expect(run(zip)).toContain("3 white lines");
    expect(out("routes.txt")).toBe(
      routes(["r1,1,0,,", 'r2,"2, a",3,,', "r3,3,3,fffffe,000000", "r4,4,3,,FFFFFF", "r5,5,3,,"]),
    );
  });

  it("uses GZM's line number in place of its run code", () => {
    const zip = feed({
      ...FILES,
      "trips.txt":
        "route_id,service_id,trip_id,trip_headsign,trip_short_name\nr3,now,t1,67,67:203\n",
    });
    run(zip, "--headsigns", "line");
    expect(out("trips.txt")).toBe(
      "route_id,service_id,trip_id,trip_short_name,trip_code\nr3,now,t1,67,67:203\n",
    );
  });

  it("separates HŽ intercity trains from local ones on the same line", () => {
    const zip = feed({
      ...FILES,
      "routes.txt":
        "route_id,agency_id,route_short_name,route_long_name,route_type\nr,A,,Zagreb,2\nb,A,Bus,,3\n",
      "trips.txt":
        "route_id,service_id,trip_id,trip_short_name\nr,now,t1,520\nr,now,t2,900\nr,now,t3,1414\nr,now,t4,8020\nr,now,t6,3000\nb,now,t5,520\n",
    });
    run(zip, "--rail-class", "hzpp");
    expect(out("routes.txt")).toContain("r,A,,Zagreb,2\nr:102,A,,Zagreb,102\nb,A,Bus,,3");
    expect(out("trips.txt")).toContain(
      "r:102,now,t1,520\nr,now,t2,900\nr:102,now,t3,1414\nr,now,t4,8020\nr,now,t6,3000\nb,now,t5,520",
    );
  });

  it("classes trains by their numbers, and names the long-distance ones after them", () => {
    const numbers = {
      ...{ t1: "RJX 662", t2: "RJ 110", t3: "NJ 40420", t4: "EC 85", t5: "D 733" }, // one line's
      ...{ t6: "S 1827", t7: "REX 4512", t8: "IC 512", t9: "XY 1", t10: "", t11: "RJ 1" },
      ...{ t12: "IR 585", t13: "R 5432" },
    };
    const line = {
      ...{ t1: "A", t2: "A", t3: "A", t4: "A", t5: "A" },
      ...{ t6: "S", t7: "X", t8: "X", t9: "X", t10: "X", t11: "B" }, // B: a bus
      ...{ t12: "A", t13: "N" }, // N: no line, only a code
    };
    const zip = feed({
      ...FILES,
      "routes.txt":
        "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        'A,A,A3,"Wien, Bregenz",2\nS,A,S1,,2\nX,A,REX1,,2\nB,A,SV1,,3\nN,A,202-T,,2\n',
      "trips.txt":
        "route_id,service_id,trip_id,trip_headsign,trip_short_name\n" +
        Object.entries(line)
          .map(([t, r]) => `${r},now,${t},Wien,${numbers[t as keyof typeof numbers]}\n`)
          .join(""),
    });
    run(zip, "--rail-class", "numbers");
    expect(out("routes.txt")).toBe(
      "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        'A,A,,"Wien, Bregenz",101\nA:102,A,,"Wien, Bregenz",102\nA:103,A,,"Wien, Bregenz",103\n' +
        'A:105,A,,"Wien, Bregenz",105\n' +
        "S,A,S1,,2\nX,A,REX1,,2\nX:102,A,,,102\nB,A,SV1,,3\nN,A,,,2\n",
    );
    const trips = out("trips.txt");
    for (const row of ["A,now,t1", "A,now,t2", "A:105,now,t3", "A:102,now,t4", "A:102,now,t5"])
      expect(trips).toContain(`${row},`);
    for (const row of [
      "S,now,t6",
      "X,now,t7",
      "X:102,now,t8",
      "X,now,t9",
      "X,now,t10",
      "B,now,t11",
      "A:103,now,t12",
      "N,now,t13",
    ])
      expect(trips).toContain(`${row},`);
  });

  it("classes and names single lines", () => {
    const zip = feed({
      ...FILES,
      "routes.txt":
        "route_id,agency_id,route_short_name,route_type\n" +
        "r1,A,F4,2\nr2,A,F4,3\nr3,A,rail,2\nr4,A,R70,2\nr5,A,F40,2\n",
    });
    run(zip, "--rail-lines", "F4=102,rail=2 Irish Rail");
    expect(out("routes.txt")).toBe(
      "route_id,agency_id,route_short_name,route_type\n" +
        "r1,A,F4,102\nr2,A,F4,3\nr3,A,Irish Rail,2\nr4,A,R70,2\nr5,A,F40,2\n",
    );
    expect(() => run(zip, "--rail-lines", "F4=3")).toThrow();
  });

  it("classes all lines that are a class and a train's number, whatever class the file has", () => {
    const head = "route_id,agency_id,route_short_name,route_type\n";
    const zip = feed({
      ...FILES,
      "routes.txt": `${head}r1,A,Ex 44,103\nr2,A,Ex 7,2\nr3,A,Ex 8,3\nr4,A,REX 44,106\nr5,A,Ex,103\n`,
    });
    run(zip, "--rail-lines", "Ex #=102");
    expect(out("routes.txt")).toBe(
      `${head}r1,A,Ex 44,102\nr2,A,Ex 7,102\nr3,A,Ex 8,3\nr4,A,REX 44,106\nr5,A,Ex,103\n`,
    );
  });

  it("classes SNCF's trains by the product in their stop ids", () => {
    const products = {
      t1: "Train TER",
      t2: "Train TER",
      t3: "Car TER", // a coach on the line of a regional train
      t4: "TGV INOUI",
      t5: "OUIGO",
      t6: "INTERCITES",
      t7: "INTERCITES de nuit", // on the line of the day train
      t8: "INTERCITES",
      t9: "TramTrain",
      t10: "Car TER", // its line is a bus line already
      t11: "Produit nouveau",
    };
    const line = {
      ...{ t1: "K", t2: "K", t3: "K", t4: "G", t5: "O", t6: "I", t7: "I", t8: "I" },
      ...{ t9: "T", t10: "B", t11: "N" },
    };
    const zip = feed({
      ...FILES,
      "routes.txt":
        "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        "G,A,612B,,2\nO,A,333B,,2\nI,A,555B,,2\nT,A,T3,,0\nB,A,C1,,3\nN,A,X,,2\n" +
        "S,A,short\nK,A,K200,,2", // a row that isn't whole, and no line break at the end
      "trips.txt":
        "route_id,service_id,trip_id,trip_headsign\n" +
        Object.entries(line)
          .map(([t, r]) => `${r},now,${t},"x, y"\n`)
          .join(""),
      "stop_times.txt":
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
        Object.entries(products)
          .map(([t, p]) => `${t},08:00:00,08:00:00,StopPoint:OCE${p}-87686006,0\n`)
          .join(""),
    });
    expect(run(zip, "--rail-class", "sncf", "--first-day", "2026-12-10", "--days", "10")).toContain(
      "taken as regional: Produit nouveau",
    );
    expect(out("routes.txt")).toBe(
      "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        "G,A,612B,,101\nO,A,333B,,101\nI,A,555B,,102\nI:105,A,555B,,105\n" +
        "T,A,T3,,0\nB,A,C1,,3\nN,A,X,,2\nS,A,short\nK,A,K200,,2\nK:3,A,K200,,3\n",
    );
    const trips = out("trips.txt");
    expect(trips).toContain('K:3,now,t3,"x, y"\n');
    expect(trips).toContain('I:105,now,t7,"x, y"\n');
    expect(trips.trim().split("\n")).toHaveLength(12);
    expect(trips.match(/^(K|I),/gm)).toHaveLength(4);
    // without the days too
    rmSync(join(dir, "out"), { recursive: true });
    run(zip, "--rail-class", "sncf");
    expect(out("trips.txt")).toBe(trips);
  });

  it.each([
    ["SNCF's headsigns are train numbers: the column gets that name", "sncf", "23376", true],
    ["one says where the train goes: the column stays", "sncf", "Paris Est", false],
    ["another publisher's numbers aren't known to be the trains'", "101", "Paris Est", false],
  ])("%s", (_, railClass, headsign, renamed) => {
    const trips = `route_id,service_id,trip_id,trip_headsign\nr1,now,t1,105241\nr2,now,t3,${headsign}\n`;
    const log = run(feed({ ...FILES, "trips.txt": trips }), "--rail-class", railClass);
    expect(out("trips.txt")).toBe(
      renamed
        ? trips.replace("trip_headsign", "trip_short_name")
        : railClass === "sncf"
          ? trips
          : trips.replace("105241", ""),
    );
    expect(log.includes("trip_headsign stays")).toBe(railClass === "sncf" && !renamed);
  });

  it("trims line ids that only one file pads", () => {
    const zip = feed({
      ...FILES,
      "routes.txt":
        "route_id,agency_id,route_short_name,route_long_name,route_type\n" +
        "r1  ,A,C1  ,Aeropuerto   ,2   \nr2,A,RE 1,,2\nr3,A,ICE,,3\n",
      "trips.txt": "route_id,service_id,trip_id\nr1,now,t1\nr2 ,now,t3\n",
    });
    for (const days of [["--first-day", "2026-12-10", "--days", "10"], []]) {
      run(zip, ...days);
      expect(out("routes.txt")).toContain("\nr1,A,C1,Aeropuerto,2\nr2,A,RE 1,,2\n");
      expect(out("trips.txt")).toBe("route_id,service_id,trip_id\nr1,now,t1\nr2,now,t3\n");
    }
  });

  it("trims trip ids that only one file pads", () => {
    const trips = "route_id,service_id,trip_id\nr1,now,t1  \nr1,past,t2 \nr2,extra,t3\n";
    const stopTimes =
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
      "t1,08:00:00,08:00:00,s1,1\nt2,08:00:00,08:00:00,s1,1\nt3,08:00:00,08:00:00,s1,1\n";
    const zip = feed({ ...FILES, "trips.txt": trips, "stop_times.txt": stopTimes });
    run(zip, "--first-day", "2026-12-10", "--days", "10");
    expect(out("trips.txt")).toBe(trips.replaceAll(/ +\n/g, "\n"));
    expect(out("stop_times.txt")).toBe(stopTimes);
  });

  it("leaves out the trips that another file of the publisher has whole", () => {
    const head = "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n";
    const calls = (trip: string, ...at: string[]) =>
      at.map((c, i) => `${trip},${c.replace("-", ",")},${i + 1}\n`).join("");
    const atTen = (trip: string, s2: string, s3: string) =>
      calls(trip, "10:00:00-10:00:00,s1", `${s2},s2`, `${s3},s3`, "10:30:00-10:30:00,s4");
    const other = feed(
      {
        "calendar.txt": FILES["calendar.txt"],
        "trips.txt": "route_id,service_id,trip_id\nr,now,long\nr,now,on\nr,extra,once\n",
        "stop_times.txt":
          head +
          calls("long", "7:50:00-7:50:00,s0", "8:00:00-8:01:00,s1", "8:10:00-8:12:00,s2") +
          atTen("on", "10:10:00-10:12:00", "10:20:00-10:20:00") +
          calls("once", "9:00:00-9:00:00,s1", "9:10:00-9:10:00,s2"),
        "calendar_dates.txt": "service_id,date,exception_type\nextra,20261224,1\n",
      },
      "other",
    );
    const zip = feed({
      ...FILES,
      "trips.txt":
        "route_id,service_id,trip_id\nr1,now,part\nr1,now,longer\nr1,now,later\n" +
        "r1,now,daily\nr1,extra,onceToo\nr1,now,waits\nr1,now,early\nr1,now,short\n" +
        "r1,now,minute\nr1,now,minuteToo\nr1,now,two\nr1,now,twoToo\n",
      "stop_times.txt":
        head +
        // (the other train waits at s2, this one ends there)
        calls("part", "08:01:00-08:01:00,s1", "08:10:00-08:10:00,s2") +
        calls("longer", "08:01:00-08:01:00,s1", "08:10:00-08:12:00,s2", "08:20:00-08:20:00,s3") +
        calls("later", "08:02:00-08:02:00,s1", "08:10:00-08:10:00,s2") +
        // (the other one runs on one of its days only)
        calls("daily", "09:00:00-09:00:00,s1", "09:10:00-09:10:00,s2") +
        calls("onceToo", "09:00:00-09:00:00,s1", "09:10:00-09:10:00,s2") +
        // at s2 one leaves later than the other file's, one arrives earlier: people could miss a connection
        atTen("waits", "10:10:00-10:13:00", "10:20:00-10:20:00") +
        atTen("early", "10:09:00-10:12:00", "10:20:00-10:20:00") +
        // (at s3 the other file has a single time: a minute is only how it rounds, two are not)
        atTen("minute", "10:10:00-10:12:00", "10:19:00-10:20:00") +
        atTen("minuteToo", "10:10:00-10:12:00", "10:20:00-10:21:00") +
        atTen("two", "10:10:00-10:12:00", "10:18:00-10:20:00") +
        atTen("twoToo", "10:10:00-10:12:00", "10:20:00-10:22:00") +
        // (leaving earlier, or arriving later, is no reason)
        calls("short", "10:00:00-10:00:00,s1", "10:10:00-10:10:00,s2", "10:20:00-10:20:00,s3"),
    });
    const days = ["--first-day", "2026-12-10", "--days", "10"];
    const log = run(zip, ...days, "--not-in", other);
    expect(log).toContain("5 trips left out: other.gtfs.zip has them");
    expect(out("trips.txt")).toBe(
      "route_id,service_id,trip_id\nr1,now,longer\nr1,now,later\nr1,now,daily\n" +
        "r1,now,waits\nr1,now,early\nr1,now,two\nr1,now,twoToo\n",
    );
    expect(out("stop_times.txt")).not.toMatch(/^(part|onceToo),/m);
    // without the other file all stay
    rmSync(other);
    run(zip, ...days, "--not-in", other);
    expect(out("trips.txt").trim().split("\n")).toHaveLength(13);
  });

  it("keeps the trips that stand for many departures, or that only such a one has", () => {
    const head = "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n";
    const calls = (trip: string, hour: number) =>
      `${trip},${hour}:00:00,${hour}:00:00,s1,1\n${trip},${hour}:10:00,${hour}:10:00,s2,2\n`;
    const often = "trip_id,start_time,end_time,headway_secs\n";
    const other = feed(
      {
        "calendar.txt": FILES["calendar.txt"],
        "trips.txt": "route_id,service_id,trip_id\nr,now,one\nr,now,often\n",
        "stop_times.txt":
          head +
          calls("one", 8) +
          calls("one", 10).replace("s1,1", "s1,3").replace("s2,2", "s2,4") +
          calls("often", 9),
        "frequencies.txt": `${often}often,12:00:00,13:00:00,900\n`,
      },
      "other",
    );
    const zip = feed({
      ...FILES,
      "trips.txt":
        "route_id,service_id,trip_id,block_id\nr1,now,many,\nr1,now,single,\nr1,now,same,\n" +
        "r1,now,stays,b\nr1,now,goesOn,b\n",
      "stop_times.txt":
        head +
        calls("many", 8) +
        calls("single", 9) + // the other file's doesn't run at nine
        calls("same", 8) +
        calls("stays", 8) + // people stay on to one of many
        calls("goesOn", 10),
      "frequencies.txt": `${often}many,08:00:00,09:00:00,900\ngoesOn,10:00:00,11:00:00,900\n`,
    });
    const log = run(zip, "--first-day", "2026-12-10", "--days", "10", "--not-in", other);
    expect(log).toContain("1 trips left out");
    expect(out("trips.txt")).not.toContain("same");
    expect(out("trips.txt").trim().split("\n")).toHaveLength(5);
  });

  it("keeps a trip for the passengers that the other file's one doesn't take", () => {
    const head =
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type\n";
    // [boarding, leaving] at each of the three stops, 1 = no
    const calls = (trip: string, ...types: string[]) =>
      types.map((t, i) => `${trip},8:${i}0:00,8:${i}0:00,s${i + 1},${i + 1},${t}\n`).join("");
    const other = feed(
      {
        "calendar.txt": FILES["calendar.txt"],
        "trips.txt": "route_id,service_id,trip_id\nr,now,theirs\n",
        // nobody leaves at the second stop there
        "stop_times.txt": head + calls("theirs", "0,1", "0,1", "1,0"),
      },
      "other",
    );
    const zip = feed({
      ...FILES,
      "trips.txt":
        "route_id,service_id,trip_id\nr1,now,all\nr1,now,same\nr1,now,ends\nr1,now,less\n",
      "stop_times.txt":
        head +
        calls("all", "0,0", "0,0", "0,0") +
        calls("same", "0,1", "0,1", "1,0") +
        // (leaving at the first stop and boarding at the last mean nothing)
        calls("ends", "0,0", "0,1", "0,0") +
        calls("less", "0,1", "1,1", "1,0"),
    });
    const log = run(zip, "--first-day", "2026-12-10", "--days", "10", "--not-in", other);
    expect(log).toContain("3 trips left out");
    expect(out("trips.txt")).toBe("route_id,service_id,trip_id\nr1,now,all\n");
  });

  it("keeps the 08:57 from Montboucher and leaves out only rides the coach covers on every day", () => {
    // Line 35 on 7 January 2027, shortened to three of its eight calls. Different stop ids in Drôme.
    const head = "trip_id,stop_id,stop_sequence,arrival_time,departure_time,pickup_type\n";
    const call = (trip: string, stop: string, seq: number, time: string, pickup = 0) =>
      `${trip},${stop},${seq},${time}:00,${time}:00,${pickup}\n`;
    const local = (trip: string, hour: number) =>
      call(trip, "f", 1, `${hour}:57`) +
      call(trip, "v", 2, `${hour + 1}:00`) +
      call(trip, "g", 3, `${hour + 1}:15`);
    // Two calls at 11:00 need two stops in order. The coach visits d before b.
    const loop =
      call("return", "f", 1, "10:57") +
      call("return", "v", 2, "11:00") +
      call("return", "d", 3, "11:00") +
      call("return", "g", 4, "11:15");
    // A second copy continues beyond the station without a change of bus.
    const through =
      local("through", 10) + call("next", "g", 1, "11:16") + call("next", "d", 2, "11:25");
    const kept =
      "r,both,partial,\nr,both,return,\nx,both,other,\nr,both,through,block\nx,both,next,block\n";
    const common = {
      "agency.txt": FILES["agency.txt"],
      "calendar_dates.txt":
        "service_id,date,exception_type\nboth,20270107,1\nboth,20270108,1\none,20270107,1\n",
    };
    const stops = "stop_id,stop_name,stop_lat,stop_lon\n";
    const zip = feed({
      ...common,
      "routes.txt": "route_id,agency_id,route_short_name,route_type\nr,A,35,3\nx,A,36,3\n",
      "stops.txt":
        stops +
        "f,Fontgrave,44.548,4.800\nv,Village,44.552,4.807\ng,Montélimar Gare,44.558,4.745\nd,D,44.553,4.807\n",
      "trips.txt": `route_id,service_id,trip_id,block_id\nr,both,school,\nr,both,copy,\n${kept}`,
      "stop_times.txt":
        head +
        local("school", 8) +
        local("copy", 10) +
        local("partial", 12) +
        loop +
        local("other", 10) +
        through,
    });
    const coach = feed(
      {
        ...common,
        "routes.txt": "route_id,agency_id,route_short_name,route_type\nd,A,D35,200\n",
        "stops.txt": `${stops}a,A,44.5481,4.800\nb,B,44.552,4.807\nc,C,44.558,4.745\nd,D,44.553,4.807\n`,
        "trips.txt":
          "route_id,service_id,trip_id\nd,both,regional\nd,one,fridayOff\nd,both,restricted\n",
        "stop_times.txt":
          head +
          call("regional", "a", 1, "10:57") +
          call("regional", "d", 2, "11:00") +
          call("regional", "c", 4, "11:15") +
          call("regional", "b", 3, "11:00") +
          call("fridayOff", "a", 1, "12:57") +
          call("fridayOff", "b", 2, "13:00") +
          call("fridayOff", "c", 3, "13:15") +
          call("restricted", "a", 1, "12:57") +
          call("restricted", "b", 2, "13:00", 1) +
          call("restricted", "c", 3, "13:15"),
      },
      "drome",
    );
    run(
      zip,
      "--first-day",
      "2027-01-07",
      "--days",
      "2",
      "--not-in",
      coach,
      "--not-in-m",
      "100",
      "--not-in-bus-line",
      "35@A",
    );
    expect(out("trips.txt")).toBe(`route_id,service_id,trip_id,block_id\nr,both,school,\n${kept}`);
    expect(out("stop_times.txt")).toBe(
      head + local("school", 8) + local("partial", 12) + loop + local("other", 10) + through,
    );
  });

  it("leaves out the trains that another publisher's file has whole, by where they stop", () => {
    const calendar = FILES["calendar.txt"];
    const head = "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n";
    const at = (trip: string, minute: number, ...stops: string[]) =>
      stops.map((s, i) => `${trip},8:${minute + i}0:00,8:${minute + i}0:00,${s},${i}\n`).join("");
    const agency = (zone: string) =>
      `agency_id,agency_name,agency_url,agency_timezone\nA,A,https://a,${zone}\n`;
    const routes = (id: string) =>
      `route_id,agency_id,route_short_name,route_type\n${id},A,S91,106\n${id}bus,A,1,3\n`;
    const stops = "stop_id,stop_name,stop_lat,stop_lon\n";
    const theirs = {
      "agency.txt": agency("Europe/Bratislava"),
      "calendar.txt": calendar,
      "routes.txt": routes("x"),
      // (its train goes on to z; a's platforms are two stops; "far" is one of our ids, elsewhere)
      "stops.txt": `${stops}a1,A,48.7,17.1\na2,A,48.7005,17.1\nb,B,48.8,17.2\nz,Z,48.9,17.3\nfar,Far,40,10\n`,
      "trips.txt": "route_id,service_id,trip_id\nx,now,1\nxbus,now,2\n",
      "stop_times.txt": head + at("1", 0, "a1", "b", "z") + at("2", 3, "a1", "b"),
    };
    const other = feed(theirs, "other");
    const zip = feed({
      "agency.txt": agency("Europe/Prague"),
      "calendar.txt": calendar,
      "routes.txt": routes("r"),
      "stops.txt": `${stops}A,A,48.7015,17.1\nB,B,48.8,17.203\nfar,C,48.9,17.31\n`, // 167, 220 and 731 m
      "trips.txt":
        "route_id,service_id,trip_id\nr,now,same\nrbus,now,bus\nr,now,further\nr,now,likeBus\n",
      "stop_times.txt":
        head +
        at("same", 0, "A", "B") +
        at("bus", 0, "A", "B") + // a bus at the train's minutes
        at("further", 0, "A", "B", "far") +
        at("likeBus", 3, "A", "B"), // a train at the bus's
    });
    const args = ["--first-day", "2026-12-10", "--days", "10", "--not-in", other];
    const kept = () =>
      out("trips.txt")
        .trim()
        .split("\n")
        .slice(1)
        .map((l) => l.split(",")[2]);
    expect(run(zip, ...args, "--not-in-m", "300")).toContain("1 trips left out");
    expect(kept()).toEqual(["bus", "further", "likeBus"]);
    run(zip, ...args, "--not-in-m", "100");
    expect(kept()).toHaveLength(4);
    // without the metres only the same ids are the same stops
    run(zip, ...args);
    expect(kept()).toHaveLength(4);
    rmSync(join(dir, "other"), { recursive: true });
    feed({ ...theirs, "agency.txt": agency("Europe/London") }, "other");
    expect(run(zip, ...args, "--not-in-m", "300")).toContain("all trips kept");
    expect(kept()).toHaveLength(4);
  });

  it("leaves out a trip that people stay on from or to only if one trip there has those rides too", () => {
    // from a at :00 over b at :10 and c at :20 to d at :30
    const at = (trip: string, hour: number, stops: string, noBoarding = "", noLeaving = "") =>
      [...stops].map((s) => {
        const time = `${hour}:${"abcd".indexOf(s)}0:00`;
        return `${trip},${time},${time},${s},${"abcd".indexOf(s)},${+noBoarding.includes(s)},${+noLeaving.includes(s)}`;
      });
    const file = (trips: string[], times: string[]) => ({
      "calendar.txt": FILES["calendar.txt"],
      "routes.txt": "route_id,agency_id,route_short_name,route_type\nr,A,S9,2\n",
      "stops.txt":
        "stop_id,stop_name,stop_lat,stop_lon\na,A,48,17\nb,B,49,17\nc,C,50,17\nd,D,51,17\n",
      "trips.txt": ["route_id,service_id,trip_id,block_id", ...trips, ""].join("\n"),
      "stop_times.txt": [
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type",
        ...times,
        "",
      ].join("\n"),
    });
    const other = feed(
      file(
        [1, 2, 3, 4, 5, 6, 7, 8, 9].map((t) => `r,now,${t},`),
        [
          ...at("1", 8, "bc"), // the second part only
          ...at("2", 9, "abc"),
          ...at("3", 10, "ab"),
          ...at("4", 10, "bc"),
          ...at("5", 11, "abc", "", "b"), // not from a to b
          ...at("6", 12, "abc", "a"), // not from a
          ...at("7", 13, "acd"), // passes b, where people get on
          ...at("8", 14, "abd"), // passes c, where people get off
          ...at("9", 15, "abc", "a"),
        ],
      ),
      "other",
    );
    const hours = [8, 9, 10, 11, 12, 13, 14, 15];
    const parts: Record<number, [string, string]> = { 13: ["abc", "cd"], 14: ["ab", "bcd"] };
    const zip = feed(
      file(
        hours.flatMap((h) => [`r,now,${h}x,${h}`, `r,now,${h}y,${h}`]),
        hours
          .flatMap((h) => {
            const [x, y] = parts[h] ?? ["ab", "bc"];
            return [...at(`${h}x`, h, x), ...at(`${h}y`, h, y)];
          })
          // (the second part is there before the first one leaves: it still comes after it)
          .map((row) => row.replace("15y,15:10:00", "15y,14:55:00")),
      ),
    );
    run(zip, "--first-day", "2026-12-10", "--days", "10", "--not-in", other);
    expect(out("trips.txt").match(/\d+[xy]/g)).toEqual([
      "8x",
      "8y",
      "10x",
      "10y",
      "11x",
      "12x",
      "12y",
      "13x",
      "13y",
      "14x",
      "14y",
      "15x",
      "15y",
    ]);
  });

  it("keeps all trips when the other file can't be read", () => {
    const zip = feed(FILES);
    const other = join(dirname(zip), "broken.gtfs.zip");
    writeFileSync(other, "no zip");
    const days = ["--first-day", "2026-12-10", "--days", "10"];
    run(zip, ...days);
    const all = out("trips.txt");
    expect(run(zip, ...days, "--not-in", other)).toContain("all trips kept, broken.gtfs.zip");
    expect(out("trips.txt")).toBe(all);
  });

  it.each(["\n", "\r\n"])("reads files with an empty line (%j)", (end) => {
    const stopTimes = [
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence",
      "t1 ,08:00:00,08:00:00,s1,1",
      "",
      "t1,08:10:00,08:10:00,s2,2",
      "",
      "",
    ].join(end);
    const zip = feed({ ...FILES, "stop_times.txt": stopTimes });
    run(zip, "--first-day", "2026-12-10", "--days", "10");
    expect(out("stop_times.txt").match(/^t1,/gm)).toHaveLength(2);
  });

  // Belgrade's routes.txt ends with one, and the feed couldn't be prepared
  it.each(["\n", "\r\n"])("reads every file of a feed with empty lines as without (%j)", (end) => {
    const options = ["--first-day", "2026-12-10", "--days", "10", "--same-trips", "merge"];
    const files: Record<string, string> = {
      ...FILES,
      "transfers.txt": "from_stop_id,to_stop_id,transfer_type,min_transfer_time\ns1,s2,2,180\n",
    };
    // (its quoted fields go over two lines, which are rows of their own here)
    files["stop_times.txt"] = files["stop_times.txt"]?.replace(/"[^"]*"/g, "") ?? "";
    // the same trip on other days
    files["trips.txt"] += "r1,now,t8,Bonn\nr1,extra,t9,Bonn\n";
    for (const t of ["t8", "t9"]) {
      files["stop_times.txt"] += `${t},09:00:00,09:00:00,s1,1,\n${t},09:10:00,09:10:00,s2,2,\n`;
    }
    const results = [];
    for (const empty of ["", end]) {
      const text = (file: string) =>
        file.replace(/\n/g, end).replace(end, `${end}${empty}`) + empty + empty;
      const log = run(
        feed(
          Object.fromEntries(Object.entries(files).map(([name, file]) => [name, text(file)])),
          empty ? "with" : "without",
        ),
        ...options,
      );
      expect(log).toContain("1 trips left out: another one is the same");
      results.push(Object.fromEntries(Object.keys(files).map((name) => [name, out(name)])));
    }
    expect(results[1]).toEqual(results[0]);
    expect(out("trips.txt")).toContain("t1");
  });

  it("merges a regional train that its file has under two numbers, if it is one all the way", () => {
    const trip = (id: string, number: string, route = "s10") => `${route},now,${id},${number},B`;
    const calls = (id: string, ...stops: string[]) =>
      stops.map((s, i) => `${id},08:0${i}:00,08:0${i}:00,${s},${i + 1}\n`).join("");
    const zip = feed({
      ...FILES,
      "routes.txt":
        "route_id,agency_id,route_short_name,route_type\ns10,A,S10,2\ns35,A,S35,2\nec,A,EC,102\n",
      "trips.txt": [
        "route_id,service_id,trip_id,trip_short_name,trip_headsign",
        ...[trip("one", "2056"), trip("two", "3855"), trip("fast", "3857")],
        // another line's name, and numbers that are on the ticket
        ...[trip("s35", "6756", "s35"), trip("ec1", "9201", "ec"), trip("ec2", "9203", "ec")],
        "",
      ].join("\n"),
      "stop_times.txt":
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
        ["one", "two", "s35", "ec1", "ec2"].map((id) => calls(id, "s1", "s2", "s3")).join("") +
        // the same first and last stop and times, but it doesn't stop in between (Vienna's S1)
        "fast,08:00:00,08:00:00,s1,1\nfast,08:02:00,08:02:00,s3,3\n",
    });
    const days = ["--first-day", "2026-12-10", "--days", "10", "--same-trips"];
    const left = () => out("trips.txt").match(/(?<=,now,)\w+/g);
    run(zip, ...days, "merge");
    expect(left()).toEqual(["one", "two", "fast", "s35", "ec1", "ec2"]);
    expect(run(zip, ...days, "any-number")).toContain("1 trips left out");
    expect(left()).toEqual(["one", "fast", "s35", "ec1", "ec2"]);
    expect(out("stop_times.txt")).not.toContain("two,");
  });

  // Lille–Antwerp: SNCF's file has the train as 19743 every day, and the boards know the copy by its number
  it("keeps a train's number on the days when it has no other", () => {
    const trips = (...rows: string[]) =>
      ["route_id,service_id,trip_id,trip_short_name", ...rows, ""].join("\n");
    const zip = feed({
      ...FILES,
      "routes.txt": "route_id,agency_id,route_short_name,route_type\ns10,A,S10,2\n",
      "calendar.txt": `${FILES["calendar.txt"]}ends,0,0,0,0,1,1,0,20261201,20270301\n`,
      "trips.txt": trips(
        ...["s10,now,long,744", "s10,ends,both,19743", "s10,extra,other,744"],
        ...["s10,ends,again,19743"],
      ),
      "stop_times.txt":
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
        ["long", "both", "other", "again"]
          .map((id) => `${id},08:00:00,08:00:00,s1,1\n${id},08:09:00,08:09:00,s2,2\n`)
          .join(""),
    });
    const days = ["--first-day", "2026-12-10", "--days", "10"];
    const log = run(zip, ...days, "--same-trips", "any-number");
    expect(log).toContain("2 trips left out");
    // Monday to Friday under the one number, and the other one's Friday isn't there twice
    expect(out("trips.txt")).toMatch(/^s10,now,long,744\ns10,same-trips-0,both,19743$/m);
    const saturdays = ["20261205", "20261212", "20261219", "20261226"];
    expect(out("calendar_dates.txt").match(/(?<=^same-trips-0,)\d+/gm)).toEqual(saturdays);
  });

  it("keeps each shape once, and only those of the imported trips", () => {
    const head = "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n";
    const shape = (id: string, lat = "50.1") => `${id},50.0,8.0,1\n${id},${lat},8.1,2\n`;
    const zip = feed({
      ...FILES,
      "trips.txt":
        "route_id,service_id,trip_id,shape_id\nr1,now,t1,a\nr1,now,t2,copy\n" +
        "r1,now,t3,other\nr1,later,t9,old\nr1,now,t5,missing\nr1,now,t6,\n",
      "shapes.txt":
        head + shape("a") + shape("old", "50.2") + shape("copy") + shape("other", "50.3"),
    });
    const log = run(zip, "--first-day", "2026-12-10", "--days", "10");
    expect(log).toContain("shapes.txt: 2 of 4 shapes are used and no copies");
    expect(out("shapes.txt")).toBe(head + shape("a") + shape("other", "50.3"));
    expect(out("trips.txt")).toBe(
      "route_id,service_id,trip_id,shape_id\nr1,now,t1,a\nr1,now,t2,a\n" +
        "r1,now,t3,other\nr1,now,t5,missing\nr1,now,t6,\n",
    );
  });

  describe("trips that are the same on other days", () => {
    const days = ["--first-day", "2026-12-10", "--days", "10", "--same-trips", "merge"];
    const calendar =
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
      "mo,1,0,0,0,0,0,0,20261201,20261231\ntu,0,1,0,0,0,0,0,20261201,20261231\n" +
      "motu,1,1,0,0,0,0,0,20261201,20261231\nwe,0,0,1,0,0,0,0,20261201,20261231\n";
    const head = "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_headsign\n";
    const calls = (trip: string, second = "8:10:00", sign = "") =>
      `${trip},8:00:00,8:00:00,s1,1,${sign}\n${trip},${second},${second},s2,2,${sign}\n`;
    type Trips = Record<string, [string, string, string]>;
    /** `trips`: [service, columns of trips.txt, its calls] by id. */
    const merged = (trips: Trips, more = {}) => {
      const zip = feed({
        ...FILES,
        "calendar.txt": calendar,
        "calendar_dates.txt": "service_id,date,exception_type\nmo,20261214,2",
        "stops.txt": `${FILES["stops.txt"]}s3,Three,50.2,7.2\n`,
        "trips.txt": `route_id,service_id,trip_id,trip_headsign,wheelchair_accessible,block_id,vehicle\n${Object.entries(
          trips,
        )
          .map(([id, [service, rest]]) => `r1,${service},${id},${rest}\n`)
          .join("")}`,
        "stop_times.txt":
          head +
          Object.values(trips)
            .map((t) => t[2])
            .join(""),
        ...more,
      });
      const log = run(zip, ...days);
      const left = out("trips.txt")
        .trim()
        .split("\n")
        .slice(1)
        .map((l) => l.split(",").slice(1, 3));
      return { log, left };
    };

    it.each([
      ["its service's last day", "mo,20261214,2\n", "b"],
      // (not that of a cancellation)
      ["an exception's day too", "we,20270701,1\nmo,20270801,2\n", "c"],
    ])("become the one that ends last, by %s", (_, dates, stays) => {
      const { left } = merged(
        {
          a: ["mo", "Eu,1,,", calls("a")],
          b: ["tu", "Eu,1,,", calls("b")],
          c: ["we", "Eu,1,,", calls("c")],
        },
        {
          "calendar.txt": calendar
            .replace(/^mo.*$/m, "mo,1,0,0,0,0,0,0,20261201,20261214")
            .replace(/^tu.*$/m, "tu,0,1,0,0,0,0,0,20261201,20270630"),
          "calendar_dates.txt": `service_id,date,exception_type\n${dates}`,
        },
      );
      expect(left).toEqual([["same-trips-0", stays]]);
    });

    it("become the first of them, on the days of all", () => {
      const { log, left } = merged({
        a: ["mo", "Eu,1,,v1", calls("a")],
        b: ["tu", "Eu,1,,v2", calls("b")],
        c: ["we", "Eu,1,,v3", calls("c")],
      });
      expect(log).toContain("2 trips left out: another one is the same");
      expect(left).toEqual([["same-trips-0", "a"]]);
      expect(out("stop_times.txt")).toBe(head + calls("a"));
      // (without 14 December, a week on either side of the ten days)
      const on = ["1208", "1209", "1215", "1216", "1207", "1221", "1222", "1223"].sort();
      expect(out("calendar_dates.txt")).toBe(
        "service_id,date,exception_type\nmo,20261214,2\n" +
          on
            .filter((d) => d >= "1203" && d <= "1227")
            .map((d) => `same-trips-0,2026${d},1\n`)
            .join(""),
      );
      expect(out("calendar.txt")).toBe(calendar);
    });

    it("take a service that has their days already", () => {
      const all = { "calendar_dates.txt": "service_id,date,exception_type\n" };
      const two = { a: ["mo", "Eu,1,,", calls("a")], b: ["tu", "Eu,1,,", calls("b")] };
      expect(merged(two as Trips, all).left).toEqual([["motu", "a"]]);
    });

    it("are left out as copies on the same days", () => {
      const two = { a: ["mo", "Eu,1,,", calls("a")], b: ["mo", "Eu,1,,", calls("b")] };
      expect(merged(two as Trips).left).toEqual([["mo", "a"]]);
    });

    it("get their days before an empty last line, where MOTIS stops reading", () => {
      merged(
        { a: ["mo", "Eu,1,,", calls("a")], b: ["we", "Eu,1,,", calls("b")] },
        { "calendar_dates.txt": "service_id,date,exception_type\ntu,20261215,2\n\n" },
      );
      expect(out("calendar_dates.txt")).toMatch(/^same-trips-0,20261209,1$/m);
      expect(out("calendar_dates.txt")).not.toContain("\n\n");
    });

    it("stay when a passenger could notice a difference", () => {
      const { left } = merged({
        a: ["mo", "Eu,1,,", calls("a")],
        sign: ["tu", "Lyon,1,,", calls("sign")],
        wheelchair: ["tu", "Eu,2,,", calls("wheelchair")],
        later: ["tu", "Eu,1,,", calls("later", "8:11:00")],
        at_stops: ["tu", "Eu,1,,", calls("at_stops", "8:10:00", "Gare")],
        none: ["tu", "Eu,1,,", ""],
      });
      expect(left).toHaveLength(6);
    });

    it.each([
      ["a bus's", "10,3", ["a"]],
      ["a tram's", "10,900", ["a"]],
      ["that of a bus whose line has no name", ",3", ["a", "b"]],
      ["that of a bus on line ?", "?,3", ["a", "b"]],
      ["a train's", "RE1,2", ["a", "b"]],
      ["a train's with its class", "S1,109", ["a", "b"]],
    ])("may have another number of their own: %s", (_, line, stay) => {
      merged(
        { a: ["mo", "", calls("a")], b: ["tu", "", calls("b")] },
        {
          "routes.txt": `route_id,route_short_name,route_type\nr1,${line}\n`,
          "trips.txt": "route_id,service_id,trip_id,trip_short_name\nr1,mo,a,801\nr1,tu,b,904\n",
        },
      );
      const left = out("trips.txt").trim().split("\n").slice(1);
      expect(left.map((l) => l.split(",")[2])).toEqual(stay);
    });

    it("stay when another row names them, or when they share a block", () => {
      const trips = {
        a: ["mo", "Eu,1,,", calls("a")],
        named: ["tu", "Eu,1,,", calls("named")],
        block: ["tu", "Eu,1,7,", calls("block")],
        next: ["tu", "Lyon,1,7,", calls("next", "9:00:00")],
        alone: ["tu", "Eu,1,8,", calls("alone")],
      } as Trips;
      const transfers = "from_stop_id,to_stop_id,transfer_type,from_trip_id,to_trip_id\n";
      const { left } = merged(trips, { "transfers.txt": `${transfers}s1,s2,1,named,next\n` });
      // (a block of one trip joins nothing)
      expect(left.map(([, id]) => id)).toEqual(["a", "named", "block", "next"]);
    });

    // trips of one block, joined where the next one starts at the last one's stop
    const from = (trip: string, a: string, dep: string, b: string, arr: string) =>
      `${trip},${dep},${dep},${a},1,\n${trip},${arr},${arr},${b},2,\n`;
    const there = (t: string) => from(t, "s1", "08:00:00", "s2", "08:10:00");
    const back = (t: string) => from(t, "s2", "08:15:00", "s1", "08:25:00");
    const blocks = () =>
      out("trips.txt")
        .trim()
        .split("\n")
        .slice(1)
        .map((l) => l.split(",").slice(1, 6))
        .map(([service, id, , , block]) => [service, id, block]);

    it("are merged as a whole chain, which gets a block of its own", () => {
      merged({
        a1: ["mo", "Eu,1,7,", there("a1")],
        a2: ["mo", "Lyon,1,7,", back("a2")],
        b1: ["we", "Eu,1,8,", there("b1")],
        b2: ["we", "Lyon,1,8,", back("b2")],
        // on Wednesday it must not be the next one of a1
        other: ["we", "Ulm,1,7,", from("other", "s2", "08:12:00", "s3", "08:20:00")],
      });
      expect(blocks()).toEqual([
        ["same-trips-0", "a1", "same-trips-0"],
        ["same-trips-0", "a2", "same-trips-0"],
        ["we", "other", "7"],
      ]);
    });

    it("stay when people can stay seated on one day only, or to another trip", () => {
      const { left } = merged({
        a1: ["mo", "Eu,1,7,", there("a1")],
        a2: ["mo", "Lyon,1,7,", back("a2")],
        // on its own
        b1: ["we", "Eu,1,8,", there("b1")],
        // another next trip
        c1: ["tu", "Eu,1,9,", there("c1")],
        c2: ["tu", "Ulm,1,9,", back("c2")],
        // the next trip runs on one of its two days
        d1: ["motu", "Eu,1,10,", there("d1")],
        d2: ["tu", "Lyon,1,10,", back("d2")],
      });
      expect(left).toHaveLength(7);
    });

    // (people stay seated from a1 to a2, so on Wednesdays b1 isn't the same)
    it.each([
      ["a time has no seconds", "a2,10:05,10:05,s2,1,\na2,10:15,10:15,s3,2,\n", "7", ""],
      [
        "the next trip has no departure at its first stop",
        "a2,08:15:00,,s2,1,\na2,08:25:00,08:25:00,s3,2,\n",
        "7",
        "",
      ],
      [
        "a trip calls at a stop that isn't in the file",
        back("a2"),
        "7",
        "08:12:00,08:12:00,gone,3,",
      ],
      ["their block has blanks behind its name", back("a2"), "7 ", ""],
    ])("stay when people can stay seated, also where %s", (_, a2, block, more) => {
      const end = (t: string) => (more ? `${t},${more}\n` : "");
      const { left } = merged({
        a1: ["mo", "Eu,1,7,", there("a1") + end("a1")],
        a2: ["mo", `Lyon,1,${block},`, a2],
        b1: ["we", "Eu,1,,", there("b1") + end("b1")],
      });
      expect(left).toHaveLength(3);
    });

    it("are merged when the trips of their block aren't joined", () => {
      merged({
        a: ["mo", "Eu,1,7,", there("a")],
        far: ["mo", "Ulm,1,7,", from("far", "s3", "09:00:00", "s1", "09:10:00")],
        b: ["we", "Eu,1,,", there("b")],
      });
      expect(blocks()).toEqual([
        ["same-trips-0", "a", ""],
        ["mo", "far", "7"],
      ]);
    });

    it.each(["", "\n"])("get their days in a calendar_dates.txt that is empty (%j)", (empty) => {
      const { left } = merged(
        { a: ["mo", "Eu,1,,", calls("a")], b: ["we", "Eu,1,,", calls("b")] },
        { "calendar_dates.txt": empty },
      );
      expect(left).toEqual([["same-trips-0", "a"]]);
      expect(out("calendar_dates.txt")).toMatch(
        /^service_id,date,exception_type\nsame-trips-0,20261207,1\nsame-trips-0,20261209,1\n/,
      );
    });

    it("stay without a first day", () => {
      const trips = "route_id,service_id,trip_id\nr1,now,a\nr2,now,b\nr2,past,c\n";
      const zip = feed({ ...FILES, "trips.txt": trips });
      run(zip, "--drop-line", "ICE@A", "--same-trips", "merge");
      expect(out("trips.txt")).toBe(trips.replace("r1,now,a\n", ""));
    });

    it("stay when the feed can't be merged, and the feed is whole", () => {
      const { log, left } = merged(
        { a: ["mo", "Eu,1,,", calls("a")], b: ["we", "Eu,1,,", calls("b")] },
        { "calendar_dates.txt": "service_id,date,exception_type\nsame-trips-0,20261214,1\n" },
      );
      expect(log).toContain("stay as they are");
      expect(left).toHaveLength(2);
      expect(readdirSync(join(dir, "out")).filter((f) => f.endsWith(".new"))).toEqual([]);
    });
  });

  it("trims headsigns, and MOTIS shows the last stop where there are only blanks", () => {
    const trips = (...signs: string[]) =>
      `route_id,service_id,trip_id,trip_headsign\n${signs.map((s, i) => `r1,now,t${i},${s}\n`).join("")}`;
    const zip = feed({ ...FILES, "trips.txt": trips("      ", "Zemun ", '" Lyon, Gare"', "Eu") });
    run(zip);
    expect(out("trips.txt")).toBe(trips("", "Zemun", '"Lyon, Gare"', "Eu"));
  });

  it("empties a stop's own headsign of blanks, which MOTIS shows instead of the trip's", () => {
    const calls = (...signs: string[]) =>
      `trip_id,departure_time,stop_id,stop_sequence,stop_headsign\n${signs.map((s, i) => `t1,8:0${i}:00,s1,${i},${s}\n`).join("")}`;
    const stopTimes = (...signs: string[]) => ({ ...FILES, "stop_times.txt": calls(...signs) });
    run(
      feed(stopTimes(" ", '" "', "Eu", " Lyon", "", '"Köln, Hbf"')),
      "--first-day",
      "2026-12-10",
      "--days",
      "10",
    );
    expect(out("stop_times.txt")).toBe(calls("", "", "Eu", " Lyon", "", '"Köln, Hbf"'));
  });

  it("keeps a row in another encoding as it is", () => {
    const head = "trip_id,departure_time,stop_id,stop_sequence,stop_headsign,note\n";
    const text = Buffer.from(`${head}t1,8:00:00,s1,1, ,Köln\nt1,8:10:00,s2,2, ,x\n`, "latin1");
    run(feed({ ...FILES, "stop_times.txt": text }), "--first-day", "2026-12-10", "--days", "10");
    expect(out("stop_times.txt")).toBe(text.toString().replace(" ,x", ",x"));
  });

  it("leaves out headsigns that are codes, and MOTIS shows the last stop", () => {
    const codes = ["5802", "R462-03-R", "S1-1 7h49 13", "310_1-4_Retour", "HLP_L6_S_FDS_ALLER_1"];
    codes.push("Aller", "RETOUR");
    const places = [
      "Lyon",
      "7h05 NIORT - LA ROCHELLE",
      "112S01A_1 - POITIERS - CHATELLERAULT",
      "1704 - Terminal Roulier",
      "Eu",
      "HÍ",
      "Place Darche Mercy-E1S",
      "Allerheiligen",
      "100 Vjetori",
      "ZI SUD_4TILLEULS",
      "Gare Quai A1",
      '"St-Denis, ""Mairie"" 2"',
      "Аэропорт 2",
      "",
    ];
    const trips = (signs: string[]) =>
      `route_id,service_id,trip_id,trip_headsign,block_id\n${signs.map((s, i) => `r3,now,t${i},${s},b\n`).join("")}`;
    const zip = feed({ ...FILES, "trips.txt": trips([...codes, ...places]) });
    const log = run(zip);
    expect(out("trips.txt")).toBe(trips([...codes.map(() => ""), ...places]));
    expect(log).toContain(`${codes.length} trips have a code as headsign`);
  });

  describe("a night bus in two service days", () => {
    type Trip = {
      id: string;
      on: string; // the service: December days, "10,11"
      calls: string[]; // "stop time"
      line?: string;
      direction?: string;
      block?: string;
      wheelchair?: string;
      pickup?: string; // the whole trip's, a column of MOTIS' own
    };
    const bus = (id: string, on: string, hour: number, more: Partial<Trip> = {}): Trip => ({
      id,
      on,
      calls: [`a ${hour}:54:00`, `b ${hour + 1}:10:30`],
      ...more,
    });
    /** Which trips run on which days of December then ("late 10 11"), and the log. */
    function runs(
      trips: Trip[],
      more: Record<string, string> = {},
      window = ["2026-12-10", "10"],
      month = "202612",
    ) {
      rmSync(join(dir, "feed"), { recursive: true, force: true });
      const services = [...new Set(trips.map((t) => t.on))];
      const log = run(
        feed({
          "agency.txt": FILES["agency.txt"],
          "routes.txt": "route_id,agency_id,route_short_name,route_type\nr,A,N1,3\nq,A,N2,3\n",
          "stops.txt":
            "stop_id,stop_name,stop_lat,stop_lon\na,A,51.5,0\nb,B,51.51,0\nc,C,51.52,0\n",
          "calendar_dates.txt": `service_id,date,exception_type\n${services
            .flatMap((s, i) => s.split(",").map((d) => `s${i},${month}${d},1\n`))
            .join("")}`,
          "trips.txt": `route_id,service_id,trip_id,direction_id,block_id,wheelchair_accessible,pickup_type\n${trips
            .map(
              (t) =>
                `${t.line ?? "r"},s${services.indexOf(t.on)},${t.id},${t.direction ?? 0},${t.block ?? ""},${t.wheelchair ?? ""},${t.pickup ?? ""}\n`,
            )
            .join("")}`,
          "stop_times.txt": `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${trips
            .flatMap((t) =>
              t.calls.map((c, i) => {
                const [stop, time] = c.split(" ");
                return `${t.id},${time},${time},${stop},${i + 1}\n`;
              }),
            )
            .join("")}`,
          ...more,
        }),
        "--first-day",
        window[0] ?? "",
        "--days",
        window[1] ?? "",
      );
      const rows = (name: string) =>
        out(name)
          .trim()
          .split("\n")
          .slice(1)
          .map((l) => l.split(","));
      const days = rows("calendar_dates.txt");
      const left = rows("trips.txt").map(([, service, id]) =>
        [id, ...days.filter(([s]) => s === service).map(([, d]) => d?.slice(6))].join(" "),
      );
      const called = new Set(rows("stop_times.txt").map(([id]) => id));
      expect([...called].sort()).toEqual(left.map((l) => l.split(" ")[0]).sort());
      return { left, log };
    }

    it("runs once, in the service day before", () => {
      const { left, log } = runs([bus("late", "10,11", 25), bus("early", "11,12", 1)]);
      expect(left).toEqual(["late 10 11"]);
      expect(log).toContain(
        "1 trips on 2026-12-11 left out, 2 in all nights, that also run in the service day before: lines N1\n",
      );
    });

    it("keeps the next day's in the nights that the day before doesn't have", () => {
      // on the 11th it is the late trip of the 10th; that one doesn't run on the 13th
      const { left } = runs([bus("late", "10", 25), bus("early", "11,14", 1)]);
      expect(left).toEqual(["late 10", "early 14"]);
      // the late trip of the 11th is another night's
      expect(runs([bus("late", "11", 25), bus("early", "11", 1)]).left).toEqual([
        "late 11",
        "early 11",
      ]);
    });

    it("keeps two that aren't the same to the second, at every stop, on one line and in one direction", () => {
      const late = bus("late", "10", 25);
      const others: Record<string, Trip> = {
        second: { ...bus("early", "11", 1), calls: ["a 1:54:00", "b 2:10:31"] },
        stop: { ...bus("early", "11", 1), calls: ["a 1:54:00", "c 2:10:30"] },
        shorter: { ...bus("early", "11", 1), calls: ["a 1:54:00"] },
        longer: { ...bus("early", "11", 1), calls: ["a 1:54:00", "b 2:10:30", "c 9:00:00"] },
        line: bus("early", "11", 1, { line: "q" }),
        direction: bus("early", "11", 1, { direction: "1" }),
        // (the late one may be no use to somebody)
        wheelchair: bus("early", "11", 1, { wheelchair: "1" }),
        pickup: bus("early", "11", 1, { pickup: "2" }),
      };
      for (const [what, early] of Object.entries(others))
        expect(runs([late, early]).left, what).toEqual(["late 10", "early 11"]);
      // one that comes from the evening isn't the one that starts at midnight, and one without a time isn't known
      const evening = { ...late, calls: ["c 23:50:00", ...late.calls] };
      expect(runs([evening, bus("early", "11", 1)]).left).toHaveLength(2);
      const untimed = (hour: number) => [`a ${hour}:54:00`, "c ", `b ${hour + 1}:10:30`];
      expect(
        runs([
          { ...late, calls: untimed(25) },
          { ...bus("early", "11", 1), calls: untimed(1) },
        ]).left,
      ).toHaveLength(2);
    });

    it("keeps a trip that calls at no stop, or at an hour that is none", () => {
      const late = (call: string): Trip => ({
        ...bus("late", "10", 25),
        calls: ["a 25:54:00", call, "b 26:10:30"],
      });
      const early = (call: string): Trip => ({
        ...bus("early", "11", 1),
        calls: ["a 1:54:00", call, "b 2:10:30"],
      });
      expect(runs([late("c 26:00:00"), early("c 2:00:00")]).left).toEqual(["late 10"]);
      // no stop isn't stop 0, and two calls without a stop needn't be at the same one
      expect(runs([late(" 26:00:00"), early("0 2:00:00")]).left).toHaveLength(2);
      expect(runs([late(" 26:00:00"), early(" 2:00:00")]).left).toHaveLength(2);
      const { left, log } = runs([late("c 240000000:00:00"), early("c 2:00:00")]);
      expect(left).toHaveLength(2);
      expect(log).not.toContain("no night's trips are compared");
      // a last line that is cut off is a call too
      const cut = (end: string) =>
        runs([bus("l", "10", 25), bus("e", "11", 1)], {
          "stop_times.txt":
            "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
            `l,25:54:00,25:54:00,a,1\nl,26:10:30,26:10:30,b,2\ne,1:54:00,1:54:00,a,1\ne,2:10:30,2:10:30,b,2\n${end}`,
        }).left;
      expect(cut("")).toEqual(["l 10"]);
      expect(cut("e")).toHaveLength(2);
    });

    it("keeps two real buses at the same time", () => {
      // of one service day
      const twice = [bus("a1", "10", 25), bus("a2", "10", 25)];
      expect(runs(twice).left).toEqual(["a1 10", "a2 10"]);
      expect(runs([bus("b1", "11", 1), bus("b2", "11", 1)]).left).toEqual(["b1 11", "b2 11"]);
      // one for one: the late trip is only one of the two
      expect(runs([bus("a1", "10", 25), bus("b1", "11", 1), bus("b2", "11", 1)]).left).toEqual([
        "a1 10",
        "b2 11",
      ]);
      expect(runs([...twice, bus("b1", "11", 1), bus("b2", "11", 1)]).left).toEqual([
        "a1 10",
        "a2 10",
      ]);
    });

    it("leaves out a vehicle's run only as a whole", () => {
      const run2 = (id: string, on: string, hour: number, block: string): Trip => ({
        ...bus(id, on, hour, { block }),
        calls: [`b ${hour + 1}:20:00`, `a ${hour + 1}:40:00`],
      });
      const late = [bus("l1", "10", 25, { block: "x" }), run2("l2", "10", 25, "x")];
      const early = [bus("e1", "11", 1, { block: "y" }), run2("e2", "11", 1, "y")];
      expect(runs([...late, ...early]).left).toEqual(["l1 10", "l2 10"]);
      // people stay seated from e1 to a trip that the day before doesn't have
      const goesOn = { ...bus("e3", "11", 5, { block: "y" }) };
      expect(runs([...late, ...early, goesOn]).left).toHaveLength(5);
      // (on a day without it they go)
      expect(runs([...late, ...early, { ...goesOn, on: "12" }]).left).toEqual([
        "l1 10",
        "l2 10",
        "e3 12",
      ]);
      // nor does it go when the day before has the same trips, but for two vehicles, or for none it names
      for (const block of ["z", undefined])
        expect(
          runs(
            [bus("l1", "10", 25, { block: "x" }), run2("l2", "10", 25, "z"), ...early].map((t) =>
              t.id === "l2" ? { ...t, block } : t,
            ),
          ).left,
          block,
        ).toHaveLength(4);
      // the same when a stay-seated transfer names a trip of the late vehicle: MOTIS joins its others no more
      const later = ["l3", "l4"].map((id, i) => ({
        ...run2(id, "10", 26 + i, "x"),
        calls: [`a ${27 + i}:00:00`, `a ${27 + i}:30:00`],
      }));
      const seated = "from_stop_id,to_stop_id,from_trip_id,to_trip_id,transfer_type\na,a,l3,l4,4\n";
      expect(runs([...late, ...later, ...early]).left).toHaveLength(4);
      expect(runs([...late, ...later, ...early], { "transfers.txt": seated }).left).toHaveLength(6);
      // whichever the file has first, the vehicle with both is the one that stands for both
      const other = bus("l0", "10", 25, { block: "z" });
      expect(runs([other, ...late, ...early]).left).toEqual(["l0 10", "l1 10", "l2 10"]);
      expect(runs([...late, other, ...early]).left).toHaveLength(3);
      // (each alone does)
      expect(runs([...late, bus("e1", "11", 1, { block: "y" })]).left).toEqual(["l1 10", "l2 10"]);
    });

    it("keeps a trip that another file names", () => {
      const { left } = runs([bus("late", "10", 25), bus("early", "11", 1)], {
        "frequencies.txt": "trip_id,start_time,end_time,headway_secs\nearly,1:54:00,3:54:00,1800\n",
      });
      expect(left).toEqual(["late 10", "early 11"]);
    });

    it("keeps both in the night the clocks change: 25:54 isn't 1:54 then", () => {
      const trips = [bus("late", "26,27", 25), bus("early", "27,28", 1)];
      const { left } = runs(trips, {}, ["2027-03-25", "5"], "202703");
      expect(left).toEqual(["late 26 27", "early 28"]);
    });

    it("leaves nothing out when a tenth of the day's trips would go", () => {
      const many = (id: string, on: string, hour: number, n: number) =>
        Array.from({ length: n }, (_, i) => ({
          ...bus(`${id}${i}`, on, hour),
          calls: [`a ${hour}:${10 + (i % 50)}:${10 + Math.floor(i / 50)}`, `b ${hour + 1}:59:00`],
        }));
      const { left, log } = runs([...many("l", "10", 25, 101), ...many("e", "11", 1, 101)]);
      expect(left).toHaveLength(202);
      expect(log).toContain(
        "101 trips on 2026-12-11 NOT left out, 101 on 2026-12-11 would be too many, 101 in all nights, that also run in the service day before: lines N1\n",
      );
      expect(runs([...many("l", "10", 25, 100), ...many("e", "11", 1, 100)]).left).toHaveLength(
        100,
      );
      // on any day, not only the one with the most: the 11th has 1,100 others
      const nights = [
        ...many("l", "10", 25, 102),
        ...many("e", "11", 1, 102),
        ...many("m", "11", 9, 1100),
        ...many("n", "12", 25, 101),
        ...many("f", "13", 1, 101),
      ];
      const two = runs(nights);
      expect(two.left).toHaveLength(nights.length);
      // (the first number is what the next import is compared with: always the most of any night)
      expect(two.log).toContain(
        "102 trips on 2026-12-11 NOT left out, 101 on 2026-12-13 would be too many, 203 in all",
      );
    });
  });

  describe("a stop in a wrong place", () => {
    // on one line of longitude: a degree is 111.2 km
    const PLACES: Record<string, string> = {
      a: "51.50,0",
      b: "51.51,0",
      c: "51.52,0",
      d: "51.53,0",
      wrong: "51.51,8", // 550 km east of the others
      zero: "0,0",
      near: "51.58,0", // 8 km from b
      town: "52.20,0", // 78 km from a
      town2: "52.25,0",
      townend: "52.204,0", // 400 m from town
      far: "56.00,0", // 500 km from a
      nowhere: ",",
      noPoint: "5151234,0.1",
      noPoint2: "51.51,-1234567",
    };
    type Call = [stop: string, time: string, departure?: string];
    /** The stops the trip still calls at, and the line in the log. */
    function left(calls: Call[], type = "3", more: Record<string, string> = {}) {
      rmSync(join(dir, "feed"), { recursive: true, force: true });
      const log = run(
        feed({
          "agency.txt": FILES["agency.txt"],
          "routes.txt": `route_id,agency_id,route_short_name,route_type\nr,A,1,${type}\n`,
          "trips.txt": "route_id,service_id,trip_id\nr,s,t\n",
          "stops.txt": `stop_id,stop_name,stop_lat,stop_lon\n${Object.entries(PLACES)
            .map(([id, at]) => `${id},Stop ${id},${at}\n`)
            .join("")}`,
          "stop_times.txt": `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${calls
            .map(([stop, at, on], i) => `t,${at},${on ?? at},${stop},${i * 10}\n`)
            .join("")}`,
          ...more,
        }),
      );
      const stops = out("stop_times.txt").trim().split("\n").slice(1);
      return { stops: stops.map((l) => l.split(",")[3]).join(" "), log };
    }

    it("leaves out the call there, not the trip", () => {
      const { stops, log } = left([
        ["a", "08:00:00"],
        ["wrong", "08:02:00"],
        ["c", "08:04:00"],
      ]);
      expect(stops).toBe("a c");
      expect(log).toContain(
        "1 of 3 calls left out, at 1 stops in a wrong place: Stop wrong (wrong) 553 km from Stop a, trip t",
      );
    });

    it("keeps the right stops between several wrong ones", () => {
      const line = ["a", "zero", "b", "zero", "wrong", "c", "d", "a", "b", "c"];
      const { stops, log } = left(line.map((stop, i) => [stop, `08:${10 + i}:00`]));
      expect(stops).toBe("a b c d a b c");
      expect(log).toContain("3 of 10 calls left out, at 2 stops");
    });

    it("leaves out every call at 0, 0, also when they are most of the trip", () => {
      const at = (line: string[]) => left(line.map((stop, i) => [stop, `08:${10 + i}:00`])).stops;
      expect(at(["zero", "a", "zero", "zero", "zero", "b", "zero"])).toBe("a b");
      // MOTIS takes an empty position for 0, 0
      expect(at(["a", "nowhere", "b"])).toBe("a b");
      // (a trip needs two)
      expect(at(["zero", "a", "zero"])).toBe("zero a zero");
      expect(at(["zero", "zero", "zero"])).toBe("zero zero zero");
    });

    it("leaves out a call whose position lost its decimal point", () => {
      // MOTIS cuts it to the pole, or to the other side of the world
      for (const stop of ["noPoint", "noPoint2"])
        expect(left(["a", stop, "c", "d"].map((s, i) => [s, `08:${10 + i}:00`])).stops).toBe(
          "a c d",
        );
    });

    it("leaves nothing out of a file that would lose a tenth of its calls, and names it", () => {
      const file = (trips: number) => {
        const ids = Array.from({ length: trips }, (_, i) => `t${i}`);
        const calls = ids.flatMap((id) =>
          ["a", "wrong", "c"].map((stop, i) => `${id},08:0${i}:00,08:0${i}:00,${stop},${i}\n`),
        );
        return left([], "3", {
          "trips.txt": `route_id,service_id,trip_id\n${ids.map((id) => `r,s,${id}\n`).join("")}`,
          "stop_times.txt": `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${calls.join("")}`,
        });
      };
      expect(file(100).stops.split(" ")).toHaveLength(200);
      const { stops, log } = file(101);
      expect(stops.split(" ")).toHaveLength(303);
      expect(log).toContain(
        "101 of 303 calls NOT left out, too many to be single mistakes, at 1 stops in a wrong place: Stop wrong",
      );
    });

    it("leaves a trip alone whose calls are out of reach in several places of the region", () => {
      // two lines' stops in one trip: its order is wrong, not a position
      const line = ["a", "b", "town", "c", "d", "town2", "a", "b", "c"];
      expect(left(line.map((stop, i) => [stop, `08:${10 + i}:00`])).stops).toBe(line.join(" "));
      // the same place twice can be one wrong position
      const twice = line.map((stop) => (stop === "town2" ? "town" : stop));
      expect(left(twice.map((stop, i) => [stop, `08:${10 + i}:00`])).stops).toBe("a b c d a b c");
    });

    it("finds two calls there one after the other", () => {
      const line = ["a", "b", "town", "town", "c", "d", "a", "b"];
      expect(left(line.map((stop, i) => [stop, `08:${10 + i}:00`])).stops).toBe("a b c d a b");
    });

    it("unpacks a feed whose stop_sequence is out of all bounds", () => {
      const rows = ["9000000000000000000", "1", "2"].map(
        (i, minute) => `t,08:0${minute}:00,08:0${minute}:00,a,${i}\n`,
      );
      const file = `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${rows.join("")}`;
      const { stops, log } = left([], "3", { "stop_times.txt": file });
      expect(stops).toBe("a a a");
      expect(log).toContain("no stop's position is checked");
    });

    it("finds it past midnight, without times of its own and in rows out of order", () => {
      const at = (stop: string, time: string, n: number) => `t,${time},${time},${stop},${n}\n`;
      const rows = [at("c", "24:03:00", 3), at("wrong", "", 2), at("a", "23:59:00", 1)].join("");
      const file = `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${rows}`;
      expect(left([], "3", { "stop_times.txt": file }).stops).toBe("c a");
    });

    it("finds it where a trip's rows are far apart in the file", () => {
      const at = (trip: string, stop: string, minute: number) =>
        `${trip},08:0${minute}:00,08:0${minute}:00,${stop},${minute}\n`;
      const rows = (["wrong", "a", "c"] as const).flatMap((stop, i) =>
        ["t", "u"].map((trip) => at(trip, stop, [2, 1, 3][i] as number)),
      );
      const file = `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${rows.join("")}`;
      const trips = "route_id,service_id,trip_id\nr,s,t\nr,s,u\n";
      const { stops, log } = left([], "3", { "stop_times.txt": file, "trips.txt": trips });
      expect(stops).toBe("a a c c");
      expect(log).toContain("2 of 6 calls left out, at 1 stops");
    });

    it("leaves out the first or last stop only when no plane gets there", () => {
      const ends = (first: string, last: string, minutes: string, type?: string) =>
        left(
          [
            [first, "08:00:00"],
            ["a", `08:${minutes}:00`],
            ["b", "09:01:00"],
            [last, `09:${minutes}:00`],
          ],
          type,
        ).stops;
      expect(ends("zero", "c", "05")).toBe("a b c");
      expect(ends("c", "wrong", "05")).toBe("c a b");
      // 553 km in 40 minutes, too fast for a bus: which of the two stops is wrong can't be seen
      expect(ends("wrong", "c", "40")).toBe("wrong a b c");
      // 100 km in 5 minutes
      expect(ends("town", "c", "05")).toBe("town a b c");
    });

    it("keeps the first call where the times count from it", () => {
      const calls: Call[] = [
        ["zero", "08:00:00"],
        ["a", "08:05:00"],
        ["b", "08:06:00"],
      ];
      const often = "trip_id,start_time,end_time,headway_secs\nt,08:00:00,20:00:00,600\n";
      expect(left(calls).stops).toBe("a b");
      expect(left(calls, "3", { "frequencies.txt": often }).stops).toBe("zero a b");
    });

    it.each<[string, string, Call[]]>([
      [
        "two stops in the same minute",
        "3",
        [
          ["a", "08:00:00"],
          ["near", "08:00:00"],
          ["b", "08:00:00"],
        ],
      ],
      [
        "a flight",
        "1100",
        [
          ["a", "08:00:00"],
          ["far", "09:00:00", "10:00:00"],
          ["b", "11:00:00"],
        ],
      ],
      [
        "a fast train there and back",
        "2",
        [
          ["a", "08:00:00"],
          ["town", "08:20:00"],
          ["b", "08:40:00"],
        ],
      ],
      [
        "a night train",
        "105",
        [
          ["a", "22:00:00"],
          ["far", "28:00:00", "28:30:00"],
          ["b", "34:30:00"],
        ],
      ],
      // the stops of an on-demand line, in no order: they don't fit each other either
      [
        "stops all far apart",
        "3",
        [
          ["a", "08:00:00"],
          ["far", "08:01:00"],
          ["wrong", "08:02:00"],
          ["town", "08:03:00"],
        ],
      ],
      [
        "a trip with two calls",
        "3",
        [
          ["a", "08:00:00"],
          ["wrong", "08:02:00"],
        ],
      ],
      [
        "a trip that would begin without a time",
        "3",
        [
          ["zero", "08:00:00"],
          ["a", ""],
          ["b", ""],
          ["c", "08:20:00"],
        ],
      ],
      [
        "a trip that would end without a time",
        "3",
        [
          ["a", "08:00:00"],
          ["b", ""],
          ["c", ""],
          ["wrong", "08:20:00"],
        ],
      ],
      [
        "two stops far off with time to come back from the second",
        "3",
        [
          ["a", "08:00:00"],
          ["b", "08:01:00"],
          ["c", "08:02:00"],
          ["town", "08:03:00"],
          ["townend", "08:04:00"],
          ["d", "08:40:00"],
          ["a", "08:41:00"],
          ["b", "08:42:00"],
          ["c", "08:43:00"],
        ],
      ],
      [
        "two stops far off at the start with time to leave the second",
        "3",
        [
          ["wrong", "08:00:00"],
          ["wrong", "08:01:00"],
          ["a", "18:00:00"],
          ["b", "18:01:00"],
          ["c", "18:02:00"],
          ["d", "18:03:00"],
        ],
      ],
      [
        "times that start again at midnight",
        "3",
        [
          ["a", "22:00:00"],
          ["b", "22:05:00"],
          ["c", "23:50:00"],
          ["far", "03:00:00"],
        ],
      ],
    ])("keeps %s", (_, type, calls) => {
      const { stops, log } = left(calls, type);
      expect(stops).toBe(calls.map(([stop]) => stop).join(" "));
      expect(log).not.toContain("wrong place");
    });
  });

  it.each([
    ["\n", "stops.txt: empty lines left out, MOTIS would not read the 4 rows after the first"],
    // MOTIS reads on there, with a row without values
    ["\r\n", undefined],
  ])("leaves out empty lines (%j)", (end, message) => {
    const rows = [
      "stop_id,stop_name,stop_lat,stop_lon",
      "s1,One,50,7",
      "s2,Two,50.1,7.1",
      "s3, ,50,7",
    ];
    const [head, one, two, three] = rows;
    const file = (...lines: unknown[]) => lines.map((line) => `${line}${end}`).join("");
    const log = run(
      feed({
        ...FILES,
        "stops.txt": file("", head, one, "", "", two, three, ""),
        // only at the end: nothing is lost
        "agency.txt": file("agency_id,agency_name", "A,Bus", ""),
        "feed_info.txt": "",
      }),
    );
    expect(out("stops.txt")).toBe(file(...rows));
    expect(out("agency.txt")).toBe(file("agency_id,agency_name", "A,Bus"));
    expect(log.match(/^.*empty line.*$/gm)?.map((line) => line.trim())).toEqual(
      message && [message],
    );
  });
});
