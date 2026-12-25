import { decodePolyline } from "@openwebmap/shared/polyline";
import { MAX_PIN_NAME } from "../directions/pins.ts";
import { readStored, useStored, writeStored } from "../lib/storage.ts";
import { stateFromUrl } from "../lib/url.ts";
import { cleanName } from "../place/lists.ts";
import type { MotisItinerary, MotisLeg, MotisNotice, MotisPlace } from "./motis.ts";

/*
 * Saved connections: exactly these trains, "the one on Friday at 9:12". (A pinned route,
 * directions/pins.ts, always leaves now.) A connection is kept in the words of the transit
 * service's answers (keep.ts), so both apps read each other's backups with the parser they have
 * anyway. This part is in the page's first files: only what the list and imports need.
 * Android: core/api/Connections.kt.
 */

export interface SavedConnection {
  /** The user's own name for it. */
  name?: string;
  /** The trip it was found for (ends and options), as in a link, without a time. */
  query: string;
  /** As it was found, epoch ms. */
  found: MotisItinerary;
  foundAt: number;
  /** As it was last known to go, if that was asked since. */
  now?: MotisItinerary;
  nowAt?: number;
}

const KEY = "saved-connections";
const NONE: SavedConnection[] = [];

export const readConnections = (): SavedConnection[] => readStored(KEY, NONE);
export const useConnections = (): SavedConnection[] => useStored(KEY, NONE)[0];

/** False: the browser didn't store it, they are as before. */
export const changeConnections = (change: (all: SavedConnection[]) => SavedConnection[]): boolean =>
  writeStored(KEY, change(readConnections()));

/** What tells connections apart: the trains, and when one leaves. */
export const connectionKey = ({ found }: SavedConnection): string =>
  [Date.parse(found.startTime), ...found.legs.map((l) => l.tripId ?? "")].join("|");

export const latest = (c: SavedConnection): MotisItinerary => c.now ?? c.found;
/** A train may still be late, and nobody wants it out of sight on the last walk. */
const OVER_MS = 60 * 60_000;
export const isOver = (c: SavedConnection, now: number): boolean =>
  Date.parse(latest(c).endTime) + OVER_MS < now;

/** The next one first; those that are over at the end, the last one first. */
export function inOrder(all: SavedConnection[], now: number): SavedConnection[] {
  const start = (c: SavedConnection) => Date.parse(c.found.startTime);
  return [...all].sort(
    (a, b) =>
      Number(isOver(a, now)) - Number(isOver(b, now)) ||
      (isOver(a, now) ? start(b) - start(a) : start(a) - start(b)),
  );
}

export function renamedConnection(c: SavedConnection, name: string): SavedConnection {
  const { name: _, ...rest } = c;
  const clean = cleanName(name, MAX_PIN_NAME);
  return clean ? { ...rest, name: clean } : rest;
}

/** The connections with imported ones: one that is here already only takes a name it hasn't got. */
export function mergeConnections(
  all: SavedConnection[],
  imported: SavedConnection[],
): { connections: SavedConnection[]; changed: number } {
  const next = [...all];
  let changed = 0;
  for (const c of imported) {
    const at = next.findIndex((o) => connectionKey(o) === connectionKey(c));
    const own = next[at];
    if (!own) next.push(c);
    else if (!own.name && c.name) next[at] = renamedConnection(own, c.name);
    else continue;
    changed++;
  }
  return { connections: next, changed };
}

// ---- Reading a backup or transfer link ---------------------------------------------------

/** Longer than any trip across Europe, with every stop. */
const MAX_LEGS = 60;
const MAX_STOPS = 300;
const MAX_LINE = 20_000;

const isText = (v: unknown, max = 300) =>
  v === undefined || (typeof v === "string" && v.length <= max);
const isTime = (v: unknown) =>
  typeof v === "string" && isText(v, 40) && Number.isFinite(Date.parse(v));
const within = (v: unknown, max: number) => typeof v === "number" && Math.abs(v) <= max;
const isList = (v: unknown, max: number, ok: (x: never) => boolean) =>
  v === undefined || (Array.isArray(v) && v.length <= max && v.every((x) => ok(x as never)));

const isNotice = (n: MotisNotice | null) =>
  !!n &&
  !!n.title &&
  [n.title, n.text].every((v) => isText(v, 5000)) &&
  [n.from, n.until].every((v) => v === undefined || isTime(v));

const isPlace = (p: MotisPlace | null | undefined) =>
  !!p &&
  typeof p.name === "string" &&
  [p.name, p.stopId, p.parentId, p.track, p.scheduledTrack].every((v) => isText(v)) &&
  within(p.lat, 90) &&
  within(p.lon, 180) &&
  isList(p.notices, 20, isNotice);

function isLeg(l: MotisLeg | null): boolean {
  if (!l || !isPlace(l.from) || !isPlace(l.to) || typeof l.mode !== "string") return false;
  const { points, precision } = l.legGeometry ?? {};
  const { rental } = l;
  return (
    [l.startTime, l.endTime, l.scheduledStartTime, l.scheduledEndTime].every(isTime) &&
    within(l.duration, 1e7) &&
    (l.distance === undefined || within(l.distance, 1e8)) &&
    typeof points === "string" &&
    isText(points, MAX_LINE) &&
    precision === 5 &&
    decodePolyline(points, 5).every(([lon, lat]) => within(lon, 180) && within(lat, 90)) &&
    [
      l.mode,
      l.headsign,
      l.agencyName,
      l.tripId,
      l.tripShortName,
      l.displayName,
      l.nearbyExit,
    ].every((v) => isText(v)) &&
    [l.routeColor, l.routeTextColor].every((v) => isText(v, 10)) &&
    (rental === undefined || (!!rental && Object.values(rental).every((v) => isText(v, 1000)))) &&
    isList(l.intermediateStops, MAX_STOPS, isPlace) &&
    isList(l.notices, 20, isNotice)
  );
}

const isItinerary = (it: MotisItinerary | null | undefined): boolean =>
  !!it &&
  [it.startTime, it.endTime].every(isTime) &&
  within(it.duration, 1e7) &&
  within(it.transfers, 100) &&
  Array.isArray(it.legs) &&
  isList(it.legs, MAX_LEGS, isLeg) &&
  it.legs.some((l) => l.tripId);

/** The connections in a backup or transfer link (`toGeoJSON`). User input: anything else is left out. */
export function connectionsIn(text: string): SavedConnection[] {
  let all: unknown;
  try {
    all = (JSON.parse(text) as { connections?: unknown } | null)?.connections;
  } catch {
    return []; // a GPX or KML file
  }
  if (!Array.isArray(all)) return [];
  return (all as Array<SavedConnection | null>).flatMap((c) => {
    if (!c || typeof c.query !== "string" || c.query.length > 4000) return [];
    if (!isItinerary(c.found) || !within(c.foundAt, 1e14)) return [];
    const { view, waypoints } = stateFromUrl(c.query);
    if (view !== "directions" || !waypoints.at(-1)) return [];
    // (how it goes now is asked again: what another device knew says little)
    const { query, found, foundAt } = c;
    return [renamedConnection({ query, found, foundAt }, typeof c.name === "string" ? c.name : "")];
  });
}
