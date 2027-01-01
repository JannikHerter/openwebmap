// The feed processing tests use local fixtures. Changes to the published list only run transit-catalogue.test.ts.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clientCredits } from "../transit-credits.ts";
import {
  asked,
  feedDir,
  files,
  gtfs,
  holdRequests,
  host,
  imports,
  list,
  mainsCopy,
  mostOpen,
  open,
  python,
  root,
  run,
  SCRIPTS,
  state,
  TODAY,
  zipPath,
} from "./transit-fixture.ts";

it("takes the coaches across borders only where the countries have eu, as coaches", async () => {
  list(
    { id: "a" },
    {
      id: "c",
      country: "eu",
      bus_class: "200",
      headsigns: "none",
      replaces: { a: ["C-de"] },
      replaces_lines: { a: ["D@Kehl"] },
    },
  );
  const without = (await run(["shell"])).out;
  expect(without).toContain("feed a|");
  expect(without).not.toMatch(/feed c|prepare c|--drop/);
  const { out } = await run(["shell"], { TRANSIT_COUNTRIES: "de eu" });
  expect(out).toMatch(/^feed c\|/m);
  // whose trips the country's own file then leaves out
  expect(out).toMatch(/^prepare a\|--drop-agency\|C-de\nprepare a\|--drop-line\|D@Kehl$/m);
  expect(out).toMatch(/^prepare c\|--bus-class\|200\nprepare c\|--headsigns\|none$/m);
});

it("leaves another feed's trips out only while the file that has them too goes on", async () => {
  list({ id: "a", required: true }, { id: "b", replaces_lines: { a: ["D@Kehl"] } });
  const on = async (st: object, file: boolean) => {
    mkdirSync(feedDir(), { recursive: true });
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify(st));
    rmSync(join(feedDir(), "b.gtfs.zip"), { force: true });
    if (file) writeFileSync(join(feedDir(), "b.gtfs.zip"), "");
    const { out } = await run(["shell"], { OWM_TODAY: "2026-12-24" });
    // a country's main file keeps its copies
    expect(out).toMatch(/^keep a$/m);
    expect(out).not.toMatch(/^keep b$/m);
    return out.includes("prepare a|--drop-line|D@Kehl");
  };
  expect(await on({ b: { last_day: "2027-01-07" } }, true)).toBe(true);
  expect(await on({ b: { last_day: "2027-01-06" } }, true)).toBe(false);
  expect(await on({ b: { last_day: "2027-06-01" } }, false)).toBe(false);
  expect(await on({ b: { error: "404" } }, false)).toBe(false);
  // it begins only tomorrow, or most of its trips end in four days
  const long = { first_day: "2026-12-24", last_day: "2027-06-01", from: "2026-12-24" };
  expect(await on({ b: { ...long, trips: Array(60).fill(500) } }, true)).toBe(true);
  expect(await on({ b: { ...long, first_day: "2026-12-25" } }, true)).toBe(false);
  const fades = Array.from({ length: 60 }, (_, i) => (i < 3 ? 500 : 20));
  expect(await on({ b: { ...long, trips: fades } }, true)).toBe(false);
  // nothing downloaded here: the list alone
  expect(await on({}, false)).toBe(true);
});

it("leaves out trips that another file has only while that file is good", async () => {
  list({ id: "a", not_in: "b" }, { id: "b" });
  mkdirSync(feedDir(), { recursive: true });
  const zip = join(feedDir(), "b.gtfs.zip");
  const on = async (st: object) => {
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify({ b: st }));
    const { out } = await run(["shell"], { OWM_TODAY: "2026-12-24" });
    return out.includes(`prepare a|--not-in|${zip}\n`);
  };
  expect(await on({ last_day: "2027-06-01" })).toBe(false); // no file
  writeFileSync(zip, "");
  expect(await on({ last_day: "2027-06-01" })).toBe(true);
  expect(await on({ last_day: "2027-01-06" })).toBe(false);
  expect(await on({ first_day: "2026-12-25", last_day: "2027-06-01" })).toBe(false);
  // another publisher's file: how far apart its stops may be
  list({ id: "a", not_in: "b", not_in_m: 300 }, { id: "b" });
  writeFileSync(join(feedDir(), "state.json"), JSON.stringify({ b: { last_day: "2027-06-01" } }));
  const { out } = await run(["shell"], { OWM_TODAY: "2026-12-24" });
  expect(out).toContain(`prepare a|--not-in|${zip}\nprepare a|--not-in-m|300\n`);
});

it("merges trips that are the same on other days, but not where realtime data names them", async () => {
  const rt = "https://a.example/rt";
  const live = { rt, rt_licence: "CC-BY-4.0" };
  list(
    { id: "a" },
    { id: "b", rt },
    { id: "c", ...live, same_trips: "any-number" },
    { id: "d", ...live, rt_trips: false },
    { id: "e", same_trips: "any-number" },
    { id: "f", ...live, rt: [rt, `${rt}/vm`], rt_adapter: ["foli-alerts", "foli"] },
  );
  const { out } = await run(["shell"]);
  expect(out.match(/^prepare .*same-trips.*$/gm)).toEqual([
    "prepare a|--same-trips|merge",
    "prepare d|--same-trips|merge",
    "prepare e|--same-trips|any-number",
    "prepare f|--same-trips|merge",
  ]);
});

it("leaves out the feeds that wait for an answer, until it is a yes", async () => {
  list({ id: "a" }, { id: "b", waits_for: "transfer-times" });
  const script = join(root, "scripts/data/transit-feeds.py");
  const source = readFileSync(script, "utf8");
  for (const answer of ["False", "True"]) {
    writeFileSync(script, source.replace(/("transfer-times": )\w+/, `$1${answer}`));
    expect((await run(["shell"])).out.includes("feed b|")).toBe(answer === "True");
  }
  // a typing error doesn't switch a feed on
  list({ id: "b", waits_for: "transfer-time" });
  expect((await run(["shell"])).code).not.toBe(0);
});

it("uses a feed's realtime only once its own licence was read", async () => {
  const rt = ["https://a.example/rt.pb"];
  list({ id: "a", rt }, { id: "b", rt, rt_licence: "?" }, { id: "c", rt, rt_licence: "CC0-1.0" });
  const { out } = await run(["shell"]);
  expect(out.split("\n").filter((l) => l.startsWith("rt "))).toEqual([
    "rt c|https://a.example/rt.pb|",
  ]);
});

/** A field of a protobuf message: text or another message. */
const field = (n: number, value: string | Buffer) => {
  const b = Buffer.from(value as string);
  return Buffer.concat([Buffer.from([(n << 3) | 2, b.length]), b]);
};
/** A GTFS-RT message with one entity of these fields. */
const live = (...entity: Buffer[]) =>
  Buffer.concat([field(1, field(1, "2.0")), field(2, Buffer.concat([field(1, "e1"), ...entity]))]);
const TRIP = field(1, "t7");
const LINE = field(5, field(2, "r"));

describe("trips merged although the feed has realtime (rt_trips)", { timeout: 60_000 }, () => {
  const merged = async () => (await run(["shell"])).out.includes("prepare a|--same-trips|merge");
  const marked = () => ({ rt: [`${host}/rt`], rt_licence: "CC0-1.0", rt_trips: false as const });
  const today = { date: "2026-12-20", etag: '"1"' };

  it("goes on while its messages name only lines and stops, and when none can be read", async () => {
    list({ id: "a", ...marked() });
    files["/a.zip"] = { body: gtfs(30), ...today };
    for (const body of [
      live(field(5, LINE)),
      live(field(4, field(2, "a vehicle on no trip"))),
      Buffer.from("<html>Too many requests</html>"),
      Buffer.from(""),
      live(field(3, TRIP)).subarray(0, -2),
    ]) {
      files["/rt"] = { body };
      expect((await run(["download"])).code).toBe(0);
      expect(await merged(), body.toString()).toBe(true);
      expect((await run(["report"])).code).toBe(0);
    }
  });

  it("asks somebody to look when no message could be read for three days", async () => {
    list({ id: "a", ...marked() });
    files["/a.zip"] = { body: gtfs(30), ...today };
    files["/rt"] = { body: Buffer.from("<html>Please log in</html>") };
    const on = async (day: string) => {
      const env = { OWM_TODAY: day };
      await run(["download"], env);
      return run(["report"], env);
    };
    expect((await on("2026-12-20")).code).toBe(0);
    expect((await on("2026-12-22")).code).toBe(0);
    const late = await on("2026-12-23");
    expect(late.code).toBe(1);
    expect(late.out).toContain("a: its realtime couldn't be read since 2026-12-20");
    expect(await merged()).toBe(true);
    files["/rt"] = { body: live(field(5, LINE)) };
    await run(["imported"]);
    files["/a.zip"] = { body: gtfs(31), date: "2026-12-24", etag: '"2"' };
    expect((await on("2026-12-24")).code).toBe(0);
    expect(state().a.rt_unread).toBeUndefined();
    // not either when the file of that day breaks the import, and the one before is back
    await run(["broken", "a", "why"]);
    expect(state().a.date).toBe("2026-12-20");
    expect(state().a.rt_unread).toBeUndefined();
  });

  it.each([
    ["a delay", field(3, field(1, TRIP))],
    ["a vehicle", field(4, field(1, TRIP))],
    ["a notice", field(5, Buffer.concat([LINE, field(5, field(4, TRIP))]))],
  ])("stops for good once %s names a trip, and asks somebody to look", async (_, entity) => {
    list({ id: "a", ...marked() });
    files["/a.zip"] = { body: gtfs(30), ...today };
    files["/rt"] = { body: live(entity) };
    expect((await run(["download"])).out).toContain("a: ITS REALTIME NAMES A TRIP (e1)");
    expect(await merged()).toBe(false);
    // the next day has a new file, and no such message
    files["/a.zip"] = { body: gtfs(31), date: "2026-12-21", etag: '"2"' };
    files["/rt"] = { body: live(LINE) };
    expect((await run(["download"])).code).toBe(0);
    expect(state().a.date).toBe("2026-12-21");
    expect(await merged()).toBe(false);
    const out = join(root, "out");
    mkdirSync(out);
    const report = await run(["report", out]);
    expect(report.code).toBe(1);
    expect(report.out).toContain("a: its realtime names a trip");
    expect(readFileSync(join(out, ".stale-feeds"), "utf8")).toBe("a\n");
    // until the list is right again
    list({ id: "a", ...marked(), rt_trips: undefined });
    expect(await merged()).toBe(false);
    expect((await run(["report", out])).code).toBe(0);
    // and then the next download forgets it
    expect((await run(["download"])).code).toBe(0);
    expect(state().a.rt_names_trips).toBeUndefined();
  });

  it("reports the stops in a wrong place, and calls for a look when they are many more than before", async () => {
    list({ id: "a" }, { id: "b" });
    for (const id of ["a", "b"]) files[`/${id}.zip`] = { body: gtfs(30), ...today };
    mkdirSync(join(root, "data/transit/build"), { recursive: true });
    /** An import on a day that found so many calls in a's file: its report. */
    const imports = async (day: string, calls: number) => {
      // (the day's new file)
      files["/a.zip"] = { body: gtfs(30 + calls), date: day, etag: `"${day}"` };
      await run(["download"], { OWM_TODAY: day });
      const lines = calls
        ? `- **a**: ${calls} of 9000 calls left out, at 2 stops in a wrong place: A\n`
        : "";
      writeFileSync(join(root, "data/transit/build/misplaced.md"), lines);
      await run(["imported"], { OWM_TODAY: day });
      return run(["report"], { OWM_TODAY: day });
    };
    const first = await imports("2026-12-21", 300);
    expect(first.code, first.out).toBe(0);
    expect(first.out).toContain("- **a**: 300 of 9000 calls left out, at 2 stops");
    // a few more are the timetable's change of days
    expect((await imports("2026-12-22", 500)).code).toBe(0);
    const many = await imports("2026-12-23", 1001);
    expect(many.code, many.out).toBe(1);
    expect(many.out).toContain(
      "**a: 1001 calls at stops in a wrong place, 500 in the import before.**",
    );
    // no pull request can help it
    const trial = await run(["report"], { OWM_TODAY: "2026-12-23", TRANSIT_TRIAL: "1" });
    expect(trial.code, trial.out).toBe(0);
    // the same day's second import still compares with the day before
    expect((await imports("2026-12-23", 1001)).code).toBe(1);
    expect((await imports("2026-12-24", 1001)).code).toBe(0);
    const none = await imports("2026-12-25", 0);
    expect(none.code).toBe(0);
    expect(none.out).not.toContain("wrong place");
    expect((await imports("2026-12-26", 101)).code).toBe(1);
  });

  it("reports night trips in two service days, and calls for a look when they are many more than before", async () => {
    list({ id: "a" });
    files["/a.zip"] = { body: gtfs(30), ...today };
    mkdirSync(join(root, "data/transit/build"), { recursive: true });
    await run(["download"]);
    const imports = async (day: string, trips: number) => {
      const line = `- **a**: ${trips} trips on 2026-12-30 left out, 9000 in all nights, that also run in the service day before: lines N1`;
      writeFileSync(join(root, "data/transit/build/one-night.md"), trips ? `${line}\n` : "");
      await run(["imported"], { OWM_TODAY: day });
      const report = await run(["report"], { OWM_TODAY: day });
      expect(
        report.out.includes(
          `**Night trips in two service days**, for their publishers:\n\n${line}\n`,
        ),
      ).toBe(trips > 0);
      return report;
    };
    // (the first import with this check has nothing to compare with)
    expect((await imports("2026-12-21", 500)).code).toBe(0);
    expect((await imports("2026-12-22", 900)).code).toBe(0);
    const many = await imports("2026-12-23", 1801);
    expect(many.code, many.out).toBe(1);
    expect(many.out).toContain(
      "**a: 1801 trips of one night in two service days, 900 in the import before.**",
    );
    // a feed with both kinds is one to look at, for two reasons
    const st = state();
    st.a.misplaced = ["2026-12-23", 500, 1];
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify(st));
    writeFileSync(
      join(root, "data/transit/build/misplaced.md"),
      "- **a**: 500 of 9000 calls left out, at 2 stops in a wrong place: A\n",
    );
    const both = await run(["report"], { OWM_TODAY: "2026-12-23" });
    expect(both.out).toContain(
      "**Look at:** a (required or watched, or a new file that has lost days)\n",
    );
    expect(both.out.match(/ in the import before/g)).toHaveLength(2);
    expect((await imports("2026-12-24", 0)).code).toBe(0);
  });

  it("writes only plain characters of a message's id into the report", async () => {
    list({ id: "a", ...marked() });
    files["/a.zip"] = { body: gtfs(30), ...today };
    const entity = Buffer.concat([field(1, "x\n::error::<b>"), field(3, field(1, TRIP))]);
    files["/rt"] = { body: Buffer.concat([field(1, field(1, "2.0")), field(2, entity)]) };
    await run(["download"]);
    expect(state().a.rt_names_trips).toContain(": x_::error::_b_ in ");
  });
});

/** A zip with so many trips on a working day, a Saturday and a Sunday, all until `to`, and `rest` daily for a year. */
const week = (
  work: number,
  sat: number,
  sun: number,
  { to = "20270301", rest = 0, files = {} } = {},
) => {
  const services = {
    w: [work, "1,1,1,1,1,0,0"],
    s: [sat, "0,0,0,0,0,1,0"],
    u: [sun, "0,0,0,0,0,0,1"],
  };
  const trips = Object.entries({ ...services, r: [rest, ""] }).flatMap(([id, [n]]) =>
    Array.from({ length: n as number }, (_, i) => `r,${id},${id}${i}\n`),
  );
  const calendar = Object.entries(services).map(([id, [, on]]) => `${id},${on},20261201,${to}\n`);
  return gtfs(1, undefined, undefined, {
    "calendar.txt": `service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n${calendar.join("")}r,1,1,1,1,1,1,1,20261201,20271201\n`,
    "trips.txt": `route_id,service_id,trip_id\n${trips.join("")}`,
    ...files,
  });
};

describe("transit-feeds.py download", { timeout: 60_000 }, () => {
  const table = (id: string, name: string) =>
    python(
      "import sys,zipfile; print(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]).decode())",
      zipPath(id),
      name,
    );

  it("keeps regular and express coaches without school or on-demand variants", async () => {
    const nord = "fr-hdf-nord-1";
    const aisne = "fr-hdf-aisne";
    list({ id: nord }, { id: aisne });
    for (const [id, lines] of [
      [nord, ["904", "904S", "904E"]],
      [aisne, ["500", "500_TAD"]],
    ] as const) {
      files[`/${id}.zip`] = {
        body: gtfs(lines.length, undefined, undefined, {
          "routes.txt":
            "route_id,agency_id,route_short_name,route_type\n" +
            lines.map((line, i) => `r${i},A,${line},3\n`).join(""),
          "trips.txt": `route_id,service_id,trip_id\n${lines.map((_, i) => `r${i},d,t${i}\n`).join("")}`,
        }),
      };
    }
    const result = await run(["download"]);
    expect(state()[nord].trips[0], result.out).toBe(2);
    expect(state()[aisne].trips[0], result.out).toBe(1);
  });

  it("applies MTS holiday exceptions to winter weekdays even with the missing r", async () => {
    const id = "pt-metro-transportes-do-sul";
    list({ id });
    files[`/${id}.zip`] = {
      body: gtfs(2, undefined, undefined, {
        "__MACOSX/._agency.txt": "metadata",
        "trips.txt": "route_id,service_id,trip_id\nr,DS_inverno,t0\nr,DOM,t1\n",
        "calendar.txt":
          "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
          "DS_inverno,1,1,1,1,1,0,0,20261201,20270301\nDOM,0,0,0,0,0,0,1,20261201,20270301\n",
        "calendar_dates.txt":
          "service_id,exception_type,date\nDS_inveno,2,20261225\nDOM,1,20261225\n",
      }),
    };
    const result = await run(["download"]);
    expect(state()[id].trips.slice(0, 5), result.out).toEqual([1, 1, 1, 0, 1]);
  });

  it("keeps only usable public trips and their calls in the downloaded files", async () => {
    const ids = [
      "lv-riga",
      "es-generalitat-valenciana",
      "pl-polregio",
      "es-amb",
      "es-catalonia-intercity-bus",
    ];
    list(...ids.map((id) => ({ id })));
    const times = (ends: string[]) =>
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type\n" +
      ends
        .map((end, i) => `t${i},8:00:00,8:00:00,s1,1,0\nt${i},8:10:00,8:10:00,${end},2,0\n`)
        .join("");
    const riga = {
      "trips.txt": "route_id,service_id,trip_id,non_revenue_trip\nr,d,t0,0\nr,d,t1,1\n",
      "stop_times.txt": times(["s2", "s2"]),
    };
    files["/lv-riga.zip"] = { body: gtfs(2, undefined, undefined, riga, undefined, "gtfs (4)/") };
    files["/es-amb.zip"] = {
      body: gtfs(3, undefined, undefined, {
        "feed_info.txt": "feed_start_date,feed_end_date\n20261223,20261228\n",
        "calendar_dates.txt": "service_id,date,exception_type\nd,20261225,2\nd,20270101,1\n",
        "stop_times.txt": times(["s2", "s2"]).replace(
          "t1,8:00:00,8:00:00,s1,1,0",
          "t1,8:00:00,8:00:00,s1,1,2",
        ),
      }),
    };
    files["/es-catalonia-intercity-bus.zip"] = {
      body: gtfs(4, undefined, undefined, {
        "routes.txt":
          "route_id,agency_id,route_long_name,route_type\nr,A,Bus,3\nd,A,Bus (TAD),3\nc,A,R2 Clic.cat,3\n",
        "trips.txt": "route_id,service_id,trip_id\nr,d,t0\nr,d,t1\nd,d,t2\nc,d,t3\n",
        "nota.txt": 'route_id,trip_id,nota\nr,t1,"Reserva\nprèvia"\n',
        "stop_times.txt": times(["s2", "s2", "s2", "s2"]),
      }),
    };
    files["/es-generalitat-valenciana.zip"] = {
      body: gtfs(3, undefined, undefined, {
        "routes.txt":
          "route_id,agency_id,route_long_name,route_type\nr,A,Express (vuelta a demanda),3\nd,A,A DEMANDA,3\n",
        "trips.txt": "route_id,service_id,trip_id\nr,d,t0\nr,d,t1\nd,d,t2\n",
        "stops.txt":
          "stop_id,stop_name,stop_lat,stop_lon\ns1,A,50,8\ns2,B,50.1,8\ns3,C (a demanda),50.2,8\n",
        "stop_times.txt": times(["s2", "s3", "s2"]) + "t0,8:15:00,8:15:00,s3,3,0\n",
      }),
    };
    files["/pl-polregio.zip"] = {
      body: gtfs(4, undefined, undefined, {
        "stops.txt":
          "stop_id,stop_name,stop_lat,stop_lon,platform_code\ns1,A,50,18,\ns1a,A,50,18,1\ns2,B,50.1,18,BUS\n" +
          "s3,C,50.2,18,1\ns4,D,50.2,18,2\ns5,E,54,18,1\ns6,F,50.1,18.1,\n",
        "stop_times.txt": times(["s2", "s3", "s5", "s6"]),
      }),
    };
    const result = await run(["download"]);
    expect(state()["es-amb"].last_day, result.out).toBe("2026-12-28");
    expect(state()["es-amb"].trips.slice(0, 7)).toEqual([1, 1, 0, 1, 1, 1, 0]);
    for (const id of ids) {
      expect(state()[id]?.trips[0], result.out).toBe(1);
      expect(table(id, "stop_times.txt").trim().split(/\r?\n/).slice(1)).toEqual([
        "t0,8:00:00,8:00:00,s1,1,0",
        "t0,8:10:00,8:10:00,s2,2,0",
      ]);
      if (id === "pl-polregio") expect(table(id, "stops.txt")).not.toMatch(/s[3-6],/);
    }
    list({ id: "lv-riga" });
    files["/lv-riga.zip"] = {
      body: gtfs(2, undefined, undefined, { ...riga, "other/trips.txt": riga["trips.txt"] }),
    };
    expect((await run(["download"])).out).toContain("expected one set of GTFS tables");
    expect(state()["lv-riga"].trips[0]).toBe(1);
  });

  it("keeps STA's regional services and station parents without competing timetables or impossible buses", async () => {
    list({ id: "it-sta" });
    files["/it-sta.zip"] = {
      body: gtfs(9, undefined, undefined, {
        "routes.txt":
          "route_id,route_short_name,route_type\n3-200-S-27a-1,REG,2\n3-124-S-27a-1,REG,2\n" +
          "3-400-T-27a-1,REG,2\n5-100-N-27a-1,RE,2\na,110,3\nb,140,3\nc,811,3\n",
        "trips.txt":
          "route_id,service_id,trip_id,trip_short_name\n3-200-S-27a-1,d,train,16287\n3-124-S-27a-1,d,oebb,1827\n" +
          "3-400-T-27a-1,d,local,16243\n3-400-T-27a-1,d,through,16225\n" +
          "5-100-N-27a-1,d,trenord,2691\na,d,bus,\na,d,fast,\nb,d,trentino,\nc,d,swiss,\n",
        "stops.txt":
          "stop_id,stop_name,stop_lat,stop_lon,parent_station\nx,A,46,11,p\np,A,46,11,\ny,B,46.024,11,\nz,C,46.01,11,\n",
        // Same minute over 2.7 km even with rounding is too fast for a bus.
        "stop_times.txt":
          "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
          ["train", "oebb", "local", "through", "trenord", "bus", "fast", "trentino", "swiss"]
            .map((t) => {
              const time = t === "fast" ? "08:00:00" : "08:05:00";
              return `${t},08:00:00,08:00:00,x,1\n${t},${time},${time},y,2\n`;
            })
            .join(""),
      }),
    };
    const result = await run(["download"]);
    expect(state()["it-sta"]?.trips[0], result.out).toBe(3);
    expect(table("it-sta", "trips.txt").trim().split(/\r?\n/).slice(1)).toEqual([
      "3-200-S-27a-1,d,train,16287",
      "3-400-T-27a-1,d,local,16243",
      "a,d,bus,",
    ]);
    const stops = table("it-sta", "stops.txt");
    expect(stops).toContain("p,A,46,11,");
    expect(stops).not.toContain("z,C");
    expect(table("it-sta", "stop_times.txt").trim().split(/\r?\n/)).toHaveLength(7);
  });

  it("downloads a feed once, then asks only for a newer one", async () => {
    list({ id: "a" });
    files["/a.zip"] = { body: gtfs(30), date: "2026-12-20", etag: '"1"' };
    const first = await run(["download"]);
    expect(first.code, first.out).toBe(0);
    expect(first.out).toContain("a: new");
    expect(state().a).toMatchObject({ date: "2026-12-20", last_day: "2027-03-01", etag: '"1"' });
    expect(state().a.trips[0]).toBe(30);
    // the publisher's file time, which the import's records use
    expect(statSync(zipPath("a")).mtimeMs).toBe(Date.parse("2026-12-20"));

    expect((await run(["download"])).out).toContain("a: not modified");
    expect(asked[1]).toMatchObject({ etag: '"1"', ims: "Sun, 20 Dec 2026 00:00:00 GMT" });
    // a server that knows neither: the same bytes aren't a new file
    files["/a.zip"] = { body: files["/a.zip"]?.body as Buffer, date: "2026-12-23" };
    expect((await run(["download"])).out).toContain("a: the same file again");
    expect(statSync(zipPath("a")).mtimeMs).toBe(Date.parse("2026-12-20"));
    // another address: the file there is new, whatever its date
    files["/a2.zip"] = { body: gtfs(31), date: "2026-12-01", etag: '"1"' };
    list({ id: "a", url: `${host}/a2.zip` });
    expect((await run(["download"])).out).toContain("a: new");
    expect(asked.at(-1)).toEqual({ path: "/a2.zip", ims: undefined, etag: undefined });
  });

  it("asks a server that allows few requests no more often than its entry says", async () => {
    // (Belgium's portal: 100 requests a day)
    const known = JSON.parse(readFileSync(join(SCRIPTS, "transit-hosts.json"), "utf8"));
    expect(known["api-management-discovery-production.azure-api.net"].retries).toBe(1);
    list({ id: "a" });
    files["/a.zip"] = { body: Buffer.from(""), status: 503 };
    // (none: curl waits 10 s before each)
    const limits = { [new URL(host).host]: { downloads: 1, retries: 0 } };
    writeFileSync(join(root, "scripts/data/transit-hosts.json"), JSON.stringify(limits));
    expect((await run(["download"])).out).toContain("a: FAILED: download: curl: (22)");
    expect(asked).toHaveLength(1);
  });

  it("keeps the older file when the new one is damaged, expired or collapsed", async () => {
    list({ id: "a" }, { id: "b" });
    const good = gtfs(30);
    files["/a.zip"] = files["/b.zip"] = { body: good };
    await run(["download"]);
    const cases: [Buffer, string][] = [
      [good.subarray(0, good.length - 200), "unreadable"],
      [Buffer.from("<html>Wartung</html>"), "unreadable"],
      [gtfs(30, "20261201", "20270301", { "stop_times.txt": null }), "stop_times.txt missing"],
      [gtfs(30, "20261201", "20261222"), "expired on 2026-12-22"],
      [gtfs(30, "20261225"), "starts on 2026-12-25, the older file has 30 trips on 2026-12-23"],
      [gtfs(14), "collapsed: 14 trips"],
    ];
    for (const [body, why] of cases) {
      files["/a.zip"] = { body };
      const r = await run(["download"]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain(why);
      expect(r.out).toContain("b: the same file again");
      expect(readFileSync(zipPath("a")).equals(good)).toBe(true);
      expect(state().a.error).toContain(why);
    }
    delete files["/a.zip"];
    expect((await run(["download"])).out).toContain("a: FAILED: download: curl: (22)");
    // no service on a holiday
    const holiday = "service_id,date,exception_type\nd,20261224,2\n";
    files["/a.zip"] = { body: gtfs(30, "20261201", "20270301", { "calendar_dates.txt": holiday }) };
    expect((await run(["download"])).out).toContain("a: new");
    // half of it is still fine, and FORCE=1 takes the rest
    files["/a.zip"] = { body: gtfs(15) };
    expect((await run(["download"])).out).toContain("a: new");
    expect(state().a.error).toBeUndefined();
    files["/a.zip"] = { body: gtfs(3) };
    expect((await run(["download"], { FORCE: "1" })).out).toContain("a: new");
    expect(readdirSync(feedDir()).filter((f) => /part|head/.test(f))).toEqual([]);
  });

  it("keeps the older file for a week when the new one has lost its working days", async () => {
    // (a small one that isn't watched, and another feed in its country)
    list({ id: "a" }, { id: "b" });
    const good = week(100, 60, 40);
    files["/a.zip"] = files["/b.zip"] = { body: good };
    const on = (day: string) => run(["download"], { OWM_TODAY: day });
    await on("2026-12-23");
    await run(["imported"]);
    // as many trips as before on the other days: its busiest day is no reason
    files["/a.zip"] = { body: week(0, 60, 40) };
    const why =
      "file: lost 1000 trips on 10 of the next 14 days, the older file is used until 2026-12-31 at the latest: 2026-12-24, 2026-12-25, " +
      "2026-12-28, 2026-12-29, 2026-12-30, 2026-12-31, 2027-01-01, 2027-01-04, 2027-01-05, 2027-01-06";
    expect((await on("2026-12-24")).out).toContain(`a: FAILED: ${why}`);
    expect(readFileSync(zipPath("a")).equals(good)).toBe(true);
    const report = (env = {}) => run(["report"], { OWM_TODAY: "2026-12-24", ...env });
    const { code, out } = await report();
    expect(code).toBe(1);
    expect(out).toContain("**Look at:** a (");
    expect(out).toContain(`| ${why} |`);
    // (not the fault of a pull request)
    expect((await report({ TRANSIT_TRIAL: "1" })).code).toBe(0);
    // another such file each day, and a day without an answer, don't make the week longer
    files["/a.zip"] = { body: week(9, 60, 41) };
    expect((await on("2026-12-28")).out).toContain("is used until 2026-12-31 at the latest");
    delete files["/a.zip"];
    expect((await on("2026-12-29")).out).toContain("a: FAILED: download");
    files["/a.zip"] = { body: week(8, 60, 41) };
    expect((await on("2026-12-30")).out).toContain("is used until 2026-12-31 at the latest");
    files["/a.zip"] = { body: week(10, 60, 42) };
    expect((await on("2026-12-30")).out).toContain("a: new,"); // (a tenth is left)
    expect(state().a.lost).toBeUndefined();

    // the other feed's publisher means it
    files["/b.zip"] = { body: week(0, 60, 40) };
    expect((await on("2026-12-30")).out).toContain("b: FAILED: file: lost");
    expect((await on("2027-01-05")).out).toContain("b: FAILED: file: lost");
    expect((await on("2027-01-06")).out).toContain("b: new,");
    expect(state().b.lost).toBeUndefined();
    // it breaks the import: the next one like it has waited already
    await run(["broken", "b", "why"], { OWM_TODAY: "2027-01-06" });
    expect(state().b.last_day).toBe("2027-03-01");
    expect((await on("2027-01-07")).out).toContain("still the file that broke the import");
    files["/b.zip"] = { body: week(1, 60, 40) };
    expect((await on("2027-01-07")).out).toContain("b: new,");
  });

  it("counts an older file again that has stayed the same for months", async () => {
    list({ id: "a" });
    files["/a.zip"] = { body: week(100, 60, 40, { to: "20271201" }) };
    await run(["download"]);
    // (115 of its 120 counted days are over)
    files["/a.zip"] = { body: week(0, 60, 40, { to: "20271201" }) };
    const { out } = await run(["download"], { OWM_TODAY: "2027-04-17" });
    expect(out).toContain("a: FAILED: file: lost 1000 trips on 10 of the next 14 days");
    // nor is a damaged one better than the new one
    writeFileSync(zipPath("a"), readFileSync(zipPath("a")).subarray(0, 500));
    const damaged = await run(["download"], { OWM_TODAY: "2027-04-17" });
    expect(damaged.out).toMatch(
      /a: new, .*\n +the older one isn't good any more: file: unreadable/,
    );
  });

  it("begins the week anew once the publisher had the older file again", async () => {
    list({ id: "a" });
    const [good, bad] = [{ body: week(100, 60, 40) }, { body: week(0, 60, 40) }];
    const on = async (day: string, file: { body: Buffer }) => {
      files["/a.zip"] = file;
      return (await run(["download"], { OWM_TODAY: day })).out;
    };
    await on("2026-12-23", good);
    expect(await on("2026-12-24", bad)).toContain("until 2026-12-31 at the latest");
    expect(await on("2026-12-25", good)).toContain("a: the same file again");
    expect(state().a.lost).toBeUndefined();
    expect(await on("2027-01-10", bad)).toContain("until 2027-01-17 at the latest");
  });

  it("takes a file with fewer trips for holidays, without two days, or that ends earlier", async () => {
    list({ id: "a" });
    const off = (...days: string[]) => ({
      files: {
        "calendar_dates.txt": `service_id,date,exception_type\n${days.map((d) => `w,${d},2\n`).join("")}`,
      },
    });
    const good = week(100, 60, 40, { rest: 4 });
    const takes = async (body: Buffer, env = {}, older = good) => {
      rmSync(feedDir(), { recursive: true, force: true });
      files["/a.zip"] = { body: older };
      await run(["download"]);
      files["/a.zip"] = { body };
      const { out } = await run(["download"], env);
      expect(out).toMatch(/a: (new,|FAILED: file: lost)/);
      return out.includes("a: new,");
    };
    // a fifth of the trips on the working days
    expect(await takes(week(20, 60, 40))).toBe(true);
    // two days without any, and three
    expect(await takes(week(100, 60, 40, off("20261224", "20261225")))).toBe(true);
    const three = week(100, 60, 40, off("20261224", "20261225", "20261228"));
    expect(await takes(three)).toBe(false);
    expect(await takes(three, { FORCE: "1" })).toBe(true);
    // most of it only until the 27th, a few trips for a year
    expect(await takes(week(100, 60, 40, { to: "20261227", rest: 4 }))).toBe(true);
    // also when those few are enough trips to be compared
    const main = (to: string) => week(300, 300, 300, { to, rest: 25 });
    expect(await takes(main("20261227"), {}, main("20270301"))).toBe(true);
    // a longer gap than the two weeks that are compared
    const gap = Array.from({ length: 20 }, (_, i) =>
      new Date(Date.UTC(2026, 11, 28 + i)).toISOString().slice(0, 10).replaceAll("-", ""),
    );
    expect(await takes(week(100, 0, 0, off(...gap)))).toBe(false);
    // the older one has none then either
    list({ id: "a" });
    rmSync(feedDir(), { recursive: true });
    files["/a.zip"] = { body: week(19, 60, 40) };
    await run(["download"]);
    files["/a.zip"] = { body: week(0, 60, 40) };
    expect((await run(["download"])).out).toContain("a: new,"); // (19 trips are few)
  });

  it("asks one server for two files at a time and gives up when the time is over", async () => {
    const ids = ["a", "b", "c", "d", "e"];
    list(...ids.map((id) => ({ id })));
    const body = gtfs(3);
    for (const id of ids) files[`/${id}.zip`] = { body };
    const release = holdRequests();
    const running = run(["download"]);
    await expect.poll(() => open, { timeout: 30_000 }).toBe(2);
    release();
    expect((await running).out).toContain("5 feeds: 5 up to date, 0 failed");
    expect(mostOpen).toBe(2);
    const late = await run(["download"], { TRANSIT_DOWNLOAD_MINUTES: "0" });
    expect(late.code).toBe(0);
    expect(late.out).toContain("5 feeds: 0 up to date, 5 failed");
    expect(asked.length).toBe(5);
  });

  it("gives up on a server that takes no connection, not on a slow one or one file", async () => {
    // (one connection that nobody accepts fills its queue: Linux doesn't answer the next ones)
    const away = spawn("python3", [
      "-c",
      `import socket, sys
s = socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(0)
first = socket.create_connection(s.getsockname())
print(s.getsockname()[1], flush=True); sys.stdin.read()`,
    ]);
    try {
      const port = await new Promise<string>((done) =>
        away.stdout.once("data", (d) => done(String(d).trim())),
      );
      for (const id of ["slow1", "slow2", "slow3"])
        files[`/${id}.zip`] = { body: gtfs(30), slow: true };
      list(
        ...["a", "b", "c", "d", "e"].map((id) => ({ id, url: `http://127.0.0.1:${port}/${id}` })),
        { id: "f", url: `index:http://127.0.0.1:${port}/#f.zip` },
        ...["none1", "none2", "none3", "slow1", "slow2", "slow3"].map((id) => ({ id })),
      );
      const { out } = await run(["download"], { TRANSIT_CONNECT_SECONDS: "1" });
      expect(out).toContain("12 feeds: 3 up to date, 9 failed");
      // (two at a time: the third may have begun before the second gave up)
      const tried = out.match(/FAILED: download: .*curl: \(28\)/g) ?? [];
      expect([2, 3]).toContain(tried.length);
      expect(
        out.match(
          /FAILED: (download: |address: nothing named .*)not tried, 127\.0\.0\.1:\d+ doesn't/g,
        ),
      ).toHaveLength(6 - tried.length);
      expect(out.match(/none\d: FAILED: download: .*404/g)).toHaveLength(3);
      expect(state().e.error).toMatch(/not tried/);
    } finally {
      away.kill();
    }
  });

  it("looks for a connection at all of a server's addresses", () => {
    const out = python(
      `import runpy, socket, sys
connects = runpy.run_path(sys.argv[1])["connects"]
takes = socket.create_server(("127.0.0.1", 0))
good = takes.getsockname()
full = socket.create_server(("127.0.0.1", 0), backlog=0)
silent = full.getsockname()
first = socket.create_connection(silent)
# Refuse just this address ourselves. A real connection to an unrelated service
# makes the entire file depend on what is listening on this machine.
none = ("127.0.0.1", 1)
connect = socket.socket.connect
def dial(self, address):
    if address == none:
        raise ConnectionRefusedError()
    return connect(self, address)
socket.socket.connect = dial
socket.create_connection(good).close()  # (it does)
for found in ([silent], [silent, good], [silent, none], [none, silent], [silent, silent]):
    socket.getaddrinfo = lambda *a, **k: [(socket.AF_INET, 0, 0, "", address) for address in found]
    print(connects("http://two.example/", 1))`,
      join(SCRIPTS, "transit-feeds.py"),
    );
    expect(out.trim().split("\n")).toEqual(["False", "True", "True", "True", "False"]);
  });

  it("asks a server again that takes connections but sends nothing in time", () => {
    const out = python(
      // (ld.so complains about the missing library before curl says anything)
      `import os, runpy, socket, sys
os.environ["LD_PRELOAD"] = os.environ.get("LD_PRELOAD", "") + ":/no/such/library.so"
feeds = runpy.run_path(sys.argv[1])
s = socket.create_server(("127.0.0.1", 0))
for i in range(4):
    try:
        feeds["curl"](f"http://127.0.0.1:{s.getsockname()[1]}/{i}", "--max-time", "1", "--retry", "0")
    except feeds["Away"] as e:
        print(e)`,
      join(SCRIPTS, "transit-feeds.py"),
    );
    // curl's stderr can include a loader warning before the timeout under pnpm check.
    const attempts = out.trim().split("\n");
    expect(attempts).toHaveLength(4);
    for (const attempt of attempts) expect(attempt).toContain("curl: (28)");
  });

  it("finds today's address: timetable year, a portal's newest file, a directory", async () => {
    const at = (day: string, url: string) =>
      python(
        "import os, runpy, sys\nos.environ['OWM_TODAY'] = sys.argv[2]\n" +
          "print(runpy.run_path(sys.argv[1])['resolve'](sys.argv[3]))",
        join(SCRIPTS, "transit-feeds.py"),
        day,
        url,
      ).trim();
    // the Sunday after the second Saturday of December
    for (const [day, year] of [
      ["2026-01-05", 2026],
      ["2026-12-12", 2026],
      ["2026-12-13", 2027],
      ["2027-12-11", 2027],
      ["2027-12-12", 2028],
      // December starts on a Saturday, then on a Sunday
      ["2029-12-08", 2029],
      ["2029-12-09", 2030],
      ["2030-12-14", 2030],
      ["2030-12-15", 2031],
    ] as const) {
      expect(at(day, "https://x/fp{timetable_year}.zip"), day).toBe(`https://x/fp${year}.zip`);
    }
    list(
      { id: "a", url: `ckan:${host}#set` },
      { id: "b", url: `index:${host}/{year}/{month}/#b_[0-9]+\\.zip` },
      { id: "c", url: `saved:${host}/api/datasets/set#7` },
      { id: "d", url: `udata:${host}#set` },
      { id: "e", url: `page:${host}/open#name=e&(?:amp;)?version=([0-9]+)#${host}/e?v={}` },
    );
    files["/open"] = {
      body: Buffer.from(
        ["7&version=3", "e&amp;version=2", "e&version=1"].map((v) => `name=${v} `).join(""),
      ),
    };
    const copy = (resource_id: number, day: string) => ({
      resource_id,
      payload: { download_datetime: day, permanent_url: `${host}/${resource_id}.${day}.zip` },
    });
    files["/api/datasets/set"] = {
      body: Buffer.from(
        JSON.stringify({
          history: [copy(8, "2026-12-22"), copy(7, "2026-12-20"), copy(7, "2026-12-21")],
        }),
      ),
    };
    files["/7.2026-12-21.zip"] = { body: gtfs(3) };
    const resources = [
      { url: `${host}/new.zip`, format: "GTFS", last_modified: "2026-12-02" },
      { url: `${host}/old.zip`, format: "GTFS", last_modified: "2026-11-02" },
      { url: `${host}/doc.pdf`, format: "PDF", last_modified: "2026-12-20" },
    ];
    // the portal's own zip of them all, and a file without an address
    const all = {
      url: `${host}/all.zip`,
      format: "ZIP",
      last_modified: "2026-12-03",
      downloadall_metadata_modified: "2026-12-02",
    };
    const gone = { url: "", format: "ZIP", last_modified: "2026-12-04" };
    files["/api/3/action/package_show?id=set"] = {
      body: Buffer.from(JSON.stringify({ result: { resources: [...resources, all, gone] } })),
    };
    files["/api/1/datasets/set/"] = { body: Buffer.from(JSON.stringify({ resources })) };
    // (no folder for December yet)
    files["/2026/11/"] = {
      body: Buffer.from('<a href="b_1.zip"><a href="b_3.zip"><a href="b_2.zip"><a href="c_9.zip">'),
    };
    files["/new.zip"] = files["/2026/11/b_3.zip"] = files["/e?v=2"] = { body: gtfs(3) };
    expect((await run(["download"])).out).toContain("5 up to date, 0 failed");

    // a catalogue asked with SPARQL (its question is part of the address)
    const sparql = `dcat:${host}/sparql#https://data.example/set/1`;
    const zips = (...urls: string[]) => ({
      body: Buffer.from(
        JSON.stringify({ results: { bindings: urls.map((value) => ({ url: { value } })) } }),
      ),
    });
    const asks = async () => {
      asked.length = 0;
      await run(["download"]);
      return asked.find((a) => a.path.startsWith("/sparql?"))?.path ?? "";
    };
    list({ id: "e", url: sparql });
    const question = await asks();
    expect(decodeURIComponent(question.replaceAll("+", " "))).toContain(
      "<https://data.example/set/1>",
    );
    files[question] = zips(`${host}/new.zip`);
    expect((await run(["download"])).out).toContain("1 up to date, 0 failed");
    files[question] = zips(`${host}/new.zip`, `${host}/newer.zip`);
    expect((await run(["download"])).out).toContain(
      "2 zips in https://data.example/set/1, not one",
    );
  });
});

describe("a feed whose files have their days in the name", { timeout: 60_000 }, () => {
  const page = (...names: string[]) => {
    files["/files"] = {
      body: Buffer.from(names.map((n) => `<td>${n}</td><a href="${host}/get?file=${n}">`).join("")),
    };
  };
  const stops = (trips: number) => ({
    "stop_times.txt": `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${Array.from(
      { length: trips },
      (_, i) => `t${i},8:00:00,8:00:00,s1,1\nt${i},8:10:00,8:10:00,s2,2\n`,
    ).join("")}`,
  });
  const put = (from: string, to: string, written?: string, trips = 30) => {
    files[`/get?file=${from}_${to}.zip`] = { body: gtfs(trips, from, to, stops(trips), written) };
    return `${from}_${to}.zip`;
  };
  const feed = () => ({
    id: "a",
    url: `days:${host}/files#\\b(20\\d{6})_(20\\d{6})\\.zip\\b#${host}/get?file={}`,
  });
  const state = () =>
    JSON.parse(readFileSync(join(root, "data/transit/feeds/state.json"), "utf8")).a;

  it("takes the last one to start of those with a day in them, and joins what comes after today", async () => {
    list(feed());
    page(
      put("20261227", "20261229"),
      put("20261224", "20261224"),
      put("20261223", "20261226"),
      put("20261215", "20261224"),
    );
    for (const [day, last, count] of [
      ["2026-12-23", "2026-12-29", 3],
      ["2026-12-24", "2026-12-29", 3],
      ["2026-12-26", "2026-12-29", 2],
      ["2026-12-27", "2026-12-29", 1],
    ] as const) {
      const { out } = await run(["download"], { OWM_TODAY: day });
      expect(out, day).toContain("0 failed");
      expect(state().last_day, day).toBe(last);
      expect(state().source.split(" ").length, day).toBe(count);
      if (count > 1) expect(out).toContain(`${count} files joined: 30 trips`);
    }
    // each ends within days: no reason to look, as long as the next one comes in time
    const last = await run(["report"], { OWM_TODAY: "2026-12-29" });
    expect(last.code, last.out).toBe(0);
    expect(last.out).toContain("Files that end within 7 days**");
    // the next one is late: the report says so, and the file of before stays
    const late = await run(["download"], { OWM_TODAY: "2026-12-30" });
    expect(late.out).toContain("none of the 4 files in");
    expect(state().last_day).toBe("2026-12-29");
    const report = await run(["report"], { OWM_TODAY: "2026-12-30" });
    expect(report.out).toContain("; ended on 2026-12-29 |");
    // (the only feed of its country)
    expect(report.out).toContain("**Look at:** a ");
    expect(report.code).toBe(1);
  });

  it("keeps today's file alone when the next one can't be loaded or doesn't fit", async () => {
    list(feed());
    const [now, next] = [put("20261227", "20261229"), put("20261230", "20270103")];
    page(now, next);
    const load = async () => (await run(["download"], { OWM_TODAY: "2026-12-28" })).out;
    const today = files[`/get?file=${now}`];
    if (today) today.date = "2026-12-24";
    const good = files[`/get?file=${next}`];
    const body = (more: Record<string, string | null>) => ({
      body: gtfs(30, "20261230", "20270103", { ...stops(30), ...more }),
    });
    const other = "route_id,agency_id,route_short_name,route_type\nr,A,2,3\n";
    for (const [file, why] of [
      [undefined, "without the next file: "],
      [{ body: Buffer.from("no zip") }, "without the next file: BadZipFile"],
      [body({ "stop_times.txt": null }), "no complete timetable: stop_times.txt missing"],
      [body({ "routes.txt": other }), "route_id r is another one in the next file"],
    ] as const) {
      if (file) files[`/get?file=${next}`] = file;
      else delete files[`/get?file=${next}`];
      const out = await load();
      expect(out).toContain("1 up to date, 0 failed");
      expect(out).toContain(why);
      expect(state().last_day).toBe("2026-12-29");
      expect(state().source).toBe(`${host}/get?file=${now}`);
      expect(state().date).toBe("2026-12-24");
    }
    // there on the next day: both, and the same again changes nothing
    if (good) files[`/get?file=${next}`] = good;
    expect(await load()).toContain("a: new,");
    expect(state().last_day).toBe("2027-01-03");
    expect(await load()).toContain("a: the same file again");
    const folder = join(root, "data/transit/feeds");
    expect(readdirSync(folder).filter((f) => f.includes(".part"))).toEqual([]);

    // gone again, and today's has fewer trips than the next one had: today's still comes in
    delete files[`/get?file=${next}`];
    expect(await load()).toContain("a: new,");
    expect(state().last_day).toBe("2026-12-29");
  });

  it("leaves a later file out whose name says a day that there isn't", async () => {
    list(feed());
    page(put("20270227", "20270228"), "20270229_20270301.zip", put("20270302", "20270305"));
    const { out } = await run(["download"], { OWM_TODAY: "2027-02-28" });
    expect(out).toContain("2 files joined");
    expect(out).toContain("0 failed");
    expect(state().last_day).toBe("2027-03-05");
  });

  it("falls back to today's file when the joined one breaks the import", async () => {
    list(feed());
    page(put("20261227", "20261229", undefined, 20), put("20261230", "20270103", undefined, 100));
    const load = async (day = "2026-12-28") => (await run(["download"], { OWM_TODAY: day })).out;
    expect(await load()).toContain("2 files joined: 100 trips");
    // (the same again a day later, after an import that worked)
    await run(["imported"]);
    expect(await load()).toContain("a: the same file again");
    const why = await run(["broken", "a", "no idea"], { OWM_TODAY: "2026-12-28" });
    expect(why.out).toContain("only today's file");
    expect(why.code).toBe(0);
    expect(state().last_day).toBe("2026-12-29");
    expect((await run(["report"], { OWM_TODAY: "2026-12-28" })).out).toContain(
      "import: with the next file: no idea",
    );
    await run(["imported"]);
    const out = await load("2026-12-29");
    expect(out).toContain("a: the same file again");
    expect(out).toContain("without the next file: still the file that broke the import");
    expect(out).toContain("0 failed");
    // its day has come
    expect(await load("2026-12-30")).toContain("a: new,");
    expect(state().last_day).toBe("2027-01-03");
    // (today's alone breaks it too: the file of the last import)
    await run(["imported"]);
    page(put("20261230", "20270103", undefined, 101), put("20270104", "20270110"));
    expect(await load("2026-12-31")).toContain("2 files joined");
    await run(["broken", "a", "both"], { OWM_TODAY: "2026-12-31" });
    expect((await run(["broken", "a", "alone"], { OWM_TODAY: "2026-12-31" })).out).toContain(
      "back to the file before",
    );
    expect(state().trips.slice(0, 5)).toEqual([100, 100, 100, 100, 100]);
    await run(["imported"]);
    expect(readdirSync(feedDir()).sort()).toEqual(["a.gtfs.zip", "state.json"]);
  });

  it("compares today's file by itself, on its own days", async () => {
    list(feed());
    const load = async () => await run(["download"], { OWM_TODAY: "2026-12-28" });
    const next = () => put("20261230", "20270103", undefined, 100);
    page(put("20261227", "20261229", undefined, 100), next());
    await load();
    await run(["imported"]);
    // tomorrow's many trips don't hide that today's are gone
    put("20261227", "20261229", undefined, 1);
    expect((await load()).out).toContain("collapsed: 1 trips");
    expect(state().trips.slice(0, 2)).toEqual([100, 100]);
    // a small file for holidays is no collapse, whatever comes after it
    rmSync(feedDir(), { recursive: true });
    page(put("20261227", "20261231", undefined, 30), next());
    await load();
    await run(["imported"]);
    put("20261227", "20261231", undefined, 21);
    files["/get?file=20261230_20270103.zip"] = { body: Buffer.from("no zip") };
    expect((await load()).out).toContain("without the next file");
    expect(state().trips.slice(0, 5)).toEqual([21, 21, 21, 21, 0]);
  });

  it("compares a file with itself, also when the later one is gone again", async () => {
    list(feed());
    const long = (trips: number) => put("20261227", "20261231", undefined, trips);
    const [now, next] = [long(30), put("20261230", "20270103", undefined, 100)];
    page(now, next);
    await run(["download"], { OWM_TODAY: "2026-12-28" });
    await run(["imported"]);
    expect(state().trips.slice(0, 5)).toEqual([30, 30, 100, 100, 100]);
    expect(state().single.trips.slice(0, 5)).toEqual([30, 30, 30, 30, 0]);
    // the 100 trips from the 30th on were the other file's
    page(now);
    long(31);
    const alone = await run(["download"], { OWM_TODAY: "2026-12-29" });
    expect(alone.out).toContain("a: new,");
    expect(state().trips.slice(0, 4)).toEqual([31, 31, 31, 0]);
    expect(state().single).toBeUndefined();
  });

  it("accepts what it would without the later files, and no less", async () => {
    list(feed());
    /** Loads these on the 28th and the 29th; what it says of today's file, and its trips from the 29th on. */
    const second = async (first: () => string[], then: () => string[], day = "2026-12-29") => {
      rmSync(feedDir(), { recursive: true, force: true });
      page(...first());
      await run(["download"], { OWM_TODAY: "2026-12-28" });
      await run(["imported"]);
      page(...then());
      return (await run(["download"], { OWM_TODAY: day })).out;
    };
    // a file that shrinks and ends earlier under its name
    const cut = () => {
      const name = put("20261228", "20261231", undefined, 100);
      files[`/get?file=${name}`] = { body: gtfs(40, "20261228", "20261229", stops(40)) };
      return [name];
    };
    expect(await second(() => [put("20261228", "20261231", undefined, 100)], cut)).toContain(
      "collapsed: 40 trips",
    );
    // a new name for the file of some days inside a longer one
    const long = () => put("20261220", "20270105", undefined, 58);
    expect(
      await second(
        () => [long(), put("20261227", "20261230", undefined, 30)],
        () => [long(), put("20261227", "20261231", undefined, 28)],
      ),
    ).toContain("a: new,");
    // the later file had few already, and has fewer on its first day
    const now = () => put("20261227", "20270103", undefined, 100);
    const later = (trips: number) => () => [now(), put("20261230", "20270103", undefined, trips)];
    expect(await second(later(55), later(29), "2026-12-30")).toContain(
      "collapsed: 29 trips on its busiest day of the next 14, 100 before",
    );
    expect(await second(later(55), later(54), "2026-12-30")).toContain("a: new,");
  });

  it("remembers a failed file by itself apart from one that was joined", async () => {
    list(feed());
    const load = async (day: string) => (await run(["download"], { OWM_TODAY: day })).out;
    const fails = (day: string) => run(["broken", "a", "no idea"], { OWM_TODAY: day });
    // today's file fails, the next day's is good, and joined with a later one that comes then
    const [good, bad] = [put("20261220", "20261228"), put("20261227", "20261229", undefined, 31)];
    page(good);
    await load("2026-12-26");
    await run(["imported"]);
    page(good, bad);
    await load("2026-12-27");
    await fails("2026-12-27");
    await run(["imported"]);
    expect(state().last_day).toBe("2026-12-28");
    page(good, put("20261229", "20270103", undefined, 32));
    expect(await load("2026-12-28")).toContain("2 files joined");
    await run(["imported"]);
    // back again: still the one that failed
    page(good, bad);
    expect(await load("2026-12-28")).toContain("FAILED: still the file that broke the import");
    // a joined file that failed says nothing about its files
    rmSync(feedDir(), { recursive: true });
    page(good, bad);
    await load("2026-12-26");
    await fails("2026-12-26");
    await run(["imported"]);
    expect(state().broken).toBeUndefined();
    expect(await load("2026-12-27")).toContain("a: new,");
    expect(state().last_day).toBe("2026-12-29");
  });

  it("takes no later file with half the trips on the days of another one", async () => {
    list(feed());
    page(put("20261227", "20261231", undefined, 100), put("20261230", "20261231", undefined, 49));
    const { out } = await run(["download"], { OWM_TODAY: "2026-12-28" });
    expect(out).toContain("without the next file: 49 trips on 2026-12-30, today's file has 100");
    expect(state().trips.slice(0, 5)).toEqual([100, 100, 100, 100, 0]);
    // nor one with all on one day and nearly none on the next
    const name = put("20261230", "20261231");
    const trips = Array.from({ length: 100 }, (_, i) => `r,${i ? "d" : "e"},t${i}\n`).join("");
    const body = gtfs(100, "20261230", "20261230", {
      ...stops(100),
      "trips.txt": `route_id,service_id,trip_id\n${trips}`,
      "calendar_dates.txt": "service_id,date,exception_type\ne,20261230,1\ne,20261231,1\n",
    });
    files[`/get?file=${name}`] = { body };
    expect((await run(["download"], { OWM_TODAY: "2026-12-28" })).out).toContain(
      "without the next file: 1 trips on 2026-12-31, today's file has 100",
    );
  });

  it("counts a file that begins later than its name says as a failure", async () => {
    list(feed());
    page(put("20261215", "20270101"));
    await run(["download"], { OWM_TODAY: "2026-12-22" });
    const name = put("20261228", "20270110");
    files[`/get?file=${name}`] = { body: gtfs(30, "20270104", "20270110") };
    page(name);
    await run(["download"], { OWM_TODAY: "2026-12-30" });
    const report = await run(["report"], { OWM_TODAY: "2026-12-30" });
    expect(report.out).toContain("1 of 1 feeds imported, 1 failed today");
    // (eight days since the file in use was confirmed)
    const st = JSON.parse(readFileSync(join(root, "data/transit/feeds/state.json"), "utf8"));
    st.a.checked = "2026-12-22T06:00:00+00:00";
    writeFileSync(join(root, "data/transit/feeds/state.json"), JSON.stringify(st));
    expect((await run(["report"], { OWM_TODAY: "2026-12-30" })).code).toBe(1);
  });

  it("dates a file by the zip when the server doesn't say how old it is", async () => {
    list(feed());
    page(put("20261223", "20261226", "2026-12-21"));
    await run(["download"], { OWM_TODAY: "2026-12-24" });
    expect(state().date).toBe("2026-12-21");
    // the server's word counts more, and a zip without a date says nothing
    rmSync(join(root, "data/transit/feeds"), { recursive: true });
    const [path] = Object.keys(files).filter((f) => f.startsWith("/get"));
    files[path ?? ""] = {
      body: gtfs(30, "20261223", "20261226", {}, "2026-12-21"),
      date: "2026-12-22",
    };
    await run(["download"], { OWM_TODAY: "2026-12-24" });
    expect(state().date).toBe("2026-12-22");
    rmSync(join(root, "data/transit/feeds"), { recursive: true });
    put("20261223", "20261226");
    await run(["download"], { OWM_TODAY: "2026-12-24" });
    expect(state().date).toBe(new Date().toISOString().slice(0, 10));
  });
});

describe("transit-feeds.py serve", { timeout: 60_000 }, () => {
  const folder = () => join(root, "data/transit/served/public");
  const served = () => JSON.parse(readFileSync(join(folder(), "files.json"), "utf8"));
  const entry = (id: string) => served().find((e: { id: string }) => e.id === id);
  const file = (id: string) => readFileSync(join(folder(), `${id}.${entry(id).sha256}.zip`));
  const whole = {
    fetch: "server",
    licence: "HR-OD-1.0",
    licence_at: "https://a.example/licence",
    credit: "ZET",
  } as const;
  const prepared = { ...whole, licence: "ZTM-Warszawa-open-data" } as const;
  // (the line in front of the destination: the preparing takes it off)
  const signs = {
    "trips.txt": `route_id,service_id,trip_id,trip_headsign\n${Array.from({ length: 30 }, (_, i) => `r,d,t${i},1 -> B\n`).join("")}`,
  };
  const trips = (zip: Buffer) => {
    writeFileSync(join(root, "x.zip"), zip);
    return python(
      "import sys, zipfile; print(zipfile.ZipFile(sys.argv[1]).read('trips.txt').decode())",
      join(root, "x.zip"),
    );
  };

  it("knows by name the licences that allow it, and how", () => {
    // (a new one: only after reading in it that others may be given the file)
    const known = python(
      "import json, runpy, sys; print(json.dumps(runpy.run_path(sys.argv[1])['PASSED_ON']))",
      join(SCRIPTS, "transit-feeds.py"),
    );
    expect(JSON.parse(known)).toEqual({
      "HR-OD-1.0": "whole",
      "OGL-ROU-1.0": "whole",
      "CC-BY-4.0": "whole",
      "ZTM-Warszawa-open-data": "prepared",
    });
  });

  it("loads the marked feeds, off ones too, and lists them with source and licence", async () => {
    const zip = gtfs(30);
    files["/a.zip"] = { body: zip, date: "2026-12-20", etag: '"1"' };
    files["/b.zip"] = { body: gtfs(30, undefined, undefined, signs), date: "2026-12-20" };
    list({ id: "a", ...whole }, { id: "b", ...prepared, off: "not yet" }, { id: "c" });
    expect((await run(["serve"])).code).toBe(0);
    expect(asked.map((r) => r.path).sort()).toEqual(["/a.zip", "/b.zip"]);
    expect(entry("a")).toMatchObject({
      publisher: "ZET",
      source: `${host}/a.zip`,
      licence: "Otvorena dozvola",
      changes: "none",
      fileOf: "2026-12-20",
      bytes: zip.length,
    });
    // one licence allows the file itself, the other only processed data
    expect(file("a")).toEqual(zip);
    expect(entry("b").changes).toMatch(/transit-prepare-feed\.py\), changed: trips\.txt$/);
    expect(trips(file("b"))).toContain("r,d,t0,B\n");

    // the next day: nothing new, the same files
    asked.length = 0;
    const [was, b] = [entry("a").confirmed, file("b")];
    expect((await run(["serve"])).code).toBe(0);
    expect(asked.find((r) => r.path === "/a.zip")?.etag).toBe('"1"');
    expect(file("b")).toEqual(b);

    // no longer marked: nothing of it stays
    list({ id: "a", ...whole }, { id: "b" });
    delete files["/a.zip"];
    expect((await run(["serve"])).code).toBe(1); // (and a's publisher is away)
    expect(served().map((e: { id: string }) => e.id)).toEqual(["a"]);
    expect(entry("a").confirmed >= was).toBe(true);
    expect(file("a")).toEqual(zip);
    expect(readdirSync(folder()).sort()).toEqual([`a.${entry("a").sha256}.zip`, "files.json"]);
    expect(readdirSync(join(folder(), "..")).filter((f) => f.startsWith("b."))).toEqual([]);
  });

  it("keeps the day of the publisher's last answer while it is away", async () => {
    files["/a.zip"] = { body: gtfs(30), date: "2026-12-20" };
    list({ id: "a", ...whole });
    await run(["serve"]);
    const state = join(folder(), "../state.json");
    const day = "2026-12-24T04:40:00+00:00";
    const old = JSON.parse(readFileSync(state, "utf8"));
    writeFileSync(state, JSON.stringify({ a: { ...old.a, checked: day } }));
    delete files["/a.zip"];
    expect((await run(["serve"])).code).toBe(1);
    expect(entry("a").confirmed).toBe(day);
  });

  it("gives out nothing unprocessed where only that is allowed, and the older file goes on", async () => {
    files["/a.zip"] = { body: gtfs(30), date: "2026-12-20" };
    files["/b.zip"] = files["/a.zip"];
    list({ id: "b", ...prepared }, { id: "a", ...whole });
    const first = await run(["serve"]);
    expect(first.code).toBe(1);
    expect(first.out).toContain("b: FAILED: nothing in it was processed");
    expect(served().map((e: { id: string }) => e.id)).toEqual(["a"]);
    files["/b.zip"] = { body: gtfs(30, undefined, undefined, signs), date: "2026-12-21" };
    expect((await run(["serve"])).code).toBe(0);
    const good = [entry("b"), file("b")];
    files["/b.zip"] = { body: gtfs(31), date: "2026-12-22" };
    expect((await run(["serve"])).code).toBe(1);
    expect([entry("b"), file("b")]).toEqual(good);
  });

  it("takes a file back when its licence turns out to allow only processed data", async () => {
    files["/a.zip"] = { body: gtfs(30), date: "2026-12-20" };
    list({ id: "a", ...whole });
    await run(["serve"]);
    expect(served()).toHaveLength(1);
    list({ id: "a", ...prepared });
    expect((await run(["serve"])).code).toBe(1);
    expect(served()).toEqual([]);
    expect(readdirSync(folder())).toEqual(["files.json"]);
  });

  it("keeps the files of the older list when it can't write the new one", async () => {
    files["/a.zip"] = { body: gtfs(30), date: "2026-12-20" };
    list({ id: "a", ...whole });
    await run(["serve"]);
    const before = file("a");
    files["/a.zip"] = { body: gtfs(31), date: "2026-12-21" };
    // (the disk is full once the first list of the run is written)
    const script = join(root, "scripts/data/transit-feeds.py");
    const source = readFileSync(script, "utf8");
    const write = "    def write_list():\n";
    expect(source).toContain(write);
    writeFileSync(
      script,
      source
        .replace(
          write,
          `${write}        nonlocal lists\n        lists += 1\n        if lists > 1:\n            raise OSError(28, "No space left on device")\n`,
        )
        .replace("    def file_of(e):", "    lists = 0\n\n    def file_of(e):"),
    );
    expect((await run(["serve"])).code).toBe(1);
    expect(file("a")).toEqual(before);
    writeFileSync(script, source);
    expect((await run(["serve"])).code).toBe(0);
    expect(file("a")).toEqual(files["/a.zip"].body);
  });

  it("prepares a file again once the script for that is another one", async () => {
    files["/b.zip"] = { body: gtfs(30, undefined, undefined, signs), date: "2026-12-20" };
    list({ id: "b", ...prepared });
    await run(["serve"]);
    const script = join(root, "scripts/data/transit-prepare-feed.py");
    const { made } = entry("b");
    writeFileSync(script, `${readFileSync(script, "utf8")}# changed\n`);
    expect((await run(["serve"])).code).toBe(0);
    expect(entry("b").made).not.toBe(made);
  });

  it("says with the older file it hands on that the new one has lost days, which then waits only here", async () => {
    // (a small feed that isn't watched)
    const feeds = [
      { id: "a", ...whole },
      { id: "b", ...whole },
    ];
    const [good, bad] = [week(100, 60, 40), week(0, 60, 40)];
    const env = { TRANSIT_SERVED_FROM: `${host}/served` };
    const url = `${host}/a.zip`;
    /** A day on our server, and then the import's download of what it hands on. */
    const day = async (body: Buffer, OWM_TODAY: string) => {
      list(...feeds);
      files["/a.zip"] = files["/b.zip"] = { body };
      await run(["serve"], { OWM_TODAY });
      const { notes, sha256 } = entry("a");
      files["/served/a.zip"] = { body: file("a"), etag: `"${sha256}"`, source: url, notes };
      // (the publisher doesn't answer the import)
      files["/a.zip"] = { body: Buffer.from(""), status: 403 };
      return (await run(["download", "a"], { ...env, OWM_TODAY })).out;
    };
    expect(await day(good, "2026-12-23")).toContain("a: new,");
    expect(entry("a").notes).toBeUndefined();
    expect(await day(bad, "2026-12-24")).toContain("a: not modified");
    expect(file("a")).toEqual(good);
    expect(entry("a").notes).toEqual([
      expect.stringMatching(/^file: lost 1000 trips on 10 of .* until 2026-12-31 .* 2027-01-06$/),
    ]);
    const report = await run(["report"], { OWM_TODAY: "2026-12-24" });
    expect(report.code).toBe(1);
    expect(report.out).toMatch(/\*\*Look at:\*\* a /);
    expect(report.out).toContain(`| ${entry("a").notes[0]} |`);
    // the publisher doesn't answer our server either for a day
    files["/a.zip"] = { body: Buffer.from(""), status: 403 };
    await run(["serve"], { OWM_TODAY: "2026-12-25" });
    expect(entry("a").notes).toEqual([expect.stringContaining("until 2026-12-31")]);
    // the import missed some days, and our server and the publisher are away: the week is our server's
    expect(await day(bad, "2026-12-30")).toContain("a: not modified");
    delete files["/served/a.zip"];
    await run(["download", "a"], { ...env, OWM_TODAY: "2026-12-30" });
    expect(state().a.lost).toContain("until 2026-12-31");
    const warned = readFileSync(join(feedDir(), "state.json"));
    expect(await day(bad, "2026-12-31")).toContain("a: new,");
    expect(state().a).not.toHaveProperty("lost");
    expect(entry("a").notes).toBeUndefined();
    // the same file from the publisher
    writeFileSync(join(feedDir(), "state.json"), warned);
    writeFileSync(zipPath("a"), good);
    delete files["/served/a.zip"];
    files["/a.zip"] = { body: bad };
    const direct = await run(["download", "a"], { ...env, OWM_TODAY: "2026-12-31" });
    expect(direct.out).toContain("a: new,");
    // an import that never heard of it
    rmSync(feedDir(), { recursive: true });
    files["/a.zip"] = { body: good };
    await run(["download", "a"], { ...env, OWM_TODAY: "2026-12-30" });
    expect(await day(bad, "2027-01-01")).toContain("a: new,");
  });

  it("makes Romania's file, says what it changed, and hands on what somebody should look at", async () => {
    // (the converter has a test of its own)
    writeFileSync(
      join(root, "scripts/data/transit-ro-gtfs.py"),
      "import os, shutil, sys\nprint('5 trains')\nprint('LOOK: a new kind of stop é')\n" +
        "shutil.copy(os.path.join(os.path.dirname(__file__), 'made.zip'), sys.argv[1])\n",
    );
    writeFileSync(join(root, "scripts/data/transit-ro-stations.csv"), "");
    writeFileSync(join(root, "scripts/data/made.zip"), gtfs(30));
    const url = `ro-xml:${host}#trains`;
    const era = { credit: "ERA", credit_url: "https://era.example", licence: "CC-BY-4.0" };
    const ro = {
      id: "ro",
      ...whole,
      url,
      licence: "OGL-ROU-1.0",
      positions: [era],
      max_age_days: 7,
    };
    list({ ...ro, off: "not yet" });
    const resource = { format: ".xml", created: "2026-12-02", url: `${host}/trains.xml` };
    const resources = [{ ...resource, name: "Tren 2026-2027" }];
    files["/api/3/action/package_show?id=trains"] = {
      body: Buffer.from(JSON.stringify({ result: { resources } })),
    };
    files["/trains.xml"] = { body: Buffer.from("xml") };
    expect((await run(["serve"])).code).toBe(0);
    const notes = ["a new kind of stop é"];
    expect(entry("ro")).toMatchObject({ source: url, licence: "OGL-ROU-1.0", notes });
    expect(entry("ro").changes).toMatch(
      /^converted .*transit-ro-gtfs\.py.* by ERA \(CC BY 4\.0\), some of them corrected/,
    );
    expect(file("ro")).toEqual(gtfs(30));
    // the next day only the catalogue is asked
    asked.length = 0;
    expect((await run(["serve"])).code).toBe(0);
    expect(asked.map((r) => r.path)).toEqual(["/api/3/action/package_show?id=trains"]);
    expect(entry("ro").notes).toEqual(notes);
    // another source of positions: the same file, a new text
    list({ ...ro, positions: [{ ...era, credit: "GeoNames" }] });
    await run(["serve"]);
    expect(entry("ro").changes).toContain("by GeoNames");

    // the import takes that file and doesn't convert, and its report has the notes
    asked.length = 0;
    list(ro);
    const env = { TRANSIT_SERVED_FROM: `${host}/served` };
    const served = { body: file("ro"), date: "2026-12-21", etag: '"1"', source: url };
    files["/served/ro.zip"] = { ...served, notes };
    expect((await run(["download"], env)).out).toContain("ro: new,");
    expect(asked.map((r) => r.path)).toEqual(["/served/ro.zip"]);
    const out = join(root, "out");
    mkdirSync(out);
    expect((await run(["report", out])).out).toContain("a new kind of stop é");
    // looked at: the same file without them
    files["/served/ro.zip"] = served;
    expect((await run(["download"], env)).out).toContain("ro: not modified");
    expect((await run(["report", out])).out).not.toContain("a new kind of stop");
    // notes that are none
    for (const none of [[["x"]], "left out Regio", ["\ud800"], { a: 1 }]) {
      files["/served/ro.zip"] = { ...served, notes: none };
      expect((await run(["download"], env)).out).toContain("ro: not modified");
      expect(state().ro.notes).toEqual([]);
    }
    expect((await run(["report", out])).code).toBe(0);
    // our server had to make a file without a company: the older one stays while it lasts
    const lacks = {
      ...served,
      body: gtfs(29),
      etag: '"2"',
      notes: ["left out 1-Regio.xml: missing"],
    };
    files["/served/ro.zip"] = lacks;
    expect((await run(["download"], env)).out).toContain(
      "ro: FAILED: incomplete: left out 1-Regio",
    );
    expect(readFileSync(zipPath("ro"))).toEqual(served.body);
    rmSync(join(feedDir()), { recursive: true });
    expect((await run(["download"], env)).out).toContain("ro: new,");
    expect(state().ro.incomplete).toBe(true);
  });

  it("asks a slow portal no longer than there is time", async () => {
    const address = (seconds: number, url = `ro-xml:${host}#big,small,third`) =>
      run([url, String(seconds)], {}, "ask.py");
    writeFileSync(
      join(root, "scripts/data/ask.py"),
      "import os, runpy, sys, time\n" +
        "feeds = runpy.run_path(os.path.join(os.path.dirname(__file__), 'transit-feeds.py'))\n" +
        "print(feeds['resolve'](sys.argv[1], time.monotonic() + float(sys.argv[2])))\n",
    );
    const resource = { format: ".xml", created: "2026-12-02", name: "2026-2027", url: `${host}/x` };
    files["/api/3/action/package_show?id=big"] = {
      body: Buffer.from(JSON.stringify({ result: { resources: [resource] } })),
    };
    files["/api/3/action/package_show?id=small"] = { body: Buffer.from(""), silent: true };
    expect((await address(4)).out).toMatch(/\/x#2026-12-02 missing:small missing:third\n$/);
    expect(asked.map((r) => r.path.split("=")[1])).toEqual(["big", "small"]);
    asked.length = 0;
    expect((await address(0)).out).toContain("no time left");
    expect((await address(0, `days:${host}/#(\\d+)_(\\d+)#${host}/{}`)).out).toContain(
      "no time left",
    );
    expect(asked).toEqual([]);
  });

  it("starts anew when the list can't be read", async () => {
    files["/a.zip"] = { body: gtfs(30), date: "2026-12-20" };
    list({ id: "a", ...whole });
    for (const broken of ["[{", "{}", "[1]", '[{"id": "a"}]', "null"]) {
      mkdirSync(folder(), { recursive: true });
      writeFileSync(join(folder(), "files.json"), broken);
      expect((await run(["serve"])).code, broken).toBe(0);
      expect(file("a"), broken).toEqual(files["/a.zip"].body);
    }
  });

  it("refuses to pass on a file whose licence wasn't read for that", async () => {
    list({ id: "a", fetch: "server", licence: "ODbL-1.0" });
    for (const command of ["serve", "shell", "download"])
      expect((await run([command])).code).not.toBe(0);
    expect(asked).toEqual([]);
  });

  it("is where the import loads them from, and only where that is set", async () => {
    files["/a.zip"] = files["/b.zip"] = { body: gtfs(30), date: "2026-12-20" };
    files["/served/a.zip"] = { body: gtfs(31), date: "2026-12-21" };
    list({ id: "a", ...whole }, { id: "b" });
    await run(["download"], { TRANSIT_SERVED_FROM: `${host}/served` });
    expect(asked.map((r) => r.path).sort()).toEqual(["/b.zip", "/served/a.zip"]);
    asked.length = 0;
    await run(["download"]);
    expect(asked.map((r) => r.path).sort()).toEqual(["/a.zip", "/b.zip"]);
    // our server has no file: the publisher is asked, as without it
    asked.length = 0;
    delete files["/served/a.zip"];
    files["/a.zip"] = { body: gtfs(32), date: "2026-12-22" };
    const { out } = await run(["download"], { TRANSIT_SERVED_FROM: `${host}/served` });
    expect(asked.map((r) => r.path).sort()).toEqual(["/a.zip", "/b.zip", "/served/a.zip"]);
    expect(out).toContain("a: new,");
    expect(readFileSync(join(feedDir(), "a.gtfs.zip"))).toEqual(files["/a.zip"].body);
    // but not when our server gave a file that is no good
    asked.length = 0;
    files["/served/a.zip"] = { body: gtfs(3), date: "2026-12-23" };
    await run(["download"], { TRANSIT_SERVED_FROM: `${host}/served` });
    expect(asked.map((r) => r.path).sort()).toEqual(["/b.zip", "/served/a.zip"]);
    // (the server itself always asks the publisher)
    asked.length = 0;
    await run(["serve"], { TRANSIT_SERVED_FROM: `${host}/served` });
    expect(asked.map((r) => r.path)).toEqual(["/a.zip"]);
  });

  it("gives the import a second file of the same day, and the day of the publisher's answer", async () => {
    const env = { TRANSIT_SERVED_FROM: `${host}/served` };
    const confirmed = "2026-12-22T04:40:00+00:00";
    const state = () => JSON.parse(readFileSync(join(feedDir(), "state.json"), "utf8")).a;
    list({ id: "a", ...whole });
    files["/served/a.zip"] = { body: gtfs(30), date: "2026-12-21", etag: '"1"', confirmed };
    await run(["download"], env);
    expect(state().checked).toBe(confirmed);
    files["/served/a.zip"] = { body: gtfs(31), date: "2026-12-21", etag: '"2"', confirmed };
    expect((await run(["download"], env)).out).toContain("a: new,");
    expect(readFileSync(join(feedDir(), "a.gtfs.zip"))).toEqual(files["/served/a.zip"].body);
    // unchanged: 304
    expect((await run(["download"], env)).out).toContain("a: not modified");
    expect(state().checked).toBe(confirmed);
    expect(asked.map((r) => r.ims)).toEqual([undefined, undefined, undefined]);

    // the report names a file that the publisher didn't confirm to our server since yesterday
    const report = (more = {}) => run(["report"], { OWM_TODAY: "2026-12-22", ...more });
    const silent =
      "| a | file of 2026-12-21, last confirmed 2026-12-22 | the publisher hasn't confirmed it to our " +
      "server since 2026-12-22 04:40 UTC (its last day: 2027-03-01)";
    const named = await report();
    expect(named.out).toContain(`${silent} |`);
    expect(named.code, named.out).toBe(0);
    // (a trial import has yesterday's files and asked nobody)
    expect((await report({ TRANSIT_TRIAL: "1" })).out).not.toContain("| a |");
    // (what else there is to say of it stays)
    const path = join(feedDir(), "state.json");
    const st = JSON.parse(readFileSync(path, "utf8"));
    st.a.trips = st.a.trips.map((n: number, i: number) => (i < 2 ? n : 1));
    writeFileSync(path, JSON.stringify(st));
    const thin = await report();
    expect(thin.out).toContain(`${silent}; most trips end within days |`);
    expect(thin.code).toBe(1);
    files["/served/a.zip"].confirmed = new Date().toISOString().replace(/\.\d+Z$/, "+00:00");
    await run(["download"], env);
    expect((await report()).out).not.toContain("confirmed it to our server");

    // the list has a new address, and our server still the old one's file: not a word of "not modified"
    list({ id: "a", ...whole, url: `${host}/moved.zip` });
    const gone = await run(["download"], env);
    expect(gone.out).toContain("not from our server (download: a file of another address");
    expect(state().error).toMatch(/^download: .*404/);
    expect(state().listed).toBe(`${host}/a.zip`);
    files["/moved.zip"] = { body: gtfs(32), date: "2026-12-22" };
    await run(["download"], env);
    expect(state()).toMatchObject({ listed: `${host}/moved.zip`, source: `${host}/moved.zip` });
  });
});

describe("transit-feeds.py after the import", { timeout: 60_000 }, () => {
  it("brings the last import's file back for one that breaks the import, for a week", async () => {
    list({ id: "a", required: true }, { id: "b" });
    const good = gtfs(30);
    files["/a.zip"] = files["/b.zip"] = { body: good };
    await run(["download"]);
    await run(["imported"]);
    // two downloads without an import in between: the file to go back to is the imported one
    files["/a.zip"] = { body: gtfs(31) };
    await run(["download"]);
    const bad = gtfs(32);
    files["/a.zip"] = { body: bad };
    await run(["download"]);
    const r = await run(["broken", "a", "bad time zone"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("back to the file before");
    expect(readFileSync(zipPath("a")).equals(good)).toBe(true);
    const report = await run(["report"]);
    expect(report.code, report.out).toBe(0);
    expect(report.out).toContain("| a | file of");
    expect(report.out).toContain("import: bad time zone");

    await run(["imported"]);
    expect((await run(["download"])).out).toContain("still the file that broke the import");
    expect((await run(["download"], { OWM_TODAY: "2026-12-30" })).out).toContain("a: new");
  });

  it("leaves out a feed without an older file, unless it is required", async () => {
    list({ id: "a", required: true }, { id: "b" });
    files["/a.zip"] = files["/b.zip"] = { body: gtfs(30) };
    await run(["download"]);
    const b = await run(["broken", "b", "why"]);
    expect(b.code, b.out).toBe(0);
    expect(existsSync(zipPath("b"))).toBe(false);
    const a = await run(["broken", "a", "why"]);
    expect(a.code, a.out).toBe(1);
    expect(existsSync(zipPath("a"))).toBe(true);
  });

  it("names files that go on but have no trips for a week or more", async () => {
    // (the file's first day and today are 29 December, the counts go on for 120 days)
    const days = (empty: number, length: number) =>
      Array.from({ length: 120 }, (_, i) => (i >= empty && i < empty + length ? 0 : 5));
    const from = (starts: string, departs = starts) => ({
      starts,
      departs,
      full: null,
      seen: "2026-12-29T05:00:00+00:00",
    });
    const cases = {
      week: { trips: days(6, 7) },
      "no-end": { trips: days(4, 120) },
      now: { trips: days(0, 40) },
      // six days are a holiday, and a week that begins later is named later
      short: { trips: days(3, 6) },
      later: { trips: days(7, 30) },
      full: { trips: days(0, 0) },
      // named as one that ends
      ends: { trips: days(4, 120), last_day: "2027-01-01" },
      // the next file begins within a week, before or after the last trips. One that comes later leaves a gap,
      // and so does one that should be in use already
      next: { trips: days(4, 120), next: from("2027-01-02") },
      soon: { trips: days(4, 120), next: from("2027-01-08") },
      "too-late": { trips: days(4, 120), next: from("2027-01-09") },
      missed: { trips: days(4, 120), next: from("2026-12-29") },
      // its calendar can begin before its first trips
      mondays: { trips: days(4, 120), next: from("2027-01-08", "2027-01-11") },
      // (this file's trips after the next one's start are never shown, those before are)
      replaced: { trips: days(4, 10), next: from("2027-01-11", "2027-01-18") },
      between: { trips: days(4, 8), next: from("2027-01-20") },
      // (a few trips in the days before the next file aren't none)
      thin: { trips: days(9, 0).map((n, i) => (i < 4 ? 60 : n)), next: from("2027-01-08") },
      // counted for too few days to say
      few: { trips: [5, 0, 0, 0, 0, 0, 0] },
      uncounted: { trips: undefined },
      undated: { last_day: undefined, trips: days(4, 120) },
      // counted from tomorrow on: nobody knows about today
      tomorrow: { from: "2026-12-30", trips: days(0, 6) },
    };
    const ids = Object.keys(cases);
    list(...ids.map((id) => ({ id })));
    for (const id of ids) files[`/${id}.zip`] = { body: gtfs(30) };
    await run(["download"]);
    const st = state();
    for (const [id, given] of Object.entries(cases))
      Object.assign(st[id], { from: "2026-12-29", last_day: "2027-06-01" }, given);
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify(st));
    const { code, out } = await run(["report"], { OWM_TODAY: "2026-12-29" });
    expect(code, out).toBe(0);
    expect(out).toContain(
      "**Files that go on but have no trips for 7 days or more**, so no departures then: " +
        "now (none now, again from 2027-02-07), between (from 2027-01-02, again from 2027-01-10), missed (from 2027-01-02), " +
        "mondays (from 2027-01-02, again from 2027-01-11), no-end (from 2027-01-02), replaced (from 2027-01-02, again from 2027-01-18), " +
        "too-late (from 2027-01-02, again from 2027-01-09), week (from 2027-01-04, again from 2027-01-11)\n",
    );
    // a day later that one begins within seven days
    const next = await run(["report"], { OWM_TODAY: "2026-12-30" });
    expect(next.out).toContain("later (from 2027-01-05, again from 2027-02-04)");
    rmSync(zipPath("now"));
    expect((await run(["report"], { OWM_TODAY: "2026-12-29" })).out).not.toContain("now (none");
  });

  it("notes the first day a next file has trips on, however few, which can be after its calendar begins", async () => {
    list({ id: "a" });
    files["/a.zip"] = { body: gtfs(30, "20261201", "20270630"), date: "2026-12-01" };
    await run(["download"]);
    const mondays =
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
      "s,1,0,0,0,0,0,0,20270108,20270630\n";
    files["/a.zip"] = {
      body: gtfs(2, "20270108", "20270630", {
        "calendar.txt": mondays,
        "trips.txt": "route_id,service_id,trip_id\nr,s,t0\nr,s,t1\n",
      }),
      date: "2026-12-22",
    };
    await run(["download"]);
    expect(state().a.next).toMatchObject({
      starts: "2027-01-08",
      departs: "2027-01-11",
      full: null,
    });
  });

  it("notices when most of a file's trips end soon, though a few go on for months", async () => {
    // metro and buses for 14 days, trains until March
    const service = (id: string, end: string) => `${id},1,1,1,1,1,1,1,20261201,${end}\n`;
    const body = gtfs(0, "20261201", "20270301", {
      "calendar.txt":
        "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
        service("metro", "20270105") +
        service("train", "20270301"),
      "trips.txt": `route_id,service_id,trip_id\n${Array.from(
        { length: 60 },
        (_, i) => `r,${i < 50 ? "metro" : "train"},t${i}\n`,
      ).join("")}`,
    });
    // watched, but the import would run without it
    list({ id: "a", max_age_days: 7 });
    files["/a.zip"] = { body, date: "2026-12-23" };
    await run(["download"]);
    expect((await run(["required"])).code).toBe(0);
    const st = state();
    const report = (day: string) => {
      // the server goes on confirming the same file
      st.a.checked = `${day}T05:00:00+00:00`;
      writeFileSync(join(feedDir(), "state.json"), JSON.stringify(st));
      return run(["report"], { OWM_TODAY: day });
    };
    expect((await report("2027-01-02")).code).toBe(0);
    const late = await report("2027-01-03");
    expect(late.code).toBe(1);
    expect(late.out).toContain("most trips end within days");
    expect((await report("2027-01-08")).code).toBe(1);

    expect((await report("2026-12-29")).out).not.toContain("that end within");
    // not when the whole file ends, as with the timetable year
    files["/a.zip"] = { body: gtfs(60, "20261201", "20270105"), date: "2026-12-24" };
    await run(["download"]);
    Object.assign(st, state());
    const ending = await report("2027-01-02");
    expect(ending.code).toBe(0);
    expect(ending.out).toMatch(/Files that end within 7 days.*: a \(2027-01-05\)/);
    // but with only today and two more days left
    const last = await report("2027-01-03");
    expect(last.code).toBe(1);
    expect(last.out).toMatch(/\*\*Look at:\*\* a .*\| a \| .* \| ends on 2027-01-05 \|/s);
    expect((await report("2027-01-06")).code).toBe(1);
    st.a.error = "download: timed out";
    expect((await report("2027-01-06")).out).toContain(
      "| download: timed out; ended on 2027-01-05 |",
    );
    delete st.a.error;
    // most trips end before the last day, and that isn't far either
    const { trips, last_day } = st.a;
    st.a.last_day = "2027-01-08";
    st.a.trips = trips.map((n: number, i: number) => {
      const day = new Date(Date.parse(st.a.from) + i * 86_400_000).toISOString().slice(0, 10);
      return day <= "2027-01-05" ? n : day <= "2027-01-08" ? 1 : 0;
    });
    expect((await report("2027-01-02")).code).toBe(0);
    const thin = await report("2027-01-03");
    expect(thin.code).toBe(1);
    expect(thin.out).toContain("| most trips end within days |");
    Object.assign(st.a, { trips, last_day });
    // the next file starts on the day after: nothing to look at. With a day between them there is
    st.a.error = "file: starts on 2027-01-06, the older file has 60 trips on 2027-01-04";
    st.a.next = { starts: "2027-01-06", full: "2027-01-06", seen: "2027-01-03T06:00:00+00:00" };
    const next = await report("2027-01-04");
    expect(next.code, next.out).toBe(0);
    expect(next.out).toContain("starts on 2027-01-06");
    // (or a next file that has only a few trips, always or for days)
    for (const [full, code] of [
      [null, 1],
      ["2027-01-10", 1],
      ["2027-01-09", 0],
    ] as const) {
      st.a.next.full = full;
      expect((await report("2027-01-04")).code, String(full)).toBe(code);
    }
    st.a.error = "file: starts on 2027-01-07, the older file has 60 trips on 2027-01-04";
    st.a.next = { ...st.a.next, starts: "2027-01-07", full: "2027-01-07" };
    expect((await report("2027-01-04")).out).toMatch(
      /starts on 2027-01-07, .*; ends on 2027-01-05 \|/,
    );
    // few trips for days until the next file starts: it doesn't help. Over a weekend that's normal
    const thinned = (from: string, last: string) => {
      st.a.last_day = last;
      st.a.trips = trips.map((n: number, i: number) => {
        const day = new Date(Date.parse(st.a.from) + i * 86_400_000).toISOString().slice(0, 10);
        return day < from ? n : day <= last ? 1 : 0;
      });
    };
    thinned("2027-01-06", "2027-01-11");
    st.a.next.starts = st.a.next.full = "2027-01-12";
    // (all the days until then)
    for (const day of ["2027-01-03", "2027-01-08", "2027-01-11"])
      expect((await report(day)).code, day).toBe(1);
    st.a.next.starts = st.a.next.full = "2027-01-09";
    expect((await report("2027-01-03")).code).toBe(0);
    // a few trips go on for months, and the next file has them all from the first day without most
    thinned("2027-01-06", "2027-03-01");
    st.a.next.starts = st.a.next.full = "2027-01-06";
    expect((await report("2027-01-05")).code).toBe(0);
    // it starts while this file still has them all, but with a few trips for days
    thinned("2027-01-08", "2027-01-08");
    st.a.next.full = "2027-01-11";
    expect((await report("2027-01-05")).code).toBe(1);
    st.a.next.full = "2027-01-09";
    expect((await report("2027-01-05")).code).toBe(0);
    st.a.next.full = "2027-01-06";
    // it should have been taken by now
    expect((await report("2027-01-06")).code).toBe(1);
    // a calendar without an end
    st.a.last_day = "9999-12-31";
    const endless = await report("2027-01-05");
    expect(endless.code, endless.out).toBe(0);
    Object.assign(st.a, { trips, last_day });
    delete st.a.error;
    delete st.a.next;
    // nor when the address changes with the timetable year (from 12 December 2027)
    list({ id: "a", max_age_days: 7, url: `${host}/{timetable_year}.zip` });
    st.a.last_day = "2027-12-11";
    st.a.trips = [];
    expect((await report("2027-12-10")).code).toBe(0);
    expect((await report("2027-12-12")).code).toBe(1);
    list({ id: "a", max_age_days: 7 });
    expect((await report("2027-12-10")).code).toBe(1);
  });

  it("doesn't count next files that wait for their day as failures, nor alarms because of their age", async () => {
    const before = join(root, "before.txt");
    const ids = ["a", "b", "c", "d"];
    list(...ids.map((id) => ({ id, required: true, max_age_days: 1 })));
    writeFileSync(before, ids.map((id) => `feed ${id}|${host}/${id}.zip||\n`).join(""));
    for (const id of ids)
      files[`/${id}.zip`] = { body: gtfs(30, "20261201", "20261231"), date: "2026-12-01" };
    await run(["download"]);
    for (const id of ids)
      files[`/${id}.zip`] = { body: gtfs(30, "20270101", "20270630"), date: "2026-12-22" };
    await run(["download"]);
    const st = state();
    for (const id of ids) {
      expect(st[id].error).toMatch(/^file: starts on 2027-01-01/);
      expect(st[id].next).toMatchObject({ starts: "2027-01-01", full: "2027-01-01" });
      // the old file is there no more, so it is confirmed no more. The next one was seen today
      st[id].checked = "2026-12-28T06:00:00+00:00";
      st[id].next.seen = "2026-12-30T06:00:00+00:00";
    }
    const save = () => writeFileSync(join(feedDir(), "state.json"), JSON.stringify(st));
    const report = () => run(["report"], { OWM_TODAY: "2026-12-31" });
    save();
    const waits = await report();
    expect(waits.code, waits.out).toBe(0);
    expect(waits.out).toContain("4 of 4 feeds imported, 0 failed today");
    expect(waits.out).toContain("| a | file of 2026-12-01");
    const main = mainsCopy();
    // a trial forgets the daily import's errors, but not that
    const trial = await run(["trial", before, main]);
    expect(trial.code, trial.out).toBe(0);
    expect(state().a.error).toBeUndefined();
    expect((await run(["report"], { OWM_TODAY: "2026-12-31", TRANSIT_TRIAL: "1" })).code).toBe(0);
    // the publisher doesn't answer: that is a failure, and the next file stays known
    st.a.error = "download: timed out";
    save();
    expect((await report()).out).toContain("1 failed today");
    st.a.next.seen = "2026-12-28T06:00:00+00:00";
    save();
    expect((await report()).out).toContain("**Look at:** a (");
    // the publisher has a file with a few trips instead: the next one is known no more
    expect(state().c.next).toBeDefined();
    files["/c.zip"] = { body: gtfs(2, "20261201", "20270630"), date: "2026-12-27" };
    await run(["download"]);
    expect(state().c.error).toMatch(/^file: collapsed/);
    expect(state().c.next).toBeUndefined();
    expect(state().a.next).toBeDefined();
    // or the one that broke the import
    const known = state();
    const sha256 = createHash("sha256").update(files["/c.zip"].body).digest("hex");
    known.c.next = known.b.next;
    known.c.broken = { sha256, on: TODAY, why: "why" };
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify(known));
    await run(["download"]);
    expect(state().c.error).toMatch(/^still the file that broke/);
    expect(state().c.next).toBeUndefined();
    // on its day the next file is taken
    const day = { OWM_TODAY: "2027-01-01" };
    await run(["download"], day);
    expect(state().b).toMatchObject({ last_day: "2027-06-30" });
    expect(state().b.next).toBeUndefined();
  });

  it("watches the big feeds, the only one of a country and the marked ones", async () => {
    list(
      { id: "big" },
      { id: "small" },
      { id: "marked", max_age_days: 7 },
      { id: "only", country: "nl" },
    );
    for (const id of ["big", "small", "marked", "only"]) {
      const trips = id === "big" ? 3000 : 2999;
      files[`/${id}.zip`] = { body: gtfs(trips, "20261201", "20270105"), date: "2026-12-20" };
    }
    const both = { TRANSIT_COUNTRIES: "de nl" };
    await run(["download"], both);
    const looks = async (env = {}) => {
      const r = await run(["report"], { OWM_TODAY: "2027-01-04", ...both, ...env });
      return { code: r.code, at: /\*\*Look at:\*\* (.*) \(/.exec(r.out)?.[1] };
    };
    const st = state();
    for (const id in st) st[id].checked = "2027-01-04T05:00:00+00:00";
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify(st));
    expect(await looks()).toEqual({ code: 1, at: "big marked only" });
    // a pull request's import: a late publisher isn't its fault
    expect(await looks({ TRANSIT_TRIAL: "1" })).toEqual({ code: 0, at: undefined });
    // left out, as MOTIS can't read it and there is no older file: still a big one
    for (const id of ["big", "small"]) await run(["broken", id, "MOTIS can't read it"], both);
    expect((await looks({ OWM_TODAY: "2026-12-26" })).at).toBe("big");
  });

  it("makes one file of Romania's, and says what is wrong with it in the log and the report", async () => {
    // (the converter has a test of its own: here one that says "left out" for each file it lacks)
    writeFileSync(
      join(root, "scripts/data/transit-ro-gtfs.py"),
      "import os, shutil, sys\nout, *files = sys.argv[1:]\n" +
        "if open(files[0]).read() != 'good': sys.exit('no trains')\n" +
        "print('5 trains')\n" +
        "for f in files:\n    if not os.path.exists(f): print('LOOK: left out a company')\n" +
        "shutil.copy(os.path.join(os.path.dirname(__file__), 'made.zip'), out)\n",
    );
    writeFileSync(join(root, "scripts/data/transit-ro-stations.csv"), "");
    writeFileSync(join(root, "scripts/data/made.zip"), gtfs(30));
    const era = { credit: "ERA", credit_url: "https://era.example", licence: "CC-BY-4.0" };
    list({
      id: "ro",
      url: `ro-xml:${host}#big,small`,
      licence_at: host,
      max_age_days: 7,
      positions: [era],
    });
    const set = (name: string, there = true) => {
      const resource = { format: ".xml", created: "2026-12-02", url: `${host}/${name}.xml` };
      const old = { ...resource, name: "2025-2026", created: "2026-12-20", url: `${host}/old` };
      const resources = there ? [{ ...resource, name: "Tren 2026-2027" }, old] : [old];
      files[`/api/3/action/package_show?id=${name}`] = {
        body: Buffer.from(JSON.stringify({ result: { resources } })),
      };
      files[`/${name}.xml`] = { body: Buffer.from("good") };
    };
    const out = join(root, "out");
    mkdirSync(out);
    const report = (day = TODAY) => run(["report", out], { OWM_TODAY: day });

    // a small company's file is missing, and there is no older timetable: without it
    set("big");
    set("small", false);
    const first = await run(["download"]);
    expect(first.out).toMatch(/ro: new.*\n +5 trains\n +LOOK: left out a company/);
    const bad = await report();
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/\| ro \| file of .* \| left out a company \|/);
    const credits = JSON.parse(readFileSync(join(out, "feeds.json"), "utf8"));
    expect(credits.at(-1)).toMatchObject({ credit: "ERA", licence: "CC BY 4.0", positions: true });

    // for a server whose import doesn't say what it is made of: the same, apart from the timetables
    const all = JSON.parse((await run(["publishers"])).out);
    expect(all.timetables.map((p: { name: string }) => p.name)).toEqual(["ro & Co"]);
    expect(all.positions).toEqual([
      { name: "ERA", licence: "CC BY 4.0", url: "https://era.example" },
    ]);
    expect(clientCredits(all).page).toMatch(/POSITIONS: [^=]+= \[\s+\{\s+name: "ERA"/);

    // it is there again
    set("small");
    expect((await run(["download"])).out).toContain("ro: the same file again");
    expect((await report()).out).toContain("1 of 1 feeds imported, 0 failed");
    expect((await report()).code).toBe(0);
    expect((await run(["download"])).out).toContain("ro: not modified");

    // now its download fails: the older file is complete and stays, a look after a week
    set("small");
    files["/api/3/action/package_show?id=small"] = { body: Buffer.from("oops") };
    expect((await run(["download"])).out).toContain("ro: FAILED: incomplete: left out a company");
    expect((await report()).code).toBe(0);
    expect((await report("2026-12-31")).out).toContain("incomplete: left out a company");
    // the big one isn't a timetable: no new file
    set("small");
    writeFileSync(join(root, "scripts/data/transit-ro-stations.csv"), "new");
    files["/big.xml"] = { body: Buffer.from("<html>") };
    expect((await run(["download"])).out).toContain("ro: FAILED: download: no trains");
    expect(existsSync(zipPath("ro"))).toBe(true);
  });

  it("fails a pull request's import when a feed that is new in it didn't load", async () => {
    const before = join(root, "before.txt");
    imports("/transit/build/feeds/a");
    list({ id: "a" }, { id: "b" });
    writeFileSync(before, (await run(["shell"])).out);
    files["/a.zip"] = { body: gtfs(30), date: "2026-12-20" };
    list({ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e", off: "no licence" });
    files["/c.zip"] = files["/a.zip"];
    files["/d.zip"] = { body: Buffer.from("<html>"), date: "2026-12-20" };
    await run(["download"]); // b: 404, d: no zip
    const bad = await run(["new", before]);
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/^d is new or has a new address, and didn't load: file: .*zip/m);
    expect(bad.out).toContain("1 of 2 new feeds loaded");
    expect(bad.out).not.toMatch(/^[bce] /m);
    files["/d.zip"] = files["/a.zip"];
    await run(["download"]);
    expect(await run(["new", before])).toEqual({ code: 0, out: "2 of 2 new feeds loaded\n" });
    // a feed that moved counts too: the old file hides that the new address doesn't work
    writeFileSync(
      before,
      (await run(["shell"])).out.replace(/^(feed b\|)\S*?\|/m, "$1https://old/b.zip|"),
    );
    const moved = await run(["new", before]);
    expect(moved.code).toBe(1);
    expect(moved.out).toMatch(/^b is new or has a new address/m);
    // also when the file of the old address is still there
    writeFileSync(zipPath("b"), files["/a.zip"].body);
    const held = await run(["new", before]);
    expect(held.code).toBe(1);
    expect(held.out).toMatch(/^b is new or has a new address, and didn't load: download: /m);
    // nothing to compare with
    writeFileSync(before, "");
    expect((await run(["new", before])).code).not.toBe(0);
  });

  it("asks in a trial only for what the daily import doesn't have, and says so", async () => {
    const before = join(root, "before.txt");
    const unchanged = [{ id: "a" }, { id: "b" }, { id: "late" }];
    list(...unchanged, { id: "moved" });
    writeFileSync(before, (await run(["shell"])).out);
    const main = mainsCopy();
    // no files of a daily import: it stops, instead of loading everything
    const none = await run(["trial", before, main]);
    expect(none.code).toBe(1);
    expect(none.out).toContain("the files of the last daily import aren't here");
    for (const id of ["a", "b", "moved"])
      files[`/${id}.zip`] = { body: gtfs(30), date: "2026-12-20" };
    await run(["download"]);
    // what the daily import had to say about b isn't this branch's fault
    const st = state();
    st.a.checked = "2026-12-22T06:00:00+00:00";
    st.b = { ...st.b, checked: "2026-12-21T06:00:00+00:00", error: "import: an old one" };
    delete st.late; // (added to main since)
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify(st));
    files["/late.zip"] = files["/new.zip"] = files["/a.zip"];
    list(...unchanged, { id: "moved", url: `${host}/gone.zip` }, { id: "new" });
    const at = (id: string) => `/transit/build/feeds/${id}`;
    imports(...["a", "b", "late", "moved", "new"].map(at));
    asked.length = 0;
    const summary = join(root, "summary.md");
    const trial = await run(["trial", before, main], { GITHUB_STEP_SUMMARY: summary });
    expect(trial.code, trial.out).toBe(0);
    // (there at once: the import can fail later)
    const said =
      "This trial asks only for these feeds: late, moved, new. The other 2 are stored files of " +
      "the daily import, last confirmed on 2026-12-22, but b (2026-12-21).";
    expect(readFileSync(summary, "utf8")).toBe(`${said}\n\n`);
    expect(trial.out).toContain(said);
    expect([...new Set(asked.map((r) => r.path))].sort()).toEqual([
      "/gone.zip",
      "/late.zip",
      "/new.zip",
    ]);
    const seen = await run(["new", before]);
    expect(seen.code).toBe(1);
    expect(seen.out).toMatch(/^moved is new or has a new address, and didn't load: /m);
    expect(seen.out).not.toMatch(/^[ab] /m);

    // nothing new: no publisher is asked. Our own check runs over the stored files all the same
    list(...unchanged);
    const calendar = "service_id,monday,start_date,end_date\nd\n";
    writeFileSync(zipPath("b"), gtfs(30, "", "", { "calendar.txt": calendar }));
    asked.length = 0;
    const check = await run(["trial", before, main]);
    expect(check.code, check.out).toBe(0);
    expect(asked).toEqual([]);
    expect(check.out).toContain("asks only for these feeds: none. The other 3 ");
    imports(...["a", "b", "late"].map(at));
    const bad = await run(["new", before]);
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(
      /^b loaded, but .*the stored file doesn't pass our check any more: unreadable: KeyError/m,
    );
    expect(bad.out).not.toMatch(/^(a|late) /m);

    // main's scripts and this branch's have another idea of the stored files
    const newer = mainsCopy("FORMAT = 2  # a new one\n");
    const other = await run(["trial", before, newer]);
    expect(other.code).toBe(1);
    expect(other.out).toMatch(/needs? format 1 .* makes format 2\. Merge main into this branch$/m);
    expect(asked).toEqual([]);

    const strange = await run(["trial", before, mainsCopy('FORMAT = "3"\n')]);
    expect(strange.code).toBe(1);
    expect(strange.out).toContain("isn't FORMAT = a number");

    // main has another address than the stored file came from
    const moved = state();
    moved.late.listed = "https://old/late.zip";
    // the same for a file stored before `listed` was noted
    moved.a.source = "https://old/a.zip";
    delete moved.a.listed;
    delete moved.b.listed;
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify(moved));
    await run(["trial", before, main]);
    expect([...new Set(asked.map((r) => r.path))].sort()).toEqual(["/a.zip", "/late.zip"]);
  });

  it("doesn't ask in a trial who gave the last daily import no file, for a day", async () => {
    const before = join(root, "before.txt");
    const a = { id: "a" };
    const gone = { id: "gone" };
    const page = { id: "page", url: `page:${host}/none.html#a-(\\d+)#${host}/a-{}.zip` };
    list(a, gone, page);
    writeFileSync(before, (await run(["shell"])).out);
    const main = mainsCopy();
    files["/a.zip"] = { body: gtfs(30), date: "2026-12-20" };
    await run(["download"]);
    const { away } = state().gone;
    expect(away).toMatchObject({ url: `${host}/gone.zip`, why: expect.stringContaining("404") });
    expect(state().page.away.why).toContain("404");
    expect(state().a.away).toBeUndefined();
    const saved = readFileSync(join(feedDir(), "state.json"), "utf8");
    const trial = async (env = {}) => {
      asked.length = 0;
      const r = await run(["trial", before, main], env);
      expect(r.code, r.out).toBe(0);
      const now = state();
      writeFileSync(join(feedDir(), "state.json"), saved);
      return { out: r.out, asked: [...new Set(asked.map((q) => q.path))].sort(), now };
    };
    const held = await trial();
    expect(held.asked).toEqual([]);
    expect(held.out).toContain("asks only for these feeds: none. The other 1 ");
    const at = away.at.slice(0, 16).replace("T", " ");
    const why = `not asked, noted by the import at ${at} UTC: ${away.why}`;
    expect(held.out).toContain(`\ngone: ${why}\n`);
    expect(held.now.gone.error).toBe(why); // (for the report)
    // when somebody wants it, or the branch changes the feed's line
    expect((await trial({ TRANSIT_ASK_AGAIN: "1" })).asked).toEqual(["/gone.zip", "/none.html"]);
    list(a, { ...gone, max_age_days: 3 }, page);
    expect((await trial()).asked).toEqual(["/gone.zip"]);
    list(a, gone, page);
    // a day later
    const old = JSON.parse(saved);
    const dayAgo = new Date(Date.now() - 25 * 3600_000).toISOString().replace(/\.\d+Z/, "+00:00");
    old.gone.away.at = dayAgo;
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify(old));
    expect((await trial()).asked).toEqual(["/gone.zip"]);

    // main has a new address, which gives nothing: the file of the one before stays, unasked too
    list({ ...a, url: `${host}/moved.zip` });
    writeFileSync(before, (await run(["shell"])).out);
    copyFileSync(join(root, "scripts/data/transit-feeds.jsonl"), join(main, "transit-feeds.jsonl"));
    await run(["download"]);
    asked.length = 0;
    const moved = await run(["trial", before, main]);
    expect(moved.out).toMatch(/asks only for these feeds: none\. The other 1 .*\n\na: not asked, /);
    expect(asked).toEqual([]);
    // its own file is there, and the publisher refuses only the newer one
    files["/moved.zip"] = { body: gtfs(30), date: "2026-12-21" };
    await run(["download"]);
    expect(state().a.away).toBeUndefined();
    delete files["/moved.zip"];
    await run(["download"]);
    const stored = readFileSync(join(feedDir(), "state.json"), "utf8");
    asked.length = 0;
    const kept = await run(["trial", before, main]);
    expect(kept.out).toMatch(/asks only for these feeds: none\. The other 1 .*\n\na: not asked, /);
    expect(asked).toEqual([]);
    expect(state().a.error).toBeUndefined();
    await run(["trial", before, main], { TRANSIT_ASK_AGAIN: "1" });
    expect(asked.map((r) => r.path)).toEqual(["/moved.zip"]);
    // also when the note is old, and our check runs over the stored file that it still has then
    const older = JSON.parse(stored);
    older.a.away.at = dayAgo;
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify(older));
    const good = readFileSync(zipPath("a"));
    writeFileSync(zipPath("a"), "no zip");
    asked.length = 0;
    await run(["trial", before, main], { TRANSIT_ASK_AGAIN: "1" });
    expect(asked.map((r) => r.path)).toEqual(["/moved.zip"]);
    expect(state().a.error).toContain("the stored file doesn't pass our check any more");
    writeFileSync(zipPath("a"), good);
    // a daily import that had no time to ask again doesn't forget the note
    writeFileSync(join(feedDir(), "state.json"), stored);
    asked.length = 0;
    await run(["download"], { TRANSIT_DOWNLOAD_MINUTES: "0.01" });
    expect(asked).toEqual([]);
    expect(state().a.error).toContain("no time left");
    expect(state().a.away).toEqual(JSON.parse(stored).a.away);
    writeFileSync(join(feedDir(), "state.json"), stored);
    list({ ...a, url: `${host}/moved.zip`, max_age_days: 3 });
    asked.length = 0;
    await run(["trial", before, main]);
    expect(asked.map((r) => r.path)).toEqual(["/moved.zip"]);
    // the import can't take that stored file either: the note stays without it
    await run(["broken", "a", "could not be unpacked"]);
    expect(existsSync(zipPath("a"))).toBe(false);
    expect(state().a.away.why).toContain("404");
    // it answers again: the note goes
    files["/moved.zip"] = { body: gtfs(31), date: "2026-12-22" };
    await run(["download"]);
    expect(state().a.error).toBeUndefined();
    expect(state().a.away).toBeUndefined();
  });

  it("fails a pull request's import when a feed's file loaded but couldn't be taken", async () => {
    const before = join(root, "before.txt");
    list({ id: "a" }, { id: "b" }, { id: "c" });
    writeFileSync(before, (await run(["shell"])).out);
    for (const id of ["a", "b"]) files[`/${id}.zip`] = { body: gtfs(30), date: "2026-12-20" };
    await run(["download"]); // c: 404, main's import has its older file
    // no import, or one without feeds: not a pass
    expect((await run(["new", before])).code).not.toBe(0);
    imports();
    expect((await run(["new", before])).code).not.toBe(0);
    imports("/transit/build/feeds/a", "/transit/build/feeds/b");
    expect((await run(["new", before])).code).toBe(0);
    // imported from the zip as it is
    imports("/transit/build/feeds/a", "/transit/feeds/b.gtfs.zip");
    const zip = await run(["new", before]);
    expect(zip.code).toBe(1);
    expect(zip.out).toMatch(
      /^b loaded, but the import had trouble with it: could not be unpacked, imported from/m,
    );
    expect(zip.out).not.toMatch(/^[ac] /m);
    // left out
    await run(["broken", "b", "could not be unpacked"]);
    imports("/transit/build/feeds/a");
    const out = await run(["new", before]);
    expect(out.code).toBe(1);
    expect(out.out).toMatch(
      /^b loaded, but the import had trouble with it: could not be unpacked$/m,
    );
    expect(out.out).not.toMatch(/^[ac] /m);
    // our own check stumbled over it: left out as well, or the file before
    const calendar = "service_id,monday,start_date,end_date\nd\n";
    files["/b.zip"] = { body: gtfs(30, "", "", { "calendar.txt": calendar }), date: "2026-12-21" };
    await run(["download"]);
    const check = await run(["new", before]);
    expect(check.code).toBe(1);
    expect(check.out).toMatch(
      /^b loaded, but the import had trouble with it: unreadable: KeyError/m,
    );
  });

  it("credits the time of writing and acquisition even after a later confirmation", async () => {
    list({ id: "a", credit_times: true });
    files["/a.zip"] = {
      body: gtfs(30, undefined, undefined, {}, "2026-12-11"),
      date: "2026-12-20",
      etag: '"1"',
    };
    expect((await run(["download"])).code).toBe(0);
    const saved = state();
    expect(saved.a.acquired).toBe(saved.a.checked);
    saved.a.acquired = "2026-12-21T12:15:00+00:00";
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify(saved));
    expect((await run(["download"])).out).toContain("not modified");
    const out = join(root, "out");
    mkdirSync(out);
    expect((await run(["report", out])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(out, "feeds.json"), "utf8"))[0]).toMatchObject({
      credit: "a & Co — ZIP: 2026-12-11 00:00:00 — pobrano: 2026-12-21T12:15:00+00:00",
      updated: "2026-12-11",
    });
  });

  it("reports every problem, and calls for a look only for old required feeds or many", async () => {
    const ids = Array.from({ length: 8 }, (_, i) => `x${i}`);
    const rt = { rt: ["https://a/rt.pb"], rt_licence: "CC-BY-SA-4.0", rt_licence_at: "https://a/" };
    list(
      { id: "a", required: true, max_age_days: 3, notice: "Use at your own risk.", ...rt },
      ...ids.map((id) => ({ id })),
    );
    const body = gtfs(30);
    for (const id of ["a", ...ids]) files[`/${id}.zip`] = { body, date: "2026-12-20" };
    await run(["download"]);
    const out = join(root, "out");
    mkdirSync(out);
    const report = (day = TODAY) => run(["report", out], { OWM_TODAY: day });
    const ok = await report();
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toContain("9 of 9 feeds imported, 0 failed today");
    expect(existsSync(join(out, ".stale-feeds"))).toBe(false);
    const credits = JSON.parse(readFileSync(join(out, "feeds.json"), "utf8"));
    expect(credits.at(-1)).toMatchObject({ id: "a", realtime: true, licence: "CC BY-SA 4.0" });
    expect(credits[0]).toEqual({
      id: "a",
      country: "de",
      credit: "a & Co — Use at your own risk.",
      url: null,
      licence: "CC BY 4.0",
      licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
      updated: "2026-12-20",
    });

    // three that fail are the day's normal, four of nine aren't
    for (const id of ids.slice(0, 3)) delete files[`/${id}.zip`];
    await run(["download"]);
    const three = await report();
    expect(three.code, three.out).toBe(0);
    expect(three.out).toContain("| x2 | file of 2026-12-20");
    delete files["/x3.zip"];
    await run(["download"]);
    expect((await report()).code).toBe(1);
    expect(readFileSync(join(out, ".stale-feeds"), "utf8")).toBe("x0\nx1\nx2\nx3\n");

    // the required one alone: only once its last confirmed copy is too old
    for (const id of ids) files[`/${id}.zip`] = { body, date: "2026-12-20" };
    delete files["/a.zip"];
    await run(["download"]);
    const st = state();
    st.a.checked = "2026-12-20T05:00:00+00:00";
    writeFileSync(join(feedDir(), "state.json"), JSON.stringify(st));
    expect((await report("2026-12-23")).code).toBe(0);
    expect(existsSync(join(out, ".stale-feeds"))).toBe(false);
    expect((await report("2026-12-24")).code).toBe(1);
    expect(readFileSync(join(out, ".stale-feeds"), "utf8")).toBe("a\n");
  });
});

it("writes the times to change of the feeds marked for it, for our server", async () => {
  const shared = { share_transfers: true, licence_at: "https://x.example/licence" };
  list(
    { id: "a", ...shared },
    { id: "b", ...shared }, // no transfers.txt
    { id: "c" },
    { id: "d", ...shared, off: "not yet" },
  );
  const transfers = "from_stop_id,to_stop_id,transfer_type,min_transfer_time\ns,s,2,150\n";
  const st = { date: "2026-12-20T00:00:00Z", checked: "2026-12-24T01:00:00Z" };
  mkdirSync(feedDir(), { recursive: true });
  for (const id of ["a", "b", "c", "d"])
    writeFileSync(
      zipPath(id),
      gtfs(1, undefined, undefined, id === "b" ? {} : { "transfers.txt": transfers }),
    );
  writeFileSync(join(feedDir(), "state.json"), JSON.stringify({ a: st, b: st, c: st, d: st }));
  const out = join(root, "times");
  mkdirSync(out);
  writeFileSync(join(out, "a-transfers.old.txt"), "");

  const { code, out: printed } = await run(["transfers", out]);
  expect(code).toBe(0);
  expect(printed).toContain("b: its times to change could not be written");
  const [entry, ...others] = JSON.parse(readFileSync(join(out, "files.json"), "utf8"));
  expect(others).toEqual([]);
  expect(entry).toMatchObject({
    id: "a-transfers",
    publisher: "a & Co",
    source: `${host}/a.zip`,
    licenceReadAt: "https://x.example/licence",
    fileOf: st.date,
    confirmed: st.checked,
  });
  const name = `a-transfers.${entry.sha256}.txt`;
  expect(readdirSync(out).sort()).toEqual([name, "files.json"]);
  expect(readFileSync(join(out, name), "utf8")).toBe(transfers.replace("150", "180"));
});

describe("transit-store.py", { timeout: 60_000 }, () => {
  /** The parts of GitHub's API for releases the store uses. */
  interface Asset {
    id: number;
    name: string;
    state: string;
    size: number;
    body: Buffer;
  }
  let assets: Asset[] = [];
  let releases: { id: number; name: string; draft: boolean }[] = [];
  let uploads: string[] = [];
  let requests: string[] = [];
  let failUpload = "";
  let github: Server;
  let api = "";
  let next = 1;
  beforeEach(async () => {
    assets = [];
    releases = [{ id: 7, name: "transit-feeds", draft: false }];
    uploads = [];
    failUpload = "";
    github = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const url = new URL(req.url ?? "", "http://x");
        const answer = (status: number, body: unknown = "") =>
          res
            .writeHead(status)
            .end(typeof body === "string" || body instanceof Buffer ? body : JSON.stringify(body));
        if (req.headers.authorization !== "Bearer secret") return answer(401);
        const path = `${req.method} ${url.pathname.replace("/repos/o/r/releases", "")}`;
        requests.push(path);
        const one = path.match(/^(GET|DELETE) \/assets\/(\d+)$/);
        if (path === "GET ") return answer(200, releases);
        if (path === "POST ") {
          const made = { id: 8, ...JSON.parse(Buffer.concat(chunks).toString()) };
          releases.push(made);
          return answer(201, made);
        }
        if (path === "GET /8/assets") {
          const page = Number(url.searchParams.get("page"));
          return answer(
            200,
            assets.slice((page - 1) * 100, page * 100).map(({ body: _, ...a }) => a),
          );
        }
        if (path === "POST /8/assets") {
          const name = url.searchParams.get("name") ?? "";
          if (failUpload && name.startsWith(failUpload)) return answer(422);
          if (assets.some((a) => a.name === name)) return answer(422); // as GitHub does
          const body = Buffer.concat(chunks);
          uploads.push(name);
          assets.push({ id: next++, name, state: "uploaded", size: body.length, body });
          return answer(201, {});
        }
        const asset = assets.find((a) => one && a.id === Number(one[2]));
        if (!asset) return answer(404);
        if (one?.[1] === "DELETE") {
          assets = assets.filter((a) => a !== asset);
          return answer(204);
        }
        return answer(200, asset.body);
      });
    });
    await new Promise<void>((r) => github.listen(0, "127.0.0.1", r));
    api = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    github.closeAllConnections();
    await new Promise((r) => github.close(r));
  });
  const store = (command: string | string[], env = {}) =>
    run(
      [command].flat(),
      {
        GITHUB_API_URL: api,
        GITHUB_UPLOAD_URL: api,
        GITHUB_REPOSITORY: "o/r",
        GH_TOKEN: "secret",
        TRANSIT_STORE_RETRIES: "0",
        ...env,
      },
      "transit-store.py",
    );

  it("gives every file back with its time, uploads only what changed, survives a cut save", async () => {
    mkdirSync(feedDir(), { recursive: true });
    const write = (id: string, body: Buffer, day: string) => {
      writeFileSync(zipPath(id), body);
      utimesSync(zipPath(id), new Date(day), new Date(day));
    };
    // (a feed that isn't used any more isn't kept)
    list(
      { id: "big" },
      { id: "small-1" },
      { id: "small-2" },
      { id: "refused" },
      { id: "unused", off: "why" },
    );
    const away = { url: "https://a.example", at: "2026-12-27T05:20:00+00:00", why: "403" };
    write("unused", Buffer.from("x"), "2026-12-01");
    const big = Buffer.alloc(8_000_001, "x");
    write("big", big, "2026-12-01");
    write("small-1", Buffer.from("one"), "2026-12-02");
    write("small-2", Buffer.from("two"), "2026-12-03");
    writeFileSync(
      join(feedDir(), "state.json"),
      JSON.stringify({
        big: { etag: '"1"' },
        gone: { error: "x", away },
        refused: { error: "x", away },
      }),
    );
    expect((await store("restore")).out).toContain("the store is empty");
    const saved = await store("save");
    expect(saved.code, saved.out).toBe(0);
    expect(releases[1]).toMatchObject({ draft: true, name: "transit-feeds" });

    const restored = async () => {
      rmSync(feedDir(), { recursive: true });
      const r = await store("restore");
      expect(r.code, r.out).toBe(0);
      return readdirSync(feedDir()).sort();
    };
    expect(await restored()).toEqual([
      "big.gtfs.zip",
      "small-1.gtfs.zip",
      "small-2.gtfs.zip",
      "state.json",
    ]);
    expect(readFileSync(zipPath("big")).equals(big)).toBe(true);
    expect(readFileSync(zipPath("small-2"), "utf8")).toBe("two");
    expect(statSync(zipPath("big")).mtimeMs).toBe(Date.parse("2026-12-01"));
    expect(statSync(zipPath("small-1")).mtimeMs).toBe(Date.parse("2026-12-02"));
    // (a trial reads who gave no file: of the feeds on the list)
    expect(state()).toEqual({ big: { etag: '"1"' }, refused: { error: "x", away } });

    // a trial reads it and can't change it, whatever it has
    const names = assets.map((a) => a.name);
    write("small-1", Buffer.from("trial"), "2026-12-04");
    requests = [];
    const trial = await store("save", { TRANSIT_TRIAL: "1" });
    expect(trial.code).not.toBe(0);
    expect(trial.out).toContain("a trial import only reads the store");
    expect((await store("restore", { TRANSIT_TRIAL: "1" })).code).toBe(0);
    expect(readFileSync(zipPath("small-1"), "utf8")).toBe("one");
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.filter((r) => !r.startsWith("GET"))).toEqual([]);
    expect(assets.map((a) => a.name)).toEqual(names);

    // only small-1's archive and the index are new; the old ones go
    uploads = [];
    const count = assets.length;
    write("small-1", Buffer.from("changed"), "2026-12-04");
    expect((await store("save")).code).toBe(0);
    expect(uploads.map((n) => n.split(/[-.]/)[0])).toEqual(["small", "index"]);
    expect(assets.length).toBe(count);

    // a save that dies before its index: the last one still stands
    write("small-1", Buffer.from("again"), "2026-12-05");
    failUpload = "index";
    expect((await store("save")).code).not.toBe(0);
    await restored();
    expect(readFileSync(zipPath("small-1"), "utf8")).toBe("changed");
  });

  describe("the walks between stops", () => {
    const file = () => join(feedDir(), "..", "walks.txt");
    const restoreWalks = (env = {}) => store(["restore-walks", file()], env);
    const saveWalks = (env = {}) => store(["save-walks", file()], env);
    const lines = (n: number, seconds = 200) =>
      Array.from({ length: n }, (_, i) => `${i} 800000 ${i + 1} 800000 ${seconds} 20817\n`).join(
        "",
      );
    const stored = () => assets.map((a) => a.name).filter((n) => n.startsWith("walks-"));
    beforeEach(() => {
      releases.push({ id: 8, name: "transit-feeds", draft: true });
      mkdirSync(feedDir(), { recursive: true });
    });

    it("come back as they were, and the feeds' save leaves them alone", async () => {
      const none = await restoreWalks();
      expect(none.code, none.out).toBe(3);
      expect(none.out).toContain("the store has no list");
      // (nothing was answered either: no file)
      expect((await saveWalks()).code).toBe(0);
      expect(stored()).toEqual([]);

      writeFileSync(file(), lines(20));
      expect((await saveWalks()).out).toContain("20 stored for the next import, 0 before");
      expect(stored()).toEqual([
        expect.stringMatching(/^walks-[\dTZ.]+\.20\.[0-9a-f]{16}\.txt\.gz$/),
      ]);
      list({ id: "a" });
      writeFileSync(zipPath("a"), "x");
      writeFileSync(join(feedDir(), "state.json"), "{}");
      expect((await store("save")).code).toBe(0);
      expect((await store("restore")).code).toBe(0);

      rmSync(file());
      const back = await restoreWalks({ TRANSIT_TRIAL: "1" });
      expect(back.code, back.out).toBe(0);
      expect(readFileSync(file(), "utf8")).toBe(lines(20));
      expect(readdirSync(join(feedDir(), "..")).filter((n) => n.includes("walks"))).toEqual([
        "walks.txt",
      ]);
    });

    it("are uploaded only when they changed, the last two stay, and a trial can't store any", async () => {
      for (const n of [20, 21, 22]) {
        writeFileSync(file(), lines(n));
        expect((await saveWalks()).code).toBe(0);
      }
      expect(stored().map((n) => n.split(".")[2])).toEqual(["21", "22"]);
      uploads = [];
      expect((await saveWalks()).code).toBe(0);
      expect(uploads).toEqual([]);
      writeFileSync(file(), lines(23));
      const trial = await saveWalks({ TRANSIT_TRIAL: "1" });
      expect(trial.code).not.toBe(0);
      expect(trial.out).toContain("a trial import only reads the store");
      expect(uploads).toEqual([]);
    });

    it("are never replaced by a much shorter list", async () => {
      writeFileSync(file(), lines(20));
      await saveWalks();
      const before = stored();
      writeFileSync(file(), lines(17));
      const short = await saveWalks();
      expect(short.code).toBe(1);
      expect(short.out).toContain("only 17 are left of 20");
      rmSync(file());
      expect((await saveWalks()).code).toBe(1);
      expect(stored()).toEqual(before);
      writeFileSync(file(), lines(18));
      expect((await saveWalks()).code).toBe(0);
    });

    it("are not used when the file is damaged", async () => {
      writeFileSync(file(), lines(20));
      await saveWalks();
      rmSync(file());
      for (const asset of assets) asset.body = asset.body.subarray(0, 40);
      const r = await restoreWalks();
      expect(r.code).toBe(1);
      expect(r.out).toContain("is damaged");
      expect(existsSync(file())).toBe(false);
    });
  });
});

it("indexes the prepared calls on their service days and only unambiguous AVL lines", {
  timeout: 60_000,
}, () => {
  const dir = join(root, "build");
  const stops = join(dir, "feeds", "buses");
  const lu = join(dir, "feeds", "lu");
  mkdirSync(join(dir, "data"), { recursive: true });
  mkdirSync(stops, { recursive: true });
  mkdirSync(lu, { recursive: true });
  writeFileSync(
    join(dir, "data", "gtfsrt-feeds.json"),
    JSON.stringify([
      { id: "buses-1", adapter: "running" },
      { id: "buses-2", adapter: "alerts" },
      { id: "lu-1", adapter: "avl" },
    ]),
  );
  writeFileSync(join(stops, "agency.txt"), "agency_timezone\nEurope/Berlin\n");
  writeFileSync(join(stops, "trips.txt"), "trip_id,route_id,service_id\nt,r,s\n");
  writeFileSync(
    join(stops, "calendar_dates.txt"),
    "service_id,date,exception_type\ns,20261223,1\ns,20261224,2\ns,20261226,1\n",
  );
  writeFileSync(
    join(stops, "stop_times.txt"),
    "trip_id,stop_sequence,stop_id,arrival_time,departure_time\nt,2,b,25:10:00,25:11:00\nt,1,a,23:00:00,23:00:00\n",
  );
  writeFileSync(
    join(lu, "routes.txt"),
    "route_id,agency_id,route_short_name\na,6,6\nb,3,6\nc,6,8\nd,6,8\n",
  );
  execFileSync("python3", ["-I", join(SCRIPTS, "transit-realtime.py"), dir, TODAY]);
  const db = join(dir, "data", "gtfsrt.sqlite");
  const result = python(
    `import json,sqlite3,sys
db=sqlite3.connect(sys.argv[1])
print(json.dumps([db.execute("select * from lines").fetchall(),db.execute("select * from trips").fetchall()]))`,
    db,
  );
  expect(JSON.parse(result)).toEqual([
    [["lu", "6", "a"]],
    [
      [
        "buses",
        "t",
        "r",
        JSON.stringify({ "20261223": Date.parse("2026-12-22T23:00Z") / 1000 }),
        '[[1,"a",82800,82800],[2,"b",90600,90660]]',
      ],
    ],
  ]);
});
