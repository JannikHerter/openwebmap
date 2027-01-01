import type { TrafficEvent } from "@openwebmap/shared";
import type { Datex3Record } from "../datex3.ts";
import type { Matcher } from "../matcher.ts";
import type { Stretch } from "../stretch.ts";
import type { TpegStretch } from "../tpeg.ts";
import { closedRoadsOf, type MatchResult, mostlyRamps } from "../valhalla.ts";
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

/** Whether a queue was reported on lately: the feeds forget to end some. */
export function freshJam(versionAt: string | undefined, now: number, maxMs: number): boolean {
  return now - Date.parse(versionAt ?? "") <= maxMs;
}

/** In a queue whose speed the feed doesn't give. */
export const QUEUE_KPH = 20;

/** Average speed over a section of `km` with a queue of `queueKm` in it, the rest at `freeKph`. */
export function speedWithQueue(km: number, queueKm: number, freeKph: number): number {
  const queued = Math.min(km, queueKm);
  return Math.round(km / (queued / QUEUE_KPH + (km - queued) / freeKph));
}

/** Nothing new in a whole country for this long: the publisher's file is frozen. */
const FROZEN_MS = 24 * 3600_000;

/**
 * Fails a poll whose newest record is old, so the last reports expire like those of a server
 * that doesn't answer, instead of keeping roads closed for as long as the file is served.
 */
export class FrozenCheck {
  private newest = Number.NEGATIVE_INFINITY;

  see(records: readonly Datex3Record[]): void {
    for (const r of records) {
      const at = Date.parse(r.versionAt ?? "");
      if (at > this.newest) this.newest = at;
    }
  }

  verify(now: number): void {
    if (now - this.newest > FROZEN_MS)
      throw new Error(
        Number.isFinite(this.newest)
          ? `nothing new in the feed since ${new Date(this.newest).toISOString()}`
          : "no dated records in the feed",
      );
  }
}

/** For all vehicles and at all hours, not only for lorries or by night. */
export const forEveryone = (r: Datex3Record) =>
  !r.vehicleLimits && !r.partTime && (!r.vehicles.length || r.vehicles.includes("anyVehicle"));

/** A closure without an end that nobody has touched for this long may have been forgotten. */
const FORGOTTEN_MS = 30 * 24 * 3600_000;

export const maybeForgotten = (r: Datex3Record, now: number) =>
  !r.endsAt && now - Date.parse(r.versionAt ?? "") > FORGOTTEN_MS;

/** The stretches a report covers, each in driving direction. */
export function directionsOf(s: TpegStretch): Stretch[] {
  const { from, to, via, road, compassDeg, lengthM } = s;
  const base = {
    ...(road ? { road } : {}),
    ...(lengthM !== undefined ? { lengthM } : {}),
  };
  if (s.both)
    return [
      { ...base, from, to, ...(via ? { via } : {}) },
      { ...base, from: to, to: from, ...(via ? { via: via.toReversed() } : {}) },
    ];
  return [
    {
      ...base,
      from,
      to,
      ...(via ? { via } : {}),
      ...(compassDeg !== undefined ? { compassDeg } : {}),
    },
  ];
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
    const directions = directionsOf(item.stretch);
    for (const stretch of directions) {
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
      // (one direction without the other would tell the apps that the other is open)
      if (first && matches.length === directions.length) {
        event.closedRoads = matches.flatMap((m) => closedRoadsOf(m, m.edges));
        if (mostlyRamps(matches.flatMap((m) => m.edges))) event.rampOnly = true;
      }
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
