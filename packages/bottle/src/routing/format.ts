import type { Position } from "@openwebmap/shared";
import { lonLat, type Restriction } from "../world/roads.ts";
import { placeOn } from "../world/router.ts";
import type { Change, Direction, Ms, Place, RoadMap, Trip, World } from "./truth.ts";

/** One line of questions.jsonl, close to `Check` of apps/truth. */
export interface RoutingQuestion {
  id: string;
  kind: string;
  at: string;
  place: { country: "XX"; lon: number; lat: number };
  question: {
    from: End;
    to: End;
    now: string;
    leaves: string;
    mode: "car";
    /** Roads the driver won't take. */
    exclude: Array<"ferry" | "toll">;
    /** What isn't in the OSM data: closed (0 km/h) and slow parts of ways. */
    changes: WrittenChange[];
  };
  truth: {
    value: Answer;
    /** Why there is no route. */
    reason?: Reason;
    source: "bottle";
    method: "by-definition";
    heldOut: true;
  };
  /** What must not be used, whatever the speeds. Only what this question is about. */
  forbidden: Forbidden[];
  /** What the answer would be if … : a router that gives it has missed the point. */
  otherwise: { if: string; value: Answer };
  /** Another way takes hardly longer (`margin`): a mistake is only what is forbidden. */
  close?: true;
  note?: string;
}
export interface Reason {
  /** The end that is cut off. */
  end: "from" | "to";
  why: "closed" | "an island" | "a one-way road without an exit";
  /** The closures that do it: without any one of them there is a route. */
  closures?: WrittenChange[];
}
interface End {
  lon: number;
  lat: number;
  /** The way it is on, and where on it: a share of its length. */
  way: number;
  share: number;
}
export type WrittenChange = Omit<Change, "since" | "until"> & { since: string; until: string };
export type Answer = "no route" | { seconds: number; metres: number; ways: WayUsed[] };
export interface WayUsed {
  way: number;
  direction: Direction;
  /** Shares of the way, in the order of its nodes. */
  from: number;
  to: number;
  metres: number;
  /** What the truth assumes without a jam. */
  kph: number;
  seconds: number;
}
export type Forbidden =
  | { way: number; direction: Direction }
  /** Over way `from` and `via` (a node's OSM id, or ways) onto way `to`. */
  | { from: number; via: { node: number } | { ways: number[] }; to: number }
  /** Not to be driven onto from `since` to `until`. */
  | WrittenChange;

/** A question before its answer. */
export interface Draft {
  kind: string;
  from: Place;
  to: Place;
  now: Ms;
  leaves: Ms;
  exclude?: Array<"ferry" | "toll">;
  changes?: Change[];
  forbidden?: Forbidden[];
  /** The restriction it is about. */
  restriction?: Restriction;
  /** Only if there is no route. */
  reason?: Omit<Reason, "closures">;
  otherwise: { if: string; world?: Partial<World>; from?: Place; to?: Place };
  note?: string;
}

export type Answered = Omit<Draft, "reason"> & {
  truth?: Trip;
  other?: Trip;
  close: boolean;
  reason?: Reason;
};

export function written(id: string, question: Answered, map: RoadMap): RoutingQuestion {
  const { kind, from, to, now, leaves, exclude = [], changes = [], forbidden = [] } = question;
  const { truth, other, otherwise, note, reason } = question;
  const end = (place: Place): End => {
    const [lon, lat] = placeAt(place);
    const [begins, ends] = map.shares.get(place.edge) as [number, number];
    const share = round(begins + (ends - begins) * place.along, 4);
    return { lon, lat, way: place.edge.way.id, share };
  };
  const at = new Date(now).toISOString();
  const [lon, lat] = placeAt(from);
  return {
    id,
    kind,
    at,
    place: { country: "XX", lon, lat },
    question: {
      from: end(from),
      to: end(to),
      now: at,
      leaves: new Date(leaves).toISOString(),
      mode: "car",
      exclude,
      changes: changes.map(writtenChange),
    },
    truth: {
      value: answerOf(truth, map),
      ...(reason && { reason }),
      source: "bottle",
      method: "by-definition",
      heldOut: true,
    },
    forbidden,
    otherwise: { if: otherwise.if, value: answerOf(other, map) },
    ...(question.close && { close: true }),
    ...(note && { note }),
  };
}

function answerOf(trip: Trip | undefined, map: RoadMap): Answer {
  if (!trip) return "no route";
  const ways: WayUsed[] = [];
  for (const { edge, from, to, starts, ends } of trip.legs) {
    const [begins, ends_] = map.shares.get(edge) as [number, number];
    const share = (x: number) => begins + (ends_ - begins) * x;
    const direction = edge.forward ? "forward" : "backward";
    const [length, seconds] = [(to - from) * edge.lengthM, (ends - starts) / 1000];
    const last = ways.at(-1);
    if (last?.way === edge.way.id && last.direction === direction) {
      last.from = Math.min(last.from, share(to));
      last.to = Math.max(last.to, share(to));
      last.metres += length;
      last.seconds += seconds;
      continue;
    }
    ways.push({
      way: edge.way.id,
      direction,
      from: Math.min(share(from), share(to)),
      to: Math.max(share(from), share(to)),
      metres: length,
      kph: map.kph.get(edge.way) as number,
      seconds,
    });
  }
  return {
    seconds: round(trip.seconds, 1),
    metres: round(
      ways.reduce((sum, w) => sum + w.metres, 0),
      1,
    ),
    ways: ways.map((w) => ({
      ...w,
      from: round(w.from, 4),
      to: round(w.to, 4),
      metres: round(w.metres, 1),
      kph: round(w.kph, 2),
      seconds: round(w.seconds, 1),
    })),
  };
}

export const writtenChange = (c: Change): WrittenChange => ({
  ...c,
  since: new Date(c.since).toISOString(),
  until: new Date(c.until).toISOString(),
});
export const round = (x: number, digits: number) => Math.round(x * 10 ** digits) / 10 ** digits;
export const placeAt = ({ edge, along }: Place): Position => lonLat(placeOn(edge.shape, along));
