import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { StopTime } from "./departures.ts";
import { distanceM, type LatLon } from "./geo.ts";

// Stops whose timetable has ended because the publisher hasn't put up the next one: "no departures" would
// be wrong there, buses and trains may still run. Which ones, the import finds out from the files
// (scripts/data/transit-ended.py, docs/data-sources/transit.md#timetables-that-have-ended).

/** What the apps say it with. */
export interface NoTimetable {
  /** The first day without a timetable, at the stop (YYYY-MM-DD). */
  from: string;
  /** Other departures are there: only some are missing. */
  partly?: true;
}

const DAY_MS = 24 * 3600_000;
/** The apps' boards have the stops this near. */
const BOARD_M = 150;
/** A trip starts or ends at a stop this near: what people walk without a second thought. */
const NEAR_M = 500;
/** With fewer departures a day around a trip's end than this, few would have taken one. */
const NEAR_DEPARTURES = 20;

/** Less than this part of a board's other departures is a trifle: three coaches a day at a main station. */
const TRIFLE = 1 / 4;
/** The rows the apps ask for at first: the note stays when they ask for more. */
const FIRST_ROWS = 60;

/** The kinds of vehicles, as bits: KINDS in transit-ended.py. */
const TRAIN = 1;
const KIND: Record<string, number> = {
  SUBWAY: 2,
  METRO: 2,
  TRAM: 4,
  BUS: 8,
  COACH: 8,
  ODM: 8,
  RIDE_SHARING: 8,
  FLEX: 8,
  FERRY: 16,
  AIRPLANE: 32,
  FUNICULAR: 64,
  AERIAL_LIFT: 64,
  AREAL_LIFT: 64,
  CABLE_CAR: 64,
};
const kindsOf = (modes: string | null) =>
  modes ? modes.split(",").reduce((bits, m) => bits | (KIND[m] ?? TRAIN), 0) : ~0;

/** The squares of a hundredth of a degree that transit-ended.py sorts the stops into. */
const cellOf = (lat: number, lon: number) =>
  (Math.floor(lat * 100) + 9000) * 36000 + Math.floor(lon * 100) + 18000;

interface Ended {
  day: string;
  /** From when on (epoch ms): the night's last trips have left. */
  at: number;
  /** A day, at all of these stops together. */
  departures: number;
}

export class EndedStops {
  private readonly db: DatabaseSync;
  private readonly inCell;

  private constructor(db: DatabaseSync) {
    this.db = db;
    this.inCell = this.db.prepare(
      `SELECT s.lat, s.lon, s.departures, s.kinds, e.id, e.day, e.at FROM stops s
        JOIN ends e ON e.id = s.ended WHERE s.cell = ?`,
    );
  }

  /** None for a timetable from before transit-ended.py. */
  static load(path: string): EndedStops | undefined {
    if (!existsSync(path)) return;
    return new EndedStops(new DatabaseSync(path, { readOnly: true }));
  }

  /** Each file's stops near `at` that end before `until`, the file with most departures first. */
  private around(at: LatLon, radiusM: number, until: number, kinds = ~0): Ended[] {
    const lat = radiusM / 111_000;
    const lon = lat / Math.max(0.01, Math.cos((at.lat * Math.PI) / 180));
    const cells = new Set<number>();
    for (const y of [at.lat - lat, at.lat, at.lat + lat])
      for (const x of [at.lon - lon, at.lon, at.lon + lon]) cells.add(cellOf(y, x));
    const files = new Map<number, Ended>();
    for (const cell of cells) {
      for (const r of this.inCell.all(cell)) {
        const [id, ends] = [Number(r.id), Number(r.at) * 1000];
        if (ends > until || !(Number(r.kinds) & kinds)) continue;
        if (distanceM(at, { lat: Number(r.lat), lon: Number(r.lon) }) > radiusM) continue;
        const file = files.get(id) ?? { day: String(r.day), at: ends, departures: 0 };
        file.departures += Number(r.departures);
        files.set(id, file);
      }
    }
    return [...files.values()].sort((a, b) => b.departures - a.departures);
  }

  /** For a board of `rows`. */
  board(query: URLSearchParams, rows: StopTime[], now = Date.now()): NoTimetable | undefined {
    const [lat, lon, ...more] = (query.get("center") ?? "").split(",").map(Number);
    const time = query.has("time") ? Date.parse(query.get("time") ?? "") : now;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || more.length || !Number.isFinite(time))
      return;
    const radius = Math.min(Number(query.get("radius")) || BOARD_M, NEAR_M);
    const at = { lat: Number(lat), lon: Number(lon) };
    const [file] = this.around(at, radius, time + DAY_MS, kindsOf(query.get("mode")));
    if (!file) return;
    const times = rows.map(({ place: p }) =>
      Date.parse(p.scheduledDeparture ?? p.scheduledArrival ?? ""),
    );
    if (file.at > time)
      // The last evening: the board ends where the timetable does
      return times.some((t) => t >= file.at) ? undefined : { from: file.day };
    const others = times.filter((t) => t < time + DAY_MS).length;
    if (!others) return { from: file.day };
    if (file.departures < Math.min(others, FIRST_ROWS) * TRIFLE) return;
    return { from: file.day, partly: true };
  }

  /** For a trip between two places: at its start or its destination. */
  trip(ends: Array<LatLon | undefined>, when: string | null): NoTimetable | undefined {
    const time = when ? Date.parse(when) : Date.now();
    if (!Number.isFinite(time)) return;
    const days = ends.flatMap((at) => {
      const files = at ? this.around(at, NEAR_M, time) : [];
      const departures = files.reduce((sum, f) => sum + f.departures, 0);
      return files[0] && departures >= NEAR_DEPARTURES ? files[0].day : [];
    });
    const [from] = days.sort();
    return from ? { from } : undefined;
  }
}
