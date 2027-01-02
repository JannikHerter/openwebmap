import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { TtlCache } from "./cache.ts";
import { distanceM } from "./geo.ts";
import type { MotisItinerary, MotisLeg } from "./motis.ts";
import { raceAbort } from "./plan.ts";
import type { Valhalla } from "./valhalla.ts";

/**
 * The walks between two stops while changing. MOTIS knows how long they take (from the
 * timetable's own transfers, or from Valhalla: scripts/data/transit-walks.py), but neither
 * the way (its leg is a straight line) nor that people would rather not walk.
 */

interface Way {
  timeS: number;
  distM: number;
  /** [lon, lat], from stop to stop. */
  shape: Array<[number, number]>;
}

/** Closer than this the straight line says as much, and streets may lead around a station. */
const MIN_M = 50;
/** A shorter walk costs hardly more minutes on foot than changing at the stop itself. */
const LONG_S = 6 * 60;
/** A way this much longer than MOTIS' time isn't the one meant (one through a station). */
const SLACK_S = 60;
/** MOTIS refuses a search window of 12 hours (plan_max_search_window_minutes). */
const MAX_WINDOW_MIN = 700;

/** After this a plan goes out with straight lines for the ways still missing. */
const FILL_MS = 2_000;

/** Ways between stops (public places, no one's start or destination), shared by all plans. */
const ways = new TtlCache<{ way: Way | undefined }>(2000, 10 * 60_000);

const isTransfer = (l: MotisLeg) =>
  l.mode === "WALK" &&
  !!l.from.stopId &&
  !!l.to.stopId &&
  l.from.stopId !== l.to.stopId &&
  !(l.from.parentId && l.from.parentId === l.to.parentId) &&
  distanceM(l.from, l.to) >= MIN_M;

/** Whether a trip has a long walk to another stop (not one through a large station). */
const walksFar = (it: MotisItinerary) =>
  it.legs.some((l) => isTransfer(l) && l.duration >= LONG_S && l.from.name !== l.to.name);

/** What the search and the rider look at, in minutes. */
const summary = (it: MotisItinerary) => ({
  it,
  key: `${it.startTime}|${it.legs.map((l) => l.tripId ?? "").join("|")}`,
  start: Date.parse(it.startTime) / 60_000,
  end: Date.parse(it.endTime) / 60_000,
  transfers: it.transfers,
  walk: it.legs.reduce((s, l) => s + (l.mode === "WALK" ? l.duration / 60 : 0), 0),
});
type Summary = ReturnType<typeof summary>;

/** The search drops `b` for `a`: it doesn't look at the walking. */
const covers = (a: Summary, b: Summary) =>
  a.start >= b.start && a.end <= b.end && a.transfers <= b.transfers;
/**
 * Whether `a` walks more than `times` as many minutes less than `b` as it takes longer
 * (leaves earlier, arrives later); a change more counts as 5 minutes.
 */
const spares = (a: Summary, b: Summary, times: number) =>
  b.walk - a.walk >
  times *
    (Math.max(0, b.start - a.start) +
      Math.max(0, a.end - b.end) +
      Math.max(0, a.transfers - b.transfers) * 5);

/**
 * The trips found with our walks between stops, put right by a `search` without them: a trip
 * that a longer walk pushed out for little comes back, and the one with the walk goes when it
 * clearly isn't worth it (20 minutes on foot to leave 3 minutes later). That search only looks
 * at the time around the trips with a long walk, if there are any: the full one would double
 * what a plan costs.
 */
export async function withoutPointlessWalks(
  trips: MotisItinerary[],
  query: URLSearchParams,
  /** The time asked for; an earlier or later page has none. */
  time: Date | undefined,
  search: (query: URLSearchParams) => Promise<{ itineraries: MotisItinerary[] }>,
  /** With "arrive by": a trip that leaves before it has gone (epoch ms). */
  since = 0,
): Promise<MotisItinerary[]> {
  const all = trips.map(summary);
  const far = all.filter((t) => walksFar(t.it));
  if (!far.length) return trips;
  const arriveBy = query.get("arriveBy") === "true";
  // what comes back must be a trip this page may show
  const asked = time && Math.floor(time.getTime() / 60_000);
  const from = arriveBy ? since / 60_000 : (asked ?? Math.min(...all.map((t) => t.start)));
  const until = arriveBy ? (asked ?? Math.max(...all.map((t) => t.end))) : Number.MAX_VALUE;
  // a nicer trip leaves earlier by fewer minutes than the walks are long
  const windows: Array<{ start: number; end: number }> = [];
  for (const t of [...far].sort((a, b) => a.start - b.start)) {
    const w = windows.at(-1);
    const start = Math.max(from, Math.min(t.start - t.walk, w?.start ?? t.start));
    if (w && t.start + 1 - start <= MAX_WINDOW_MIN) Object.assign(w, { start, end: t.start + 1 });
    else windows.push({ start: Math.max(from, t.start - t.walk), end: t.start + 1 });
  }
  const found = await Promise.all(
    windows.map(({ start, end }) => {
      const q = new URLSearchParams(query);
      q.delete("pageCursor");
      q.set("arriveBy", "false");
      q.set("time", new Date(start * 60_000).toISOString());
      q.set("searchWindow", String(Math.ceil(end - start) * 60));
      // (only this window, however few there are)
      q.set("numItineraries", "0");
      return search(q);
    }),
  );
  // (two windows may overlap by a walk)
  const plain = [
    ...new Map(found.flatMap((r) => r.itineraries.map(summary)).map((p) => [p.key, p])).values(),
  ].filter((p) => p.start >= from && p.end <= until);

  const kept = all.filter(
    (t) =>
      !far.includes(t) || plain.some((p) => p.key === t.key) || !plain.some((p) => spares(p, t, 2)),
  );
  const back = plain.filter(
    (p) =>
      // (not one that a later trip outside the window makes pointless)
      all.some((t) => covers(t, p) || (!kept.includes(t) && spares(p, t, 2))) &&
      !kept.some((t) => t.key === p.key || (covers(t, p) && !spares(p, t, 1))),
  );
  if (kept.length === all.length && !back.length) return trips;
  return [...kept, ...back].sort((a, b) => a.start - b.start || a.end - b.end).map((t) => t.it);
}

async function findWay(
  valhalla: Pick<Valhalla, "route">,
  { from, to }: MotisLeg,
  signal?: AbortSignal,
): Promise<Way | undefined> {
  const key = `${from.lat},${from.lon},${to.lat},${to.lon}`;
  const known = ways.get(key);
  if (known) return known.way;
  const r = await valhalla.route(from, to, "pedestrian", signal);
  const way = r && {
    timeS: r.timeS,
    distM: r.distM,
    shape: [[from.lon, from.lat], ...decodePolyline(r.shape, 6), [to.lon, to.lat]] as Way["shape"],
  };
  ways.set(key, { way });
  return way;
}

/** Gives the walks between stops of these trips their way and length. The times stay MOTIS'. */
export async function fillTransfers(
  valhalla: Pick<Valhalla, "route">,
  itineraries: MotisItinerary[],
  /** The trips left after weighing missed changes. */
  chosen?: Promise<MotisItinerary[]>,
  signal?: AbortSignal,
): Promise<MotisItinerary[]> {
  const limit = AbortSignal.timeout(FILL_MS);
  const asked = new Map<string, Promise<Way | undefined>>();
  const wayOf = (leg: MotisLeg) => {
    const key = `${leg.from.stopId}\u0000${leg.to.stopId}`;
    let v = asked.get(key);
    if (!v) {
      // (also bounds the wait for a turn at Valhalla. The way is kept for the next plan)
      v = raceAbort(findWay(valhalla, leg, signal), limit).catch((e) => {
        // the trip is right without it
        if (signal?.aborted) throw e;
        return undefined;
      });
      asked.set(key, v);
    }
    return v;
  };
  const fill = async (leg: MotisLeg): Promise<MotisLeg> => {
    const way = isTransfer(leg) ? await wayOf(leg) : undefined;
    if (!way || way.timeS > leg.duration + SLACK_S) return leg;
    return {
      ...leg,
      distance: Math.round(way.distM),
      legGeometry: {
        points: encodePolyline(way.shape, 6),
        precision: 6,
        length: way.shape.length,
      },
    };
  };
  // When the ways on after missed changes are already known, the choice is ready this turn.
  // Otherwise start routing in parallel, but only wait for the walks of trips that stay.
  let kept = itineraries;
  if (chosen) {
    const ahead = setImmediate(() => {
      for (const it of itineraries) {
        // A dropped trip has nobody to catch an abort.
        for (const leg of it.legs) if (isTransfer(leg)) wayOf(leg).catch(() => {});
      }
    });
    kept = await chosen.finally(() => clearImmediate(ahead));
  }
  return Promise.all(
    kept.map(async (it) => ({ ...it, legs: await Promise.all(it.legs.map(fill)) })),
  );
}
