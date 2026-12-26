// scripts/data/transit-ro-gtfs.py: Romania's official train timetable (XML) as GTFS, and the table
// of its stations' positions. The fixture has ten real trains.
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
  // (ten trains aren't what a company usually has, and one of them stops at many halts without a position)
  const few = ["--min-usual", "0", "--max-missing", "100"];
  const run = spawnSync("python3", ["-I", SCRIPT, ...few, zip, file, ...args], {
    encoding: "utf8",
  });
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

interface Fake {
  number: string;
  /** [station, minute of arrival, minute of departure] */
  stops: [string, number, number][];
  from?: string;
  to?: string;
  days?: number;
  operator?: string;
}

/** A timetable in the files' form, for what the ten trains don't have. */
function timetable(trains: Fake[], until = "20271211"): string {
  const xml = trains.map(({ number, stops, from, to, days, operator }) => {
    const sections = stops.map(([code, arrival, departure], n) => {
      const next = stops[n + 1] ?? [code, departure];
      return (
        `<ElementTrasa CodStaOrigine="${code}" DenStaOrigine="S${code}" CodStaDest="${next[0]}" ` +
        `DenStaDestinatie="S${next[0]}" OraP="${departure * 60}" OraS="${next[1] * 60}" ` +
        `Km="${(next[1] - departure) * 1000}" StationareSecunde="${(departure - arrival) * 60}" TipOprire="C"/>`
      );
    });
    return (
      `<Tren Numar="${number}" Operator="${operator ?? "6100826"}" CategorieTren="R"><Trase><Trasa>${sections.join("")}</Trasa></Trase>` +
      `<RestrictiiTren><CalendarTren DeLa="${from ?? "20261213"}" PinaLa="${to ?? until}" Tip="Da" Zile="${days ?? 16767}"/></RestrictiiTren></Tren>`
    );
  });
  return (
    `<XmlIf><XmlMts><Mt DataExport="20261202" MtValabilDeLa="20261213" MtValabilPinaLa="${until}">` +
    `<Trenuri>${xml.join("")}</Trenuri></Mt></XmlMts></XmlIf>`
  );
}

/** Each trip's stations, on a day. */
function on(gtfs: Record<string, Row[]>, date: string): Record<string, string> {
  const runs = new Set<string>();
  const weekday = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"][
    new Date(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T12:00Z`).getUTCDay()
  ] as string;
  for (const c of gtfs.calendar ?? []) {
    const id = c.service_id as string;
    const other = gtfs.calendar_dates?.find((d) => d.service_id === id && d.date === date);
    const inside = (c.start_date as string) <= date && date <= (c.end_date as string);
    if (other ? other.exception_type === "1" : inside && c[weekday] === "1") runs.add(id);
  }
  const trips = gtfs.trips?.filter((t) => runs.has(t.service_id as string)) ?? [];
  return Object.fromEntries(
    trips.map((t) => {
      const stops = gtfs.stop_times?.filter((s) => s.trip_id === t.trip_id) ?? [];
      return [t.trip_id?.replace("6100826-", ""), stops.map((s) => s.stop_id).join(" ")];
    }),
  );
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
  });

  it("leaves out technical stops", () => {
    // 4 minutes at Mogoșoaia (70031) are for a train the other way
    const gtfs = read(convert().zip);
    expect(calls(gtfs, "7964")).toEqual(["01:39:00 01:39:00 69989", "02:12:00 02:12:00 10017"]);
  });

  it("leaves out a spare night train only on days when a usual one runs near it", () => {
    const trains: Fake[] = [
      {
        number: "7964",
        stops: [
          ["1", 99, 99],
          ["2", 132, 132],
        ],
      },
      // the usual one, in January only, and one that is too late to stand in for it
      {
        number: "7904",
        stops: [
          ["1", 72, 72],
          ["2", 97, 97],
        ],
        from: "20270101",
        to: "20270131",
      },
      {
        number: "7906",
        stops: [
          ["1", 152, 152],
          ["2", 177, 177],
        ],
      },
    ];
    const run = convert(timetable(trains), "--stations", stations("1", "2"));
    expect(run.stdout).toContain("spare night trains left out: 7964 on 31 days\n");
    expect(run.stdout).toContain(
      "LOOK: spare night trains without a usual one near them, kept: 7964 on 333 days\n",
    );
    const gtfs = read(run.zip);
    expect(on(gtfs, "20270131")).toEqual({ "7904": "1 2", "7906": "1 2" });
    expect(on(gtfs, "20270201")).toEqual({ "7906": "1 2", "7964": "1 2" });
  });

  it("asks for a look at the spare night trains of a timetable it doesn't know", () => {
    const stops: Fake["stops"] = [
      ["1", 99, 99],
      ["2", 132, 132],
    ];
    const look = (operator: string, until: string) =>
      convert(
        timetable([{ number: "7964", stops, operator }], until),
        "--stations",
        stations("1", "2"),
      ).stdout;
    const text = "LOOK: CFR Călători's timetable until 2028-12-09: SPARE doesn't say";
    expect(look("6100826", "20281209")).toContain(text);
    expect(look("6100826", "20271211")).not.toContain("SPARE");
    // a company that has no trains to the airport
    expect(look("247232", "20281209")).not.toContain("SPARE");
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

  it("ends there too", () => {
    const gtfs = read(convert().zip);
    expect(calls(gtfs, "1062")?.slice(-1)).toEqual(["20:31:00 20:31:00 936"]);
    expect(gtfs.trips?.find((t) => t.trip_id === "6100826-1062")?.trip_headsign).toBe("Ungheni");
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
    expect(service("7948")).toEqual({ week: "1111", dates: [] });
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
    const late = xml.replaceAll('PinaLa="20271211" Tip=', 'PinaLa="20271231" Tip=');
    expect(late).not.toBe(xml);
    expect(read(convert(late).zip).calendar).toEqual(read(convert().zip).calendar);
  });

  it("leaves out trains that never run", () => {
    const run = convert();
    expect(run.stdout).toContain("never run: 13501\n");
    expect(read(run.zip).trips?.map((t) => t.trip_id)).not.toContain("6100826-13501");
  });

  const A: [string, number, number] = ["1", 600, 600];
  const B: [string, number, number] = ["2", 620, 621];
  const C: [string, number, number] = ["3", 640, 641];
  const D: [string, number, number] = ["4", 660, 660];
  const four = () => ["--stations", stations("1", "2", "3", "4", "5")];

  it("keeps a second version of a train only on the days without the first", () => {
    const xml = timetable([
      { number: "72A", stops: [A, B, D] },
      { number: "72", stops: [A, C, D], to: "20270215" },
    ]);
    const run = convert(xml, ...four());
    expect(run.stdout).toContain("twice, left out: 72A on 65 days of 72\n");
    const gtfs = read(run.zip);
    expect(on(gtfs, "20270215")).toEqual({ "72": "1 3 4" });
    expect(on(gtfs, "20270216")).toEqual({ "72A": "1 2 4" });
    expect(gtfs.trips?.map((t) => t.trip_short_name)).toEqual(["R 72", "R 72"]);
  });

  it("cuts the stretch that a bus of the same number runs, on the bus's days", () => {
    const bus: Fake = {
      number: "AUTO9553",
      stops: [
        ["2", 610, 610],
        ["3", 650, 650],
      ],
    };
    const xml = timetable([
      { number: "9553", stops: [A, B, C, D] },
      { ...bus, from: "20270217", to: "20271130" },
    ]);
    const run = convert(xml, ...four());
    expect(run.stdout).toContain("a bus runs instead, cut: 9553 from S2 to S3 on 287 days\n");
    const gtfs = read(run.zip);
    const cut = { "9553-part1": "1 2", "9553-part2": "3 4", AUTO9553: "2 3" };
    expect(on(gtfs, "20270216")).toEqual({ "9553": "1 2 3 4" });
    expect(on(gtfs, "20270217")).toEqual(cut);
    expect(on(gtfs, "20271130")).toEqual(cut);
    expect(on(gtfs, "20271201")).toEqual({ "9553": "1 2 3 4" });
    expect(gtfs.trips?.map((t) => t.trip_short_name).sort()).toEqual([
      "Auto 9553",
      "R 9553",
      "R 9553",
      "R 9553",
    ]);
  });

  it("cuts two stretches with two buses", () => {
    const xml = timetable([
      { number: "9553", stops: [A, B, C, D, ["5", 680, 680]] },
      {
        number: "AUTO9553",
        stops: [
          ["1", 600, 600],
          ["2", 630, 630],
        ],
      },
      {
        number: "AUTO9553A",
        stops: [
          ["3", 640, 640],
          ["4", 670, 670],
        ],
      },
    ]);
    expect(on(read(convert(xml, ...four()).zip), "20270401")).toMatchObject({
      "9553-part2": "2 3",
      "9553-part3": "4 5",
    });
  });

  it("keeps a train whose bus only goes on from its last station", () => {
    const xml = timetable([
      { number: "1537", stops: [A, B] },
      {
        number: "Auto1537",
        stops: [
          ["2", 630, 630],
          ["4", 660, 660],
        ],
      },
    ]);
    expect(on(read(convert(xml, ...four()).zip), "20270401")).toEqual({
      "1537": "1 2",
      Auto1537: "2 4",
    });
  });

  it("takes two trains of a company at the same minute for one, the one made for the day", () => {
    const xml = timetable([
      { number: "5055", stops: [A, B, C, D] },
      { number: "5057", stops: [A, B, C, ["4", 665, 665]], days: 0b100010000 },
      // over an hour later, so by another way
      { number: "16028", stops: [A, ["4", 730, 730]] },
      { number: "11086", stops: [A, B, C, D], operator: "236037" },
    ]);
    const run = convert(xml, ...four());
    expect(run.stdout).toMatch(/twice, left out: 5055 on 5\d days of 5057\n/);
    const gtfs = read(run.zip);
    const always = ["16028", "236037-11086"];
    expect(Object.keys(on(gtfs, "20270401")).sort()).toEqual([...always, "5055"].sort());
    expect(Object.keys(on(gtfs, "20270402")).sort()).toEqual([...always, "5057"].sort());
  });

  it("leaves out a stop without a position and keeps the train and its destination", () => {
    const run = convert(undefined, "--stations", stations("61092", "61080"));
    const gtfs = read(run.zip);
    expect(calls(gtfs, "1061")).toEqual(["07:18:00 08:08:00 61092", "08:17:00 08:18:00 61080"]);
    expect(gtfs.trips?.map((t) => t.trip_headsign)).toEqual(["Iași", "Ungheni"]);
    expect(run.stdout).toMatch(/fewer than two stops with a position: .*7948/);
    expect(run.stdout).toMatch(/without a position left out: .*Ungheni \(936\) 2/);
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
      [xml.replace('TipOprire="A"', 'TipOprire="X"'), "unknown kind of stop X"],
      [xml.replaceAll('Zile="799"', 'Zile="1598"'), "unknown days 1598"],
      [xml.replace('StationareSecunde="60"', 'StationareSecunde="1"'), "another wait"],
      [
        xml.replace(/(OraP|OraS|StationareSecunde)="(\d+)"/g, (_, k, s) => `${k}="${s / 60}"`),
        "", // (halves of minutes)
      ],
      [xml.replace(/ Km="(\d+)"/g, (_, km) => ` Km="${km * 60}"`), "km/h"],
    ] as const) {
      const run = convert(bad);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain(why);
      expect(existsSync(run.zip)).toBe(false);
    }
  });

  it("refuses half a file, and too many stops without a position", () => {
    const xml = readFileSync(FIXTURE, "utf8");
    const half = convert(xml, "--min-usual", "67");
    expect(half.status).toBe(1);
    expect(half.stderr).toContain("trains a day of CFR Călători, usually 1107");
    const lost = convert(xml, "--max-missing", "7", "--stations", stations("61092", "61080"));
    expect(lost.status).toBe(1);
    expect(lost.stderr).toContain("stops have no position, more than 7 %");
    expect(existsSync(lost.zip)).toBe(false);
  });

  it("refuses a company with far fewer trains or stops than usual, and asks for a look at a few less", () => {
    // Ferotrafic has 20 trains a day with 8.2 stops each
    const codes = ["1", "2", "3", "4", "5", "6", "7", "8"];
    const ferotrafic = (trains: number) =>
      timetable(
        Array.from({ length: trains }, (_, n) => ({
          number: `${n + 1}`,
          operator: "247232",
          stops: codes.map((code, i): [string, number, number] => [
            code,
            300 + n * 30 + i * 5,
            300 + n * 30 + i * 5,
          ]),
        })),
      );
    const result = (xml: string) =>
      convert(xml, "--min-usual", "67", "--stations", stations(...codes));
    const usual = result(ferotrafic(20));
    expect(usual.status).toBe(0);
    expect(usual.stdout).not.toContain("LOOK");
    const fewer = result(ferotrafic(15));
    expect(fewer.status).toBe(0);
    expect(fewer.stdout).toContain("LOOK: 15 trains a day of Ferotrafic TFI, usually 20\n");
    // stops for passengers under another letter that we know
    const passed = result(ferotrafic(20).replaceAll('TipOprire="C"', 'TipOprire="N"'));
    expect(passed.status).toBe(1);
    expect(passed.stderr).toContain("2 stops per train of Ferotrafic TFI, usually 8.2");
  });

  it("goes on without a smaller company's file, and says so", () => {
    const small = join(dir, "small.xml");
    writeFileSync(small, "<html></html>");
    const run = convert(undefined, small, join(dir, "missing.xml"));
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("LOOK: left out small.xml: no trains\n");
    expect(run.stdout).toContain("LOOK: left out missing.xml: ");
    expect(read(run.zip).agency).toHaveLength(1);
  });

  it("names stations that the table lacks", () => {
    const run = convert(undefined, "--stations", stations("61092", "61080"));
    expect(run.stdout).toMatch(/LOOK: stations that aren't in stations.csv: .*Ungheni \(936\)/);
  });
});

describe("transit-ro-stations.py", () => {
  it("weighs the sources, takes nothing from OpenStreetMap and leaves out what it contradicts", () => {
    const SCRIPT_STATIONS = resolve(import.meta.dirname, "../transit-ro-stations.py");
    // six stations in a line, 5 km apart: 0.0636° of longitude at 45° north
    const at = (n: number, north = 0) => [45 + north / 111.2, 25 + n * 0.0636] as const;
    const names = ["Alba", "Brad", "Cernavoda", "Deva", "Eforie", "Fetesti"];
    // the register has Cernavoda and Eforie 4 km too far north
    const rinf = names.map((name, n) => [
      `RO${n + 1}`,
      name,
      "",
      ...at(n, n === 2 || n === 4 ? 4 : 0.2),
    ]);
    const point = (n: number, north: number) => `Point(${at(n, north)[1]} ${at(n, north)[0]})`;
    const geonames = [
      ["1", "Eforie", "", "", ...at(4, 0.05), "S", "RSTN", ..."RO,,,,,,,,,,".split(",")],
    ];
    const osm = names.map((name, n) => ({
      content: {
        osm_key: "railway",
        osm_value: "station",
        name: { name },
        centroid: [...at(n)].reverse(),
      },
    }));
    const write = (name: string, text: string) => writeFileSync(join(dir, name), text);
    write("rinf.csv", ["uopid,name,type,lat,long", ...rinf.map((r) => r.join(","))].join("\n"));
    // Brad's point is OpenStreetMap's, Deva's isn't
    write(
      "wikidata.csv",
      `i,iLabel,c\nQ1,Gara Brad,${point(1, 0)}\nQ2,Gara Deva,${point(3, 0.03)}\n`,
    );
    write("aiga.json", JSON.stringify([["Staţia Fetesti", ...at(5, 0.04), 1]]));
    write("osm.jsonl", osm.map((o) => JSON.stringify(o)).join("\n"));
    write("RO.txt", geonames.map((g) => g.join("\t")).join("\n"));
    spawnSync("python3", ["-I", "-m", "zipfile", "-c", "geonames.zip", "RO.txt"], { cwd: dir });
    const line = names.map((_, n): [string, number, number] => [`${n + 1}`, n * 5, n * 5]);
    write(
      "trains.xml",
      timetable([{ number: "1", stops: line }]).replace(
        /DenSta(\w+)="S(\d)"/g,
        (_, k, n) => `DenSta${k}="${names[Number(n) - 1]} h."`,
      ),
    );
    const table = join(dir, "table.csv");
    write("table.csv", "code,name,lat,lon,source\n");
    const run = spawnSync("python3", ["-I", SCRIPT_STATIONS, dir, table, join(dir, "trains.xml")], {
      encoding: "utf8",
    });
    expect(run.stderr).toBe("");
    const rows = readFileSync(table, "utf8").trimEnd().split("\n").slice(1);
    expect(rows.map((row) => row.split(",")).map(([, name, , , source]) => [name, source])).toEqual(
      [
        ["Alba", "rinf"],
        ["Brad", "rinf"],
        ["Cernavoda", ""],
        ["Deva", "wikidata"],
        ["Eforie", "geonames"],
        ["Fetesti", "aiga"],
      ],
    );
    expect(run.stdout).toContain(
      "without: Cernavoda h. (3), 1 trains: 4.0 km from OpenStreetMap's",
    );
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
