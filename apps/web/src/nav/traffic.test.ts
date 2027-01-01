import type { TrafficEvent } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  avoidsClosures,
  canStillFollow,
  closuresAhead,
  eventsAhead,
  isClosedRoad,
  minSavingS,
  overlapShare,
  positionEvents,
  recordsOf,
  reportToSay,
  shownAhead,
  worthSwitching,
} from "./traffic.ts";

// a straight road east along 50.9° N, ~70 m per 0.001°
const road: LngLat[] = Array.from({ length: 201 }, (_, i) => [6.9 + i * 0.001, 50.9]);
const detour: LngLat[] = [
  [6.9, 50.9],
  [6.9, 50.92],
  [7.1, 50.92],
  [7.1, 50.9],
];

function event(id: string, from: number, to: number): TrafficEvent {
  return {
    id,
    source: "autobahn",
    kind: "jam",
    title: "A4 – Stau",
    description: [],
    active: true,
    blocking: false,
    geometry: { type: "LineString", coordinates: [road[from] as LngLat, road[to] as LngLat] },
    updatedAt: "2026-11-27T12:00:00Z",
  };
}

describe("eventsAhead", () => {
  it("lists reports ahead, nearest first, and drops those behind", () => {
    const along = 50 * 70.2; // at point 50
    const positioned = positionEvents(
      [event("far", 150, 160), event("near", 80, 90), event("behind", 10, 20)],
      road,
    );
    const out = eventsAhead(positioned, along);
    expect(out.map((e) => e.event.id)).toEqual(["near", "far"]);
    expect(out[0]?.aheadM).toBeGreaterThan(2000);
    expect(out[0]?.aheadM).toBeLessThan(2200);
  });

  it("keeps a report we are in at 0 m", () => {
    const out = eventsAhead(positionEvents([event("in", 40, 60)], road), 50 * 70.2);
    expect(out[0]?.aheadM).toBe(0);
  });

  it("starts at the first point within 40 m and ignores an end off the route", () => {
    const partial = event("partial", 40, 60);
    partial.geometry = {
      type: "LineString",
      coordinates: [
        [6.94, 50.90037],
        [6.95, 50.90035],
        [6.96, 50.90037],
      ],
    };
    const positioned = positionEvents([partial], road);
    const [report] = eventsAhead(positioned, 0);
    expect(report?.aheadM).toBeCloseTo(50 * 70.2, -2);
    expect(eventsAhead(positioned, 55 * 70.2)).toEqual([]);
  });

  it("measures to the closed road, however far off and whichever way the line is drawn", () => {
    const closed = road.slice(80, 91);
    const closedRoads = [closed.toReversed(), closed].map((r) => encodePolyline(r, 6));
    const drawn = [road[90], road[80]].map((p) => [p?.[0], 50.901] as LngLat);
    const geometry = { type: "LineString" as const, coordinates: drawn };
    const report = { ...event("two-way", 90, 80), geometry, closedRoads };
    const positioned = positionEvents([report], road);
    expect(eventsAhead(positioned, 50 * 70.2)[0]?.aheadM).toBeCloseTo(30 * 70.2, -2);
    // in it, and past it
    expect(eventsAhead(positioned, 85 * 70.2)[0]?.aheadM).toBe(0);
    expect(eventsAhead(positioned, 95 * 70.2)).toEqual([]);
    // there and back on one road, and only the way back is closed
    const back = positionEvents(
      [{ ...report, closedRoads: closedRoads.slice(0, 1) }],
      [...road.slice(0, 121), ...road.slice(0, 120).toReversed()],
    );
    expect(back).toHaveLength(1);
    expect(eventsAhead(back, 0)[0]?.aheadM).toBeCloseTo(150 * 70.2, -2);
  });
});

describe("avoidsClosures", () => {
  // closed: 2 points (~140 m) in the middle of the 14 km road
  const closure = event("bridge", 100, 102);
  const around: LngLat[] = [
    ...road.slice(0, 99),
    [6.999, 50.901],
    [7.003, 50.901],
    ...road.slice(104),
  ];

  it("takes a way round a short closure on a long route, not one through it", () => {
    // the way round shares nearly all of the road
    expect(overlapShare(around, road)).toBeGreaterThan(0.9);
    expect(avoidsClosures([closure], around, road)).toBe(true);
    expect(avoidsClosures([closure], road, road)).toBe(false);
    // the closure on the other carriageway (drawn the other way) doesn't count
    const opposite = {
      ...closure,
      geometry: {
        type: "LineString" as const,
        coordinates: [road[102] as LngLat, road[100] as LngLat],
      },
    };
    expect(avoidsClosures([opposite], road, road)).toBe(true);
    // unless our direction is closed too
    const both = [road.slice(100, 103), road.slice(100, 103).toReversed()];
    const closedRoads = both.map((r) => encodePolyline(r, 6));
    expect(avoidsClosures([{ ...opposite, closedRoads }], road, road)).toBe(false);
  });

  it("lets the router tell an open bridge on our road from one beside it", () => {
    // reported 15 m from our road at its point 101: our road's other carriageway (Leimuiden)
    // or another road (the N7 by the Euvelgunnerbrug) — the same distance
    const bridge = {
      ...event("bridge", 0, 0),
      blocking: true,
      geometry: { type: "Point" as const, coordinates: [7.001, 50.90013] as LngLat },
    };
    // our carriageway is closed: the router goes round, and that counts
    expect(avoidsClosures([bridge], around, road)).toBe(true);
    // another road's bridge: the router keeps our road, nothing to switch to
    expect(avoidsClosures([bridge], road, road)).toBe(false);
    // on an alternative the driver chose, an uncertain bridge doesn't make the switch
    expect(avoidsClosures([bridge], around, road, false)).toBe(false);
  });

  it("doesn't let a bridge beside the road stop the way round a real closure", () => {
    // a closure on our road at point 101, and another road's bridge 15 m beside point 150
    // that the way round passes by too
    const beside = {
      ...event("n7", 0, 0),
      blocking: true,
      geometry: { type: "Point" as const, coordinates: [7.05, 50.90013] as LngLat },
    };
    expect(avoidsClosures([closure, beside], around, road)).toBe(true);
    expect(avoidsClosures([closure, beside], road, road)).toBe(false);
  });
});

describe("closuresAhead and shownAhead", () => {
  it("leaves out closures we are in, and shows open bridges only on the road", () => {
    const along = 50 * 70.2;
    const inIt = { ...event("in", 40, 60), blocking: true };
    const later = { ...event("later", 80, 90), blocking: true };
    // a bridge 25 m beside the road, and one on it
    const beside = {
      ...event("beside", 0, 0),
      blocking: true,
      geometry: { type: "Point" as const, coordinates: [6.99, 50.90023] as LngLat },
    };
    const onIt = {
      ...beside,
      id: "on",
      geometry: { type: "Point" as const, coordinates: [6.99, 50.9] as LngLat },
    };
    const ahead = eventsAhead(positionEvents([inIt, later, beside, onIt], road), along);
    // both bridges are checked for a way round (the router decides), the closure we're in isn't
    expect(
      closuresAhead(ahead)
        .map((e) => e.id)
        .sort(),
    ).toEqual(["beside", "later", "on"]);
    // the one 25 m away isn't shown or announced
    expect(
      shownAhead(ahead, road)
        .map((a) => a.event.id)
        .sort(),
    ).toEqual(["in", "later", "on"]);
  });
});

describe("canStillFollow", () => {
  // leaves the road to the north at its 10th point (~700 m from the start)
  const turnsOff: LngLat[] = [...road.slice(0, 11), [6.91, 50.91], [7.1, 50.91]];
  // a ramp: leaves at the 10th point and then runs 30 m beside the road
  const ramp: LngLat[] = [
    ...road.slice(0, 11),
    ...Array.from({ length: 20 }, (_, i): LngLat => [6.911 + i * 0.001, 50.90027]),
  ];

  it("holds while the turn-off is further ahead than the lead", () => {
    // 350 m into the road, the turn-off 350 m ahead
    expect(canStillFollow(turnsOff, road, road[5] as LngLat, 200)).toBe(true);
    // the same way from where the car is now (the usual case: the answer starts there)
    expect(canStillFollow(turnsOff.slice(5), road, road[5] as LngLat, 200)).toBe(true);
  });

  it("fails when the turn-off is closer than the lead, or behind the car", () => {
    expect(canStillFollow(turnsOff, road, road[5] as LngLat, 400)).toBe(false);
    expect(canStillFollow(turnsOff, road, road[9] as LngLat, 100)).toBe(false);
    // past the turn-off: the car is not on the other way at all
    expect(canStillFollow(turnsOff, road, road[14] as LngLat, 100)).toBe(false);
  });

  it("is not fooled by a ramp that stays close to the road", () => {
    // 200 m past the exit the ramp is 30 m to the side: near, but not the car's road
    expect(canStillFollow(ramp, road, road[13] as LngLat, 100)).toBe(false);
    // well before the exit it can still be taken
    expect(canStillFollow(ramp, road, road[4] as LngLat, 200)).toBe(true);
  });

  it("is not fooled by a lane that runs 8 m beside the road", () => {
    // behind a barrier: its entrance is behind the car
    const lane: LngLat[] = road.map(([lon, lat]): LngLat => [lon, lat + 0.000072]);
    expect(canStillFollow(lane, road, road[10] as LngLat, 200)).toBe(false);
  });

  it("is not fooled by a way that starts back the way the car came", () => {
    // from the car at point 10 west along the same road for 350 m, then off it
    const back: LngLat[] = [...road.slice(5, 11).reverse(), [6.905, 50.91], [7.1, 50.91]];
    expect(canStillFollow(back, road, road[10] as LngLat, 200)).toBe(false);
  });

  it("sees a fork on a long straight piece without points in between", () => {
    // the driven road bends north-east for 800 m and comes back; the other way goes
    // straight on from the fork 20 m ahead of the car and meets it again
    const fork: LngLat = [6.91, 50.9];
    const meet: LngLat = [6.9214, 50.9];
    const bent: LngLat[] = [[6.9, 50.9], fork, [6.9157, 50.9015], meet, [6.95, 50.9]];
    const straight: LngLat[] = [[6.9, 50.9], fork, meet, [6.95, 50.9]];
    const car: LngLat = [6.9097, 50.9];
    expect(canStillFollow(straight, bent, car, 625)).toBe(false);
    // the same way far before the fork: nothing to miss within the lead
    expect(canStillFollow(straight, bent, [6.9, 50.9], 400)).toBe(true);
  });

  it("holds for the same road to the end, and for a way that ends within the lead", () => {
    expect(canStillFollow(road, road, road[100] as LngLat, 300)).toBe(true);
    expect(canStillFollow(road.slice(0, 12), road, road[10] as LngLat, 300)).toBe(true);
  });
});

describe("worthSwitching", () => {
  it("switches only to another way that saves enough", () => {
    expect(overlapShare(road, road)).toBe(1);
    expect(overlapShare(detour, road)).toBeLessThan(0.5);
    const base = { remainingS: 3600, remainingShape: road, chosenGapS: 0 };
    expect(minSavingS(3600)).toBe(360);
    // another way, 10 min faster
    expect(worthSwitching({ ...base, candidateTimeS: 3000, candidateShape: detour })).toBe(600);
    // another way, only 2 min faster
    expect(
      worthSwitching({ ...base, candidateTimeS: 3480, candidateShape: detour }),
    ).toBeUndefined();
    // the same road with lighter traffic: nothing to switch to
    expect(worthSwitching({ ...base, candidateTimeS: 3000, candidateShape: road })).toBeUndefined();
    // an alternative the driver chose that was 8 min slower: 10 min isn't enough
    expect(
      worthSwitching({ ...base, candidateTimeS: 3000, candidateShape: detour, chosenGapS: 480 }),
    ).toBeUndefined();
  });
});

describe("isClosedRoad and reportToSay", () => {
  const now = Date.parse("2026-12-28T12:00:00Z");
  const closed = (id: string, from: number, to: number, more: Partial<TrafficEvent> = {}) => ({
    ...event(id, from, to),
    kind: "closure" as const,
    blocking: true,
    closedRoads: ["the road, as the traffic service placed it"],
    ...more,
  });
  /** The ids said one after the other, standing at a point of the road (~70 m apart). */
  const said = (events: TrafficEvent[], at: number, announced = new Set<string>()) => {
    const ahead = eventsAhead(positionEvents(events, road), at * 70.2);
    const ids: string[] = [];
    for (let next = reportToSay(ahead, announced, now); next; ) {
      for (const id of recordsOf(next, ahead)) announced.add(id);
      ids.push(next.event.id);
      next = reportToSay(ahead, announced, now);
    }
    return ids;
  };

  it("calls only a whole closed carriageway a closed road", () => {
    expect(isClosedRoad(closed("a", 60, 70))).toBe(true);
    expect(isClosedRoad(closed("ramp", 60, 70, { rampOnly: true }))).toBe(false);
    expect(isClosedRoad(closed("ferry", 60, 70, { ferry: true }))).toBe(false);
    expect(isClosedRoad(closed("advisory", 60, 70, { advisory: true }))).toBe(false);
    // avoided where possible, or lanes only: the router doesn't close the road
    expect(isClosedRoad(closed("soft", 60, 70, { blocking: false, penalized: true }))).toBe(false);
    expect(isClosedRoad(closed("lanes", 60, 70, { blocking: false }))).toBe(false);
    // an open bridge, or a line nobody could place: maybe the road beside ours
    const { closedRoads: _, ...unplaced } = closed("unplaced", 60, 70);
    expect(isClosedRoad(unplaced)).toBe(false);
  });

  it("says a closure with two records once, whichever begins first", () => {
    expect(said([closed("a", 60, 70), closed("b", 61, 69)], 50)).toEqual(["a"]);
    // a later answer has only the other record
    const announced = new Set<string>();
    said([closed("a", 60, 70), closed("b", 61, 69)], 50, announced);
    expect(said([closed("b", 61, 69)], 51, announced)).toEqual([]);
    // the second record comes with a later answer, and begins 70 m before the first
    expect(said([closed("a", 60, 70), closed("b", 59, 69)], 50, new Set(["a"]))).toEqual([]);
    // the same for two records of a slip road
    const ramp = { rampOnly: true };
    expect(said([closed("a", 60, 63, ramp), closed("b", 61, 63, ramp)], 50)).toEqual(["a"]);
  });

  it("says the next closure once the first is passed", () => {
    const events = [closed("a", 60, 65), closed("b", 70, 75)];
    const announced = new Set<string>();
    expect(said(events, 50, announced)).toEqual(["a"]);
    expect(said(events, 62, announced)).toEqual([]);
    expect(said(events, 66, announced)).toEqual(["b"]);
  });

  it("still says a closed road after a closed slip road, and a jam before a closure", () => {
    const ramp = closed("ramp", 60, 61, { rampOnly: true });
    expect(said([ramp, closed("road", 61, 70)], 50)).toEqual(["ramp", "road"]);
    expect(said([event("jam", 55, 60), closed("road", 60, 70)], 50)).toEqual(["jam", "road"]);
  });

  it("leaves out a report whose time is over", () => {
    expect(said([closed("over", 60, 70, { endsAt: "2026-12-28T11:59:00Z" })], 50)).toEqual([]);
    expect(said([closed("on", 60, 70, { endsAt: "2026-12-28T12:01:00Z" })], 50)).toEqual(["on"]);
    // one that was announced and is over holds nothing back
    const over = closed("over", 60, 65, { endsAt: "2026-12-28T11:59:00Z" });
    expect(said([over, closed("on", 68, 75)], 50, new Set(["over"]))).toEqual(["on"]);
  });
});
