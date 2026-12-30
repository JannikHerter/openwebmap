import { readFile } from "node:fs/promises";
import { distanceM, type LatLon, metresPerDegLon, projectOnSegment } from "./geo.ts";
import type { MotisStop } from "./motis.ts";
import type { Reach } from "./tree.ts";

/** An exit of a station, seen from one of its platforms. */
export interface Exit extends LatLon {
  label?: string;
  /** The publisher's seconds from the exit to the platform, and from the platform to the exit. */
  in?: number;
  out?: number;
}

/** scripts/data/transit-exits.py keys exits by the platform they can be reached from. */
export type StationExits = Map<string, Exit[]>;

export async function loadStationExits(file: string): Promise<StationExits> {
  const exits: StationExits = new Map();
  try {
    const data = JSON.parse(await readFile(file, "utf8"));
    for (const [platform, rows] of Object.entries(data)) {
      if (!Array.isArray(rows)) continue;
      const valid = rows.filter((e) => Number.isFinite(e?.lat) && Number.isFinite(e.lon));
      if (valid.length) exits.set(platform, valid);
    }
  } catch {
    // Older imports and feeds without pathways have no file.
  }
  return exits;
}

/** Buses stop in the street: a walk to them needs no exit, whatever the station has. */
const ON_STREET = new Set(["BUS", "COACH"]);

/** The seconds between an exit and the platform. Undefined: the publisher gives none. */
function insideOf(exit: Exit, stop: LatLon, leaving: boolean, walkSpeed: number) {
  const s = leaving ? exit.out : exit.in;
  // Some publishers count only the stairs: never quicker than the straight line.
  return s === undefined ? undefined : Math.max(s, distanceM(exit, stop) / walkSpeed);
}

/**
 * How much longer the way between `at` and the platform takes through the station's exits than the
 * straight line, for a way near the station whose time was found without them.
 */
export function extraInside(
  at: LatLon,
  stop: MotisStop,
  exits: StationExits | undefined,
  leaving: boolean,
  walkSpeed: number,
  /** How fast one gets from `at` to the exit. */
  speed = walkSpeed,
): number {
  if (stop.modes?.every((m) => ON_STREET.has(m))) return 0;
  let best = Number.POSITIVE_INFINITY;
  for (const exit of exits?.get(stop.stopId) ?? []) {
    const s = insideOf(exit, stop, leaving, walkSpeed);
    if (s !== undefined) best = Math.min(best, distanceM(at, exit) / speed + s);
  }
  return Number.isFinite(best) ? Math.max(0, best - distanceM(at, stop) / speed) : 0;
}

/** The way between a point and a platform through one of the station's exits. */
export interface ExitWay {
  exit: Exit;
  /** The exit's place among the walks. */
  reach: Reach;
  timeS: number;
  distM: number;
}

/**
 * The quickest way through an exit, with the publisher's time inside the station. "unknown": no
 * times for this platform. Undefined: none of its exits is among the walks.
 */
export function throughExit(
  place: (exit: Exit) => Reach | undefined,
  stop: MotisStop,
  exits: Exit[] | undefined,
  /** The way leads out of the station. */
  leaving: boolean,
  walkSpeed: number,
): ExitWay | "unknown" | undefined {
  if (!exits || stop.modes?.every((m) => ON_STREET.has(m))) return "unknown";
  let known = false;
  let best: ExitWay | undefined;
  for (const exit of exits) {
    const s = insideOf(exit, stop, leaving, walkSpeed);
    if (s === undefined) continue;
    known = true;
    const reach = place(exit);
    if (!reach) continue;
    const timeS = reach.timeS + s;
    if (!best || timeS < best.timeS)
      best = { exit, reach, timeS, distM: reach.distM + distanceM(exit, stop) };
  }
  return known ? best : "unknown";
}

/**
 * First exit close to the walk from the platform. Skip the straight connectors to the
 * timetable coordinate and the destination (tree.path). The line has no floor information:
 * this is a nearby exit, not a claim that the walk goes through it or is step-free.
 */
export function nearbyExit(
  exits: Exit[] | undefined,
  shape: Array<[number, number]>,
): string | undefined {
  if (!exits?.length) return undefined;
  for (let i = 2; i < shape.length - 1; i++) {
    const a = shape[i - 1];
    const b = shape[i];
    if (!a || !b) continue;
    const kx = metresPerDegLon(a[0]);
    let label: string | undefined;
    for (const e of exits) {
      if (projectOnSegment(e.lat, e.lon, a[0], a[1], b[0], b[1], kx).distM > 5) continue;
      if (!e.label) continue;
      if (label && label !== e.label) return undefined;
      label = e.label;
    }
    if (label) return label;
  }
  return undefined;
}
