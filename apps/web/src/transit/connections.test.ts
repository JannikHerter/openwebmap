import { expect, test } from "vitest";
import { toGeoJSON } from "../lib/exchange.ts";
import {
  connectionKey,
  connectionsIn,
  inOrder,
  mergeConnections,
  renamedConnection,
  type SavedConnection,
} from "./connections.ts";
import plans from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };
import { kept, keyOf, unkept } from "./keep.ts";
import { type MotisItinerary, parseItinerary, type TransitItinerary } from "./motis.ts";

/* The same tests as core/api/ConnectionsTest.kt. */

const trips = (plans.itineraries as unknown as MotisItinerary[]).map(parseItinerary);
const [first, second] = trips as [TransitItinerary, TransitItinerary];
const QUERY =
  "dir=6.9583%2C50.943%3B6.7942%2C51.2199&names=K%C3%B6ln%7CD%C3%BCsseldorf&mode=transit";
const saved = (trip: TransitItinerary, name?: string): SavedConnection => ({
  query: QUERY,
  found: kept(trip),
  foundAt: 1_795_000_000_000,
  ...(name ? { name } : {}),
});

test("a connection comes back as it was, its trains to be checked", () => {
  for (const trip of trips) {
    const back = unkept(JSON.parse(JSON.stringify(kept(trip))));
    expect(back.legs.map((l) => l.run)).toEqual(
      trip.legs.map((l) => l.run && { ...l.run, old: true }),
    );
    // (the line on the map is thinned out)
    const plain = (t: TransitItinerary) => ({
      ...t,
      id: "",
      recommended: undefined,
      legs: t.legs.map(({ run: _, shape: _shape, ifMissed: _way, ...l }) => l),
    });
    expect(plain(back)).toEqual(plain(trip));
    expect(keyOf(back)).toBe(connectionKey(saved(trip)));
  }
});

test("what was known last is kept: delays, platforms, cancelled and gone trains", () => {
  const [walk, ride, ...rest] = first.legs as [
    TransitItinerary["legs"][0],
    TransitItinerary["legs"][0],
  ];
  const now: TransitItinerary = {
    ...first,
    legs: [
      walk,
      {
        ...ride,
        start: ride.start + 180_000,
        realTime: true,
        departureDelayMin: 3,
        arrivalDelayMin: 0,
        cancelled: true,
        gone: true,
        from: { ...ride.from, track: "7", trackChanged: true, cancelled: true },
      },
      ...rest,
    ],
  };
  expect(unkept(kept(now)).legs[1]).toMatchObject({
    start: ride.start + 180_000,
    run: { start: ride.run?.start },
    departureDelayMin: 3,
    cancelled: true,
    gone: true,
    from: { track: "7", trackChanged: true, cancelled: true },
  });
});

test("a backup carries the connections with their names, not what was known of them since", () => {
  const all = [{ ...saved(first, "To Grandma"), now: kept(second), nowAt: 1 }, saved(second)];
  const file = toGeoJSON([], [], all);
  expect(connectionsIn(file)).toEqual([saved(first, "To Grandma"), saved(second)]);
  expect(connectionsIn(toGeoJSON([]))).toEqual([]);
  expect(connectionsIn("<gpx/>")).toEqual([]);
});

test("an import adds the new ones and names those without a name", () => {
  const mine = [saved(first), saved(second, "Mine")];
  const { connections, changed } = mergeConnections(mine, [
    saved(first, "Theirs"),
    saved(second, "Theirs"),
  ]);
  expect([connections.map((c) => c.name), changed]).toEqual([["Theirs", "Mine"], 1]);
  expect(mergeConnections([], mine).changed).toBe(2);
  expect(mergeConnections(mine, mine).changed).toBe(0);
  expect(renamedConnection(saved(first, "A"), "  ")).toEqual(saved(first));
});

test("anything else in a file is left out", () => {
  const good = saved(first);
  const leg = good.found.legs[1];
  const broken: unknown[] = [
    ...[null, 7, "x", {}, { ...good, query: undefined }, { ...good, query: "place=1,2" }],
    { ...good, foundAt: "x" },
    { ...good, found: { ...good.found, legs: [] } },
    { ...good, found: { ...good.found, startTime: "soon" } },
    ...[
      { ...leg, from: null },
      { ...leg, from: { ...leg?.from, name: { a: 1 } } },
      { ...leg, to: { ...leg?.to, lat: 900 } },
      { ...leg, endTime: undefined },
      { ...leg, displayName: ["x"] },
      { ...leg, headsign: "x".repeat(1000) },
      { ...leg, legGeometry: { points: 5, precision: 5 } },
      // (a line around the world and further)
      { ...leg, legGeometry: { points: "~~~~~~~@~~~~~~~@", precision: 5 } },
      { ...leg, rental: { url: { startsWith: 1 } } },
      { ...leg, intermediateStops: [null] },
      { ...leg, notices: [{ title: {} }] },
    ].map((l) => ({ ...good, found: { ...good.found, legs: [l] } })),
  ];
  expect(connectionsIn(JSON.stringify({ connections: [...broken, good] }))).toEqual([good]);
  expect(connectionsIn(JSON.stringify({ connections: good }))).toEqual([]);
});

test("the next one is on top, those that are over at the end", () => {
  const at = (iso: string) => {
    const by = Date.parse(iso) - first.start;
    return saved({ ...first, start: first.start + by, end: first.end + by }, iso.slice(8, 10));
  };
  const all = [at("2026-11-01T10:00Z"), at("2026-11-09T10:00Z"), at("2026-11-05T10:00Z")];
  const names = inOrder([...all, at("2026-11-02T10:00Z")], Date.parse("2026-11-03T10:00Z"));
  expect(names.map((c) => c.name)).toEqual(["05", "09", "02", "01"]);
});
