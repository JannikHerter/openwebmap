import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Position } from "@openwebmap/shared";
import { type AppRoute, openRouter } from "./drives/app.ts";
import { makeDrivingCountry } from "./drives/country.ts";
import { Gps } from "./drives/gps.ts";
import { KINDS, type Setting, type Trip } from "./drives/kinds.ts";
import { type Moment, move } from "./drives/move.ts";
import { between, NoDrive, type Piece, Roadbook } from "./drives/path.ts";
import { Kernel } from "./sim/kernel.ts";
import type { Random } from "./sim/random.ts";
import { buildGraph, metres, type Roads, spotOf } from "./world/roads.ts";
import { project } from "./world/router.ts";

/**
 * `node packages/bottle/src/drives.ts <seeds, e.g. 1-20> <folder>`: recorded drives through the
 * bottle's country, for comparing navigation code. The formats and what isn't realistic:
 * README.md, "Drives".
 */

export interface Drive {
  kind: string;
  /** File name: seed and kind. */
  name: string;
  /** JSON lines: the route, then positions and the router's answers for new routes. */
  lines: object[];
  roads: Roads;
}

const [SHORTEST_S, LONGEST_S] = [600, 1800];
/** From here on somebody has left a line: the apps ask from 50 m on. */
const LEFT_M = 30;
/** The apps count a stop as reached from here on. */
const REACHED_M = 40;
/** After leaving any line it might be following, an app gets an answer at most this late … */
const OFTEN_S = 5;
const OFTEN_FOR_S = 40;
/** … and off the first route at any time at most this late. */
const SELDOM_S = 15;

/** From this speed on (m/s) the Android app tells the router where one is heading, the web with #839. */
const HEADING_MPS = 3;

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
const rounded = ([lon, lat]: Position): Position => [round(lon, 6), round(lat, 6)];

export async function drive(seed: number): Promise<Drive> {
  const kinds = Object.keys(KINDS);
  const kind = kinds[(seed - 1) % kinds.length] as string;
  const kernel = new Kernel({ seed, start: 0 });
  const country = makeDrivingCountry(kernel.random, kind === "tunnel");
  const graph = buildGraph(country.roads, kernel.random.fork("graph"), 1);
  const router = await openRouter(graph, kernel);
  const random = kernel.random.fork("drive");
  const setting: Setting = { country, graph, roads: new Roadbook(graph), random, ask: router.ask };
  try {
    for (let draw = 0; draw < 5000; draw++) {
      try {
        const trip = await (KINDS[kind] as (s: Setting) => Promise<Trip>)(setting);
        inOnePiece(trip);
        const pace = random.between(0.88, 1.06);
        const moments = move(trip.path, trip.mode, pace);
        if (moments.length < SHORTEST_S || moments.length > LONGEST_S - 60) continue;
        const lines = await record(trip, moments, kind, random, router.ask);
        const name = `${String(seed).padStart(4, "0")}-${kind}.jsonl`;
        return { kind, name, lines, roads: country.roads };
      } catch (error) {
        if (!(error instanceof NoDrive)) throw error;
      }
    }
    throw new NoDrive(`seed ${seed}: no ${kind} in this country`);
  } finally {
    router.close();
  }
}

/** Nobody jumps, on the roads or along the route. */
function inOnePiece({ path }: Trip): void {
  path.pieces.slice(1).forEach((next, i) => {
    const before = path.pieces[i] as Piece;
    if (metres(spotOf(before.b), spotOf(next.a)) > 1) throw new NoDrive("a gap");
    if (before.on && next.on && Math.abs(before.on.to - next.on.from) > 0.5)
      throw new NoDrive("a jump along the route");
  });
}

/** What the phone of somebody on this trip gets, second by second. */
async function record(
  trip: Trip,
  moments: Moment[],
  kind: string,
  random: Random,
  ask: Setting["ask"],
): Promise<object[]> {
  const { path, waypoints, mode, myLocation } = trip;
  const lines: object[] = [{ route: written(trip.route), waypoints, myLocation }];
  const gps = new Gps(random.fork("gps"), mode, !["lights", "jam"].includes(kind));
  const parked = Array.from({ length: random.int(25, 60) }, () => moments.at(-1) as Moment);
  const offers = new Offers(trip.route);
  const end = spotOf(trip.route.shape.at(-1) as Position);
  let [index, begin, dark, last] = [0, 0, false, -1];
  for (const [second, { atM, speed }] of [...moments, ...parked].entries()) {
    while (index < path.pieces.length - 1 && atM > begin + (path.pieces[index] as Piece).lengthM)
      begin += (path.pieces[index++] as Piece).lengthM;
    const piece = path.pieces[index] as Piece;
    const share = Math.min(1, (atM - begin) / piece.lengthM);
    const at = between(piece.a, piece.b, share);
    // (parked at the destination it is on the route again, from whichever side it came)
    const there = atM >= path.lengthM && metres(spotOf(piece.b), end) < 1;
    const on =
      piece.on ?? (there ? { from: path.shown.lengthM, to: path.shown.lengthM } : undefined);
    const due = offers.due(second, at, !!on && on.to >= on.from);
    if (piece.tunnel) {
      dark = true;
      continue;
    }
    if (dark) gps.lost();
    dark = false;
    const fix = gps.next(at, speed, headingOf(piece));
    if (!fix) continue;
    const t = Math.max(last + 1, second * 1000 + random.int(0, 40));
    last = t;
    const truth = {
      at: rounded(at),
      onRoute: !!on,
      ...(on && { alongM: round(on.from + (on.to - on.from) * share, 1) }),
    };
    lines.push({ t, ...fix, truth });
    if (!due || fix.accuracy >= 50) continue;
    // as an app would ask: from where the phone is, with the stops that aren't reached yet
    const reached = path.visits.filter((m) => m <= atM + REACHED_M).length;
    const points = [fix.at, ...waypoints.slice(1 + reached)];
    // (what the phone says, as in the apps: a standing one knows no direction)
    const heading = (fix.speed ?? 0) >= HEADING_MPS ? fix.bearing : undefined;
    const route = await ask(points, mode, heading);
    if (!route) continue;
    offers.made(route, second, at);
    last = t + 400;
    lines.push({ t: last, route: written(route), waypoints: points, heading });
  }
  return lines;
}

function headingOf({ a, b }: Piece): number {
  const [p, q] = [spotOf(a), spotOf(b)];
  return (Math.atan2(q[0] - p[0], q[1] - p[1]) * 180) / Math.PI;
}

/** A route in the drives' format. */
const written = ({ shape, maneuvers, lengthM, timeS }: AppRoute) => ({
  shape,
  maneuvers: maneuvers.map(({ type, beginShapeIndex, endShapeIndex, lengthM, timeS, stop }) => ({
    type,
    beginShapeIndex,
    endShapeIndex,
    lengthM: round(lengthM, 3),
    timeS: round(timeS, 3),
    ...(stop !== undefined && { stop }),
  })),
  lengthM: round(lengthM, 3),
  timeS: round(timeS, 3),
});

/**
 * When an app could want a new route: after leaving the first one, or any of those it might have
 * got instead since (nobody knows here which one it follows).
 */
class Offers {
  private held: Array<{ line: ReturnType<typeof spotOf>[]; leftAt?: number }>;
  private last = Number.NEGATIVE_INFINITY;
  private lastAt: Position | undefined;

  constructor(first: AppRoute) {
    this.held = [{ line: first.shape.map(spotOf) }];
  }

  due(second: number, at: Position, follows: boolean): boolean {
    const spot = spotOf(at);
    const [first] = this.held;
    for (const route of this.held) {
      const near = project(route.line, spot).distanceM < LEFT_M && (route !== first || follows);
      if (near) route.leftAt = undefined;
      else route.leftAt ??= second;
    }
    const fresh = ({ leftAt }: { leftAt?: number }) =>
      leftAt !== undefined && second - leftAt < OFTEN_FOR_S;
    const often = this.held.some(fresh);
    // whoever followed one of the others has asked by now
    this.held = this.held.filter((r) => r === first || r.leftAt === undefined || fresh(r));
    const stands = this.lastAt && metres(spotOf(this.lastAt), spot) < 5;
    const wait = often && !stands ? OFTEN_S : SELDOM_S;
    return (often || first?.leftAt !== undefined) && second - this.last >= wait;
  }

  made(route: AppRoute, second: number, at: Position): void {
    this.held.push({ line: route.shape.map(spotOf) });
    this.last = second;
    this.lastAt = at;
  }
}

if (import.meta.main) {
  const [seeds, folder] = process.argv.slice(2);
  const range = /^(\d+)(?:-(\d+))?$/.exec(seeds ?? "");
  if (!range || !folder) throw new Error("drives.ts <seeds, e.g. 1-20> <folder>");
  mkdirSync(folder, { recursive: true });
  for (let seed = Number(range[1]); seed <= Number(range[2] ?? range[1]); seed++) {
    const made = await drive(seed).catch((error) => {
      if (error instanceof NoDrive) return console.log(error.message);
      throw error;
    });
    if (!made) continue;
    const { name, lines } = made;
    const text = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
    writeFileSync(join(folder, name), text);
    console.log(`${name}: ${lines.length} lines, ${Math.round(text.length / 1000)} kB`);
  }
}
