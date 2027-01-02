import { decodePolyline } from "@openwebmap/shared/polyline";
import type { Core, Kept } from "../engine/core.ts";
import { type Reader, Writer } from "../engine/wire.ts";
import type { LngLat, Snap } from "../lib/geo.ts";

/** What of a route the rules look at. */
export interface DriveRoute {
  id: string;
  shape: LngLat[];
  maneuvers: Array<{
    beginShapeIndex: number;
    stop?: number;
    lengthM: number;
    timeS: number;
    /** What is said well before it. */
    verbalAlert?: string;
  }>;
  timeS: number;
}

export interface DriveFix {
  lngLat: LngLat;
  speedMps?: number;
  accuracyM?: number;
  /** The device's direction of travel. */
  bearingDeg?: number;
}

export interface DriveReport {
  id: string;
  kind: string;
  blocking: boolean;
  rampOnly?: boolean;
  ferry?: boolean;
  advisory?: boolean;
  endsAt?: string;
  geometry: { type: "Point"; coordinates: LngLat } | { type: "LineString"; coordinates: LngLat[] };
  /** The closed roads themselves, where they are known (encoded). */
  closedRoads?: string[];
}

/** `ready`: there is a voice; without one what is due stays due. */
export interface Speech {
  mode: "full" | "alerts" | "muted";
  ready: boolean;
  speaking: boolean;
  /** The time (ms). */
  now: number;
}

/** What to do now. `index`: the maneuver, the report in the list, the stop (1: the first). */
export type DriveEvent =
  | { kind: "early" | "turn" | "report" | "road-closed"; index: number; metres: number }
  | { kind: "stop"; index: number }
  | { kind: "lost"; why: "off-route" | "wrong-way" | "to-trip" }
  | { kind: "arrived" | "back" | "rejoin-track" };

export interface DriveAnswer {
  /** How many of the stops are behind. */
  reached: number;
  /** How many after them the route has behind it, though the car may not have been there. */
  held: number;
  /** How many after them are ahead, though the car may have been there without a position. */
  maybe: number;
  /** Where along the route the car was last for sure: not where out and back look the same. */
  lastM?: number;
  progress?: {
    snap: Snap;
    /** The maneuver coming up; -1 behind the last one. */
    nextIndex: number;
    distanceToNext: number;
    remainingM: number;
    remainingS: number;
    /** Of the route at the position. */
    bearing: number;
    /** The nearest report to show: its place in the list. */
    ahead?: { report: number; aheadM: number };
  };
  events: DriveEvent[];
}

export type Verdict =
  | { kind: "keep" | "ask-soon" | "round-closure" | "round-closed-road" }
  | { kind: "faster"; savingS: number };

const voices = { full: 1, alerts: 2, muted: 3 };
const lost = ["off-route", "wrong-way", "to-trip"] as const;

/**
 * A trip being driven, in the shared code: engine/crates/owm-core/src/nav/drive.rs has the rules and
 * the reasons for them, and `ask` there reads what is written here.
 */
export class Drive {
  private readonly kept: Kept;

  /** `waypoints`: of the trip the route is for; `fromHere`: planned from where the car is. */
  constructor(
    core: Core,
    route: DriveRoute,
    waypoints: Array<LngLat | undefined>,
    fromHere: boolean,
  ) {
    const w = new Writer();
    w.u8(fromHere ? 1 : 0);
    writeRoute(w, route, waypoints);
    this.kept = core.keep("drive", w.bytes());
  }

  drop() {
    this.kept.drop();
  }

  private ask(op: number, speech: Speech | undefined, write: (w: Writer) => void): Reader {
    const w = new Writer();
    w.u8(op);
    if (speech) {
      w.u8((speech.ready ? voices[speech.mode] : 0) + (speech.speaking ? 4 : 0));
      w.f64(speech.now);
    }
    write(w);
    return this.kept.ask(w.bytes());
  }

  /** `asking`: a new route is asked for, or the asking failed. */
  moved(fix: DriveFix, asking: boolean, speech: Speech): DriveAnswer {
    return answer(
      this.ask(0, speech, (w) => {
        w.u8(asking ? 1 : 0);
        w.point(fix.lngLat);
        for (const value of [fix.accuracyM, fix.speedMps, fix.bearingDeg])
          w.f64(value ?? Number.NaN);
      }),
    );
  }

  /** There is a voice now, or it has another mode. */
  voice(speech: Speech): DriveAnswer {
    return answer(this.ask(1, speech, () => {}));
  }

  reports(reports: DriveReport[], speech: Speech): DriveAnswer {
    return answer(
      this.ask(2, speech, (w) =>
        w.list(reports, (report) => {
          const { id, geometry, closedRoads } = report;
          w.text(id);
          const inPart = report.rampOnly || report.ferry || report.advisory;
          w.u8(
            (report.blocking ? 1 : 0) +
              (geometry.type === "Point" ? 4 : 0) +
              (report.kind === "closure" ? 8 : 0) +
              (inPart ? 16 : 0),
          );
          w.f64(report.endsAt ? Date.parse(report.endsAt) : Number.NaN);
          w.list(geometry.type === "Point" ? [geometry.coordinates] : geometry.coordinates, (p) =>
            w.point(p),
          );
          w.list(closedRoads ?? [], (road) => w.list(decodePolyline(road, 6), (p) => w.point(p)));
        }),
      ),
    );
  }

  /** Another route. `fromHere`: asked from where the car is, not the planned trip's. */
  route(
    route: DriveRoute,
    waypoints: Array<LngLat | undefined>,
    fromHere: boolean,
    speech: Speech,
  ): DriveAnswer {
    return answer(
      this.ask(3, speech, (w) => {
        w.u8(fromHere ? 1 : 0);
        writeRoute(w, route, waypoints);
      }),
    );
  }

  /** Now and then: whether to ask the router for another way, and why. */
  wantsOther(): "no" | "faster" | "closure" {
    return (
      (["no", "faster", "closure"] as const)[this.ask(4, undefined, (w) => w.u8(0)).u8()] ?? "no"
    );
  }

  /** Whether to switch to the way that was asked for. */
  judge(found: {
    shape: LngLat[];
    /** Not over a road closed at this hour or through a closure. */
    usable: boolean;
    timeS: number | undefined;
    /** Left on the current route with the traffic of now. */
    remainingS: number | undefined;
    /** How much slower than the fastest route the driver's own choice was. */
    chosenGapS: number;
    /** The driver chose another than the fastest. */
    choseOther: boolean;
  }): Verdict {
    const r = this.ask(5, undefined, (w) => {
      w.f64(found.timeS ?? Number.NaN);
      w.f64(found.remainingS ?? Number.NaN);
      w.f64(found.chosenGapS);
      w.u8(found.choseOther ? 0 : 1);
      w.u8(found.usable ? 1 : 0);
      w.list(found.shape, (p) => w.point(p));
    });
    const kinds = ["keep", "ask-soon", "round-closure", "faster", "round-closed-road"] as const;
    const kind = kinds[r.u8()] ?? "keep";
    return kind === "faster" ? { kind, savingS: r.f64() } : { kind };
  }

  /**
   * The driver says whether the car was at the next stop, one held or maybe visited. `another`: a
   * new route is needed from here.
   */
  answered(visited: boolean, asking: boolean): DriveAnswer & { another: boolean } {
    const r = this.ask(7, undefined, (w) => {
      w.u8(visited ? 1 : 0);
      w.u8(asking ? 1 : 0);
    });
    const another = r.u8() === 1;
    return { ...answer(r), another };
  }

  /** Where along the route each stop on the way is. */
  stops(): Array<number | undefined> {
    const r = this.ask(6, undefined, () => {});
    return r.list(() => r.f64()).map((m) => (Number.isNaN(m) ? undefined : m));
  }
}

function writeRoute(w: Writer, route: DriveRoute, waypoints: Array<LngLat | undefined>) {
  w.f64(route.timeS);
  w.list(route.shape, (p) => w.point(p));
  w.list(route.maneuvers, (m) => {
    w.i32(m.beginShapeIndex);
    w.i32(m.stop ?? 0);
    w.f64(m.lengthM);
    w.f64(m.timeS);
    w.u8(m.verbalAlert ? 1 : 0);
  });
  w.list(waypoints, (p) => w.point(p ?? [Number.NaN, Number.NaN]));
  w.u8(route.id === "track" ? 1 : 0);
}

function answer(r: Reader): DriveAnswer {
  const [reached, held, maybe] = [r.i32(), r.i32(), r.i32()];
  const lastM = r.f64();
  const progress = r.u8() ? progressOf(r) : undefined;
  return {
    reached,
    held,
    maybe,
    ...(Number.isNaN(lastM) ? {} : { lastM }),
    ...(progress ? { progress } : {}),
    events: r.list(() => event(r)),
  };
}

function progressOf(r: Reader): NonNullable<DriveAnswer["progress"]> {
  const index = r.i32();
  const nextIndex = r.i32();
  const point: LngLat = [r.f64(), r.f64()];
  const snap = { index, point, distanceM: r.f64(), alongM: r.f64() };
  const [distanceToNext, remainingM, remainingS, bearing] = [r.f64(), r.f64(), r.f64(), r.f64()];
  const [report, aheadM] = [r.i32(), r.f64()];
  return {
    snap,
    nextIndex,
    distanceToNext,
    remainingM,
    remainingS,
    bearing,
    ...(report >= 0 ? { ahead: { report, aheadM } } : {}),
  };
}

function event(r: Reader): DriveEvent {
  const kinds = [
    "early",
    "turn",
    "report",
    "stop",
    "arrived",
    "lost",
    "back",
    "road-closed",
    "rejoin-track",
  ] as const;
  const kind = kinds[r.u8()] ?? "back";
  const [index, metres] = [r.i32(), r.f64()];
  if (kind === "lost") return { kind, why: lost[index] ?? "off-route" };
  if (kind === "stop") return { kind, index };
  return kind === "arrived" || kind === "back" || kind === "rejoin-track"
    ? { kind }
    : { kind, index, metres };
}
