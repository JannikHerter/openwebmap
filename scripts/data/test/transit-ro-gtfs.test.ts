// scripts/data/transit-ro-gtfs.py: Romania's official train timetable (XML) as GTFS, and the table
// of its stations' positions. The fixture has nine real trains.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../transit-ro-gtfs.py");
const STATIONS = resolve(import.meta.dirname, "../transit-ro-stations.csv");
const FIXTURE = resolve(import.meta.dirname, "fixtures/transit-ro/cfr-calatori.xml");

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-transit-ro-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Row = Record<string, string>;

function convert(xml = readFileSync(FIXTURE, "utf8"), ...args: string[]) {
  const file = join(dir, "in.xml");
  const zip = join(dir, "out.zip");
  writeFileSync(file, xml);
  const run = spawnSync("python3", ["-I", SCRIPT, zip, file, ...args], { encoding: "utf8" });
  return { ...run, zip };
}

function read(zip: string): Record<string, Row[]> {
  const run = spawnSync(
    "python3",
    [
      "-I",
      "-c",
      "import csv, io, json, sys, zipfile\n" +
        "z = zipfile.ZipFile(sys.argv[1])\n" +
        "print(json.dumps({n[:-4]: list(csv.DictReader(io.StringIO(z.read(n).decode()))) for n in z.namelist()}))",
      zip,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(run.stdout);
}

/** "07:10:00 07:10:00 936", … */
const calls = (gtfs: Record<string, Row[]>, train: string) =>
  gtfs.stop_times
    ?.filter((s) => s.trip_id === `6100826-${train}`)
    .map((s) => `${s.arrival_time} ${s.departure_time} ${s.stop_id}`);

/** A stations file with positions for these codes only. */
function stations(...codes: string[]): string {
  const path = join(dir, "stations.csv");
  const lines = codes.map((code) => `${code},Name ${code},45.0,25.0,rinf`);
  writeFileSync(path, `${["code,name,lat,lon,source", ...lines].join("\n")}\n`);
  return path;
}

describe("transit-ro-gtfs.py", () => {
  it("writes the companies, kinds of trains and names", () => {
    const run = convert();
    expect(run.stderr).toBe("");
    const gtfs = read(run.zip);
    expect(gtfs.agency).toEqual([
      expect.objectContaining({
        agency_name: "CFR Călători",
        agency_timezone: "Europe/Bucharest",
      }),
    ]);
    expect(gtfs.routes?.map((r) => [r.route_id, r.route_short_name, r.route_type])).toEqual([
      ["6100826-R", "", "106"],
      ["6100826-R-M", "", "106"],
      ["6100826-bus", "", "714"],
    ]);
    const names = gtfs.trips?.map((t) => [t.trip_short_name, t.trip_headsign]);
    expect(names).toContainEqual(["R 1061", "Iași"]);
    expect(names).toContainEqual(["Auto 9700", "București Progresu"]);
    expect(gtfs.feed_info?.[0]).toMatchObject({
      feed_start_date: "20261213",
      feed_end_date: "20271211",
    });
  });

  it("counts on after midnight and leaves out technical stops", () => {
    const gtfs = read(convert().zip);
    expect(calls(gtfs, "7948")).toEqual([
      "23:52:00 23:52:00 69989",
      "24:06:00 24:06:30 70029",
      "24:17:00 24:17:00 10017",
    ]);
    // 4 minutes at Mogoșoaia (70031) are for a train the other way
    expect(calls(gtfs, "7964")).toEqual(["01:39:00 01:39:00 69989", "02:12:00 02:12:00 10017"]);
  });

  it("keeps the long stops marked A", () => {
    const xml = readFileSync(FIXTURE, "utf8");
    const code = /CodStaOrigine="(\d+)"[^>]*TipOprire="A"/.exec(xml)?.[1];
    expect(code).toBeDefined();
    expect(calls(read(convert().zip), "5213")?.some((c) => c.endsWith(` ${code}`))).toBe(true);
  });

  it("starts at the station across the border, not at the border", () => {
    const first = calls(read(convert().zip), "1061")?.slice(0, 2);
    expect(first).toEqual(["07:10:00 07:10:00 936", "07:18:00 08:08:00 61092"]);
  });

  it("knows the days: weekdays, weekends and public holidays", () => {
    const gtfs = read(convert().zip);
    const service = (train: string) => {
      const id = gtfs.trips?.find((t) => t.trip_id === `6100826-${train}`)?.service_id;
      const week = gtfs.calendar?.find((c) => c.service_id === id) ?? {};
      return {
        week: ["monday", "friday", "saturday", "sunday"].map((d) => week[d]).join(""),
        dates: gtfs.calendar_dates
          ?.filter((d) => d.service_id === id)
          .map((d) => `${d.exception_type === "1" ? "+" : "-"}${d.date}`),
      };
    };
    expect(service("7964")).toEqual({ week: "1111", dates: [] });
    // Good Friday, Easter Monday and Whit Monday of the Orthodox calendar among them
    const holidays = ["20261225", "20270101", "20270106", "20270107", "20270430"];
    holidays.push("20270503", "20270601", "20270621", "20271130", "20271201");
    // 799: Monday to Friday, not on public holidays
    expect(service("4533")).toEqual({ week: "1100", dates: holidays.map((d) => `-${d}`) });
    // 480: Saturday, Sunday and public holidays
    expect(service("7035")).toEqual({ week: "0011", dates: holidays.map((d) => `+${d}`) });
  });

  it("clips the calendars to the timetable", () => {
    const xml = readFileSync(FIXTURE, "utf8");
    const early = xml.replaceAll('DeLa="20261213" Id=', 'DeLa="20251214" Id=');
    expect(early).not.toBe(xml);
    expect(read(convert(early).zip).calendar).toEqual(read(convert().zip).calendar);
  });

  it("leaves out trains that never run, and a train's second version on the same days", () => {
    const run = convert();
    expect(run.stdout).toContain("never run: 13501\n");
    expect(run.stdout).toMatch(/same number .*: 7964A\n/);
    const ids = read(run.zip).trips?.map((t) => t.trip_id);
    expect(ids).toHaveLength(7);
    expect(ids).not.toContain("6100826-7964A");
  });

  it("keeps a second version on the other days", () => {
    const xml = readFileSync(FIXTURE, "utf8");
    const at = xml.indexOf('Numar="7964A"');
    expect(at).toBeGreaterThan(0);
    const daily = 'PinaLa="20271211" Tip="Da" Zile="16767"';
    const other = xml.indexOf('Numar="7964"');
    const until = xml.indexOf(daily, other);
    const cut = `${xml.slice(0, until)}PinaLa="20270215" Tip="Da" Zile="16767"${xml.slice(until + daily.length)}`;
    const gtfs = read(convert(cut).zip);
    const second = gtfs.trips?.find((t) => t.trip_id === "6100826-7964A");
    expect(second?.trip_short_name).toBe("R-M 7964");
    expect(gtfs.calendar?.find((c) => c.service_id === second?.service_id)).toMatchObject({
      start_date: "20270216",
      end_date: "20271211",
    });
  });

  it("leaves out a stop without a position and keeps the train and its destination", () => {
    const run = convert(undefined, "--stations", stations("61092", "61080"));
    const gtfs = read(run.zip);
    expect(calls(gtfs, "1061")).toEqual(["07:18:00 08:08:00 61092", "08:17:00 08:18:00 61080"]);
    expect(gtfs.trips).toHaveLength(1);
    expect(gtfs.trips?.[0]?.trip_headsign).toBe("Iași");
    expect(run.stdout).toMatch(/fewer than two stops with a position: .*7964/);
    expect(run.stdout).toMatch(/without a position left out: .*Ungheni \(936\) 1/);
  });

  it("writes the same bytes again", () => {
    const first = readFileSync(convert().zip);
    expect(readFileSync(convert().zip).equals(first)).toBe(true);
  });

  it("refuses what isn't such a timetable, without a file", () => {
    const xml = readFileSync(FIXTURE, "utf8");
    for (const [bad, why] of [
      ["<html></html>", "no trains"],
      ["not xml", "syntax error"],
      [xml.replace("<XmlIf", "<!DOCTYPE x [<!ENTITY a 'b'>]>\n<XmlIf"), "DTD"],
      [xml.replaceAll('Operator="6100826"', 'Operator="1"'), "unknown company 1"],
      [xml.replace('Tip="Da"', 'Tip="Nu"'), "unknown calendar type Nu"],
    ] as const) {
      const run = convert(bad);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain(why);
      expect(existsSync(run.zip)).toBe(false);
    }
  });
});

describe("transit-ro-stations.csv", () => {
  it("has each station once, with a position and its source or neither", () => {
    const [header, ...rows] = readFileSync(STATIONS, "utf8").trimEnd().split("\n");
    expect(header).toBe("code,name,lat,lon,source");
    expect(new Set(rows.map((r) => r.split(",")[0])).size).toBe(rows.length);
    for (const row of rows) {
      expect(row).toMatch(
        /^\d+,[^,"]+,(,,|4[3-8]\.\d{5},2\d\.\d{5},(aiga|wikidata|geonames|rinf|rinf-shifted))$/,
      );
    }
  });
});
