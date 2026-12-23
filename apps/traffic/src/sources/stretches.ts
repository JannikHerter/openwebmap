import type { TrafficEvent } from "@openwebmap/shared";
import type { Matcher } from "../matcher.ts";
import type { Stretch } from "../stretch.ts";
import type { TpegStretch } from "../tpeg.ts";
import type { MatchResult } from "../valhalla.ts";
import { PENALTY_SPEED_KPH } from "./ndw-closures.ts";
import {
  type EdgeSpeed,
  emptySnapshot,
  mapConcurrent,
  type SourceContext,
  type SourceSnapshot,
} from "./types.ts";

/**
 * Shared by the feeds that give a stretch of road by its two ends (`stretch.ts`): places each
 * report on the road, draws it there and closes or slows the edges of what affects routing.
 */
export interface StretchItem {
  /**
   * With a point as geometry: the straight line between the ends is no road, so an event is
   * drawn as a line only once its road is found. `blocking`, `penalized` and `routable` are set
   * here, from `closure`.
   */
  event: TrafficEvent;
  stretch?: TpegStretch;
  /** In force and closing the road: "hard" = impassable, "soft" = a heavy penalty. */
  closure?: "hard" | "soft";
  /** Same for one that isn't in force yet, for trips planned ahead. */
  closesLater?: boolean;
  /**
   * Not applied where the stretch is mostly motorway: a motorway closed for weeks is led over
   * the other carriageway or a temporary one, which the records don't say.
   */
  sparesMotorways?: boolean;
  /** Assumed speed in a reported queue. */
  jamKph?: number;
}

/** A queue nobody has reported on for this long is taken to be over: the feeds forget some. */
const JAM_MAX_MS = 4 * 3600_000;

export function freshJam(versionAt: string | undefined, now: number): boolean {
  return now - Date.parse(versionAt ?? "") <= JAM_MAX_MS;
}

/** The stretches a report covers, each in driving direction. */
export function directionsOf(s: TpegStretch): Stretch[] {
  const { from, to, road, compassDeg, lengthM } = s;
  const base = {
    ...(road ? { road } : {}),
    ...(lengthM !== undefined ? { lengthM } : {}),
  };
  if (s.both)
    return [
      { ...base, from, to },
      { ...base, from: to, to: from },
    ];
  return [{ ...base, from, to, ...(compassDeg !== undefined ? { compassDeg } : {}) }];
}

/** Whether more than half of the length is motorway. */
export function mostlyMotorway(matches: readonly MatchResult[]): boolean {
  let motorway = 0;
  let total = 0;
  for (const { edges } of matches)
    for (const e of edges) {
      total += e.lengthM;
      if (e.roadClass === "motorway") motorway += e.lengthM;
    }
  return motorway > total / 2;
}

const slower = (a: EdgeSpeed, b: EdgeSpeed) =>
  !!a.closed || (!b.closed && a.speedKph <= b.speedKph);

export async function applyStretches(
  items: readonly StretchItem[],
  ctx: Omit<SourceContext, "matcher"> & { matcher: Pick<Matcher, "place"> },
  sourceId: string,
): Promise<SourceSnapshot> {
  const snapshot = emptySnapshot();
  snapshot.itemCount = items.length;
  let errors = 0;

  const add = (match: MatchResult, speedOf: (kph: number) => EdgeSpeed) => {
    for (const edge of match.edges) {
      const speed = speedOf(edge.speedKph);
      const known = snapshot.edgeSpeeds.get(edge.id);
      if (!known || !slower(known, speed)) snapshot.edgeSpeeds.set(edge.id, speed);
    }
  };

  snapshot.events = await mapConcurrent(items, 4, async (item) => {
    const event = { ...item.event };
    if (!item.stretch) return event;
    const matches: MatchResult[] = [];
    let failed = false;
    for (const stretch of directionsOf(item.stretch)) {
      try {
        const match = await ctx.matcher.place(stretch);
        if (match) matches.push(match);
      } catch {
        errors++;
        failed = true;
      }
    }
    const first = matches[0];
    if (first) event.geometry = { type: "LineString", coordinates: first.shape };

    const spared = !!item.sparesMotorways && mostlyMotorway(matches);
    const origin = event.id;
    if ((item.closure || item.closesLater) && !spared) {
      event.blocking = item.closure === "hard";
      if (item.closure === "soft") event.penalized = true;
      if (first && item.closure !== "soft") event.routable = true;
    }
    const closes = item.closure && !spared;
    if (!closes && item.jamKph === undefined) return event;
    for (const match of matches)
      add(match, (kph) =>
        closes
          ? item.closure === "hard"
            ? { speedKph: 0, closed: true, origin }
            : { speedKph: PENALTY_SPEED_KPH, origin }
          : { speedKph: Math.min(item.jamKph as number, kph), freeFlowKph: kph, origin },
      );
    if (first) snapshot.matchedCount++;
    // (a request that failed is tried again next poll: that says nothing about the stretch)
    else if (!failed) snapshot.unmatched.push(event.id);
    return event;
  });
  if (errors) ctx.log(`${sourceId}: ${errors} map-matching requests failed`);
  return snapshot;
}
