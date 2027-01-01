// Stops whose timetable has ended (ended.ts), from the file scripts/data/transit-ended.py writes.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { StopTime } from "../src/departures.ts";
import { EndedStops } from "../src/ended.ts";

const dir = mkdtempSync(join(tmpdir(), "ended-"));
let ended: EndedStops;

/** Python's cell(), written down once: both sides must sort the stops into the same squares. */
const cell = (lat: number, lon: number) =>
  (Math.floor(lat * 100) + 9000) * 36000 + Math.floor(lon * 100) + 18000;

beforeAll(() => {
  const path = join(dir, "ended-stops.sqlite");
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE ends (id INTEGER PRIMARY KEY, feed TEXT, day TEXT, at INTEGER);
    CREATE TABLE stops (cell INTEGER, lat REAL, lon REAL, ended INTEGER, departures INTEGER, kinds INTEGER, arrivals INTEGER)`);
  const end = db.prepare("INSERT INTO ends VALUES (?, ?, ?, ?)");
  end.run(1, "it-city", "2027-01-01", Date.parse("2027-01-01T02:00:00Z") / 1000);
  end.run(2, "it-coaches", "2027-01-20", Date.parse("2027-01-20T02:00:00Z") / 1000);
  const stop = db.prepare("INSERT INTO stops VALUES (?, ?, ?, ?, ?, ?, ?)");
  const put = (
    lat: number,
    lon: number,
    file: number,
    departures: number,
    kinds: number,
    arrivals = 1,
  ) => stop.run(cell(lat, lon), lat, lon, file, departures, kinds, arrivals);
  put(45.8, 9.5, 1, 100, 8, 0); // where one can only get on
  put(45.4601, 9.1899, 1, 100, 8); // a bus stop, at the edge of its square
  put(45.4601, 9.1899, 2, 5, 8);
  put(45.6, 9.3, 1, 4, 8); // four buses a day
  // trams that ended earlier than the metro, which has more departures
  put(69.65, 18.955, 1, 100, 8); // in Tromsø, where a hundredth of a degree is 390 m
  put(45.7, 9.4, 1, 30, 4);
  put(45.7, 9.4, 2, 300, 2);
  db.close();
  const loaded = EndedStops.load(path, () => {});
  if (!loaded) throw new Error("not loaded");
  ended = loaded;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("does without a file that is missing or broken", () => {
  const said: string[] = [];
  const log = (msg: string) => said.push(msg);
  expect(EndedStops.load(join(dir, "none.sqlite"), log)).toBeUndefined();
  expect(said).toEqual([]);
  writeFileSync(join(dir, "broken.sqlite"), "half an upload, half an upload");
  expect(EndedStops.load(join(dir, "broken.sqlite"), log)).toBeUndefined();
  expect(said).toHaveLength(1);
});

const leaves = (time: string) =>
  ({ mode: "BUS", realTime: false, place: { scheduledDeparture: time } }) as StopTime;
/** A board at the stop, asked for from a place next to it, across the edge of the square. */
const board = (time: string, rows: string[] = [], more = {}) =>
  ended.board(
    new URLSearchParams({ center: "45.4599,9.1901", radius: "150", time, ...more }),
    rows.map(leaves),
  );

it("says from which day on a board has no timetable, and whether something else leaves", () => {
  expect(board("2027-01-05T07:00:00Z")).toEqual({ from: "2027-01-01" });
  // (the next trips on the board are weeks away)
  expect(board("2027-01-05T07:00:00Z", ["2027-01-18T07:00:00Z"])).toEqual({ from: "2027-01-01" });
  expect(board("2027-01-05T07:00:00Z", ["2027-01-05T07:10:00Z"])).toEqual({
    from: "2027-01-01",
    partly: true,
  });
});

it("goes by what has ended by then, not by a bigger one that ends within the day", () => {
  const at = { center: "45.7,9.4" };
  const metro = ["2027-01-19T21:10:00Z", "2027-01-20T01:00:00Z"];
  expect(board("2027-01-19T21:00:00Z", metro, at)).toEqual({ from: "2027-01-01", partly: true });
  expect(board("2027-01-21T21:00:00Z", [], at)).toEqual({ from: "2027-01-20" });
});

it("says nothing when what is missing is a trifle next to the rest", () => {
  // four buses a day are missing here
  const at = { center: "45.6,9.3" };
  const rows = (n: number) => Array.from({ length: n }, () => "2027-01-05T07:10:00Z");
  expect(board("2027-01-05T07:00:00Z", rows(16), at)).toEqual({ from: "2027-01-01", partly: true });
  expect(board("2027-01-05T07:00:00Z", rows(17), at)).toBeUndefined();
  // … and a hundred here, however long a list was asked for
  expect(board("2027-01-05T07:00:00Z", rows(150))).toMatchObject({ partly: true });
});

it("says it on the last evening too, once the board is at its end", () => {
  const last = "2026-12-31T22:50:00Z";
  expect(board("2026-12-31T22:00:00Z", [last])).toEqual({ from: "2027-01-01" });
  expect(board("2026-12-31T22:00:00Z", [last, "2027-01-01T07:00:00Z"])).toBeUndefined();
  expect(board("2026-12-30T07:00:00Z", [last])).toBeUndefined();
  // a full list doesn't show where the timetable ends
  expect(board("2026-12-31T22:00:00Z", [last, last], { n: "2" })).toBeUndefined();
  expect(board("2026-12-31T22:00:00Z", [last, last], { n: "60" })).toEqual({ from: "2027-01-01" });
});

it("keeps to the board's stops and kinds of vehicles", () => {
  const time = "2027-01-05T07:00:00Z";
  expect(board(time, [], { mode: "BUS,COACH" })).toEqual({ from: "2027-01-01" });
  expect(board(time, [], { mode: "TRAM" })).toBeUndefined();
  expect(board(time, [], { arriveBy: "true" })).toEqual({ from: "2027-01-01" });
  expect(board(time, [], { center: "45.8,9.5" })).toEqual({ from: "2027-01-01" });
  expect(board(time, [], { center: "45.8,9.5", arriveBy: "true" })).toBeUndefined();
  expect(board(time, [], { center: "45.4599,9.1950" })).toBeUndefined();
  expect(board(time, [], { center: "it-city_1" })).toBeUndefined();
  expect(board("nonsense")).toBeUndefined();
});

it("tells a trip that starts or ends among such stops", () => {
  const [stop, elsewhere] = [
    { lat: 45.4625, lon: 9.1901 },
    { lat: 45.5, lon: 9.0 },
  ];
  const at = (time: string, more = {}) => new URLSearchParams({ time, ...more });
  const time = at("2027-01-05T07:00:00Z");
  expect(ended.trip([stop, elsewhere], time)).toEqual({ from: "2027-01-01" });
  expect(ended.trip([elsewhere, stop], time)).toEqual({ from: "2027-01-01" });
  expect(ended.trip([stop, elsewhere], at("2026-12-31T07:00:00Z"))).toBeUndefined();
  expect(ended.trip([elsewhere, undefined], time)).toBeUndefined();
  const only = (transitModes: string) => at("2027-01-05T07:00:00Z", { transitModes });
  expect(ended.trip([stop, elsewhere], only("BUS,TRAM"))).toEqual({ from: "2027-01-01" });
  expect(ended.trip([stop, elsewhere], only("TRANSIT"))).toEqual({ from: "2027-01-01" });
  expect(ended.trip([stop, elsewhere], only("REGIONAL_RAIL"))).toBeUndefined();
  // two squares to the east, but near
  expect(ended.trip([{ lat: 69.65, lon: 18.945 }, elsewhere], time)).toEqual({
    from: "2027-01-01",
  });
  expect(ended.trip([{ lat: 69.65, lon: 18.9549 }, elsewhere], time)).toEqual({
    from: "2027-01-01",
  });
  // a village with four buses a day: few would have taken one
  expect(ended.trip([{ lat: 45.6, lon: 9.3 }, elsewhere], time)).toBeUndefined();
});
