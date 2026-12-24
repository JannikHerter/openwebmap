import type { Position } from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import type { Random } from "../sim/random.ts";
import type { Country } from "../world/country.ts";
import { type Edge, type Graph, lonLat, metres, type Spot } from "../world/roads.ts";
import { placeOn } from "../world/router.ts";

/** What the roads are like when a question is asked: km/h by `Edge.key`, 0 = closed. */
export type Live = Record<string, number>;

export interface Question {
  kind: string;
  path: "/route" | "/trace_attributes" | "/trace_route" | "/locate";
  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's requests
  body: any;
  live: Live;
}

const point = (spot: Spot) => {
  const [lon, lat] = lonLat(spot);
  return { lon, lat };
};
const LIVE = ["freeflow", "constrained", "predicted", "current"];
/** As apps/web/src/directions/valhalla.ts asks. */
const COSTING = {
  auto: { use_tolls: 0.5, use_highways: 0.5, use_ferry: 0.5, speed_types: LIVE },
  bicycle: { use_ferry: 0.5, bicycle_type: "Hybrid" },
  pedestrian: { use_ferry: 0.5, walkway_factor: 0.75, sidewalk_factor: 0.85, use_tracks: 0.8 },
};
export type Costing = keyof typeof COSTING;

export function routeBody(spots: Spot[], costing: Costing, options = {}, more = {}) {
  return {
    locations: spots.map((s) => ({ ...point(s), type: "break" })),
    costing,
    costing_options: { [costing]: { ...COSTING[costing], ...options } },
    directions_options: { units: "kilometers", language: "en-US" },
    admin_crossings: true,
    ...(costing === "auto" ? { date_time: { type: 0 } } : { elevation_interval: 30 }),
    ...more,
  };
}

const DETAILS = [
  "edge.speed_limit",
  "edge.length",
  "edge.traffic_signal",
  "edge.lane_count",
  "edge.road_class",
  "edge.use",
  "edge.traversability",
  "edge.internal_intersection",
  "edge.roundabout",
  "edge.begin_shape_index",
  "edge.end_shape_index",
  "shape",
];
const BUSY = ["shape", "edge.speeds_non_faded", "edge.begin_shape_index", "edge.end_shape_index"];
const TRACED = [
  "edge.id",
  "edge.way_id",
  "edge.length",
  "edge.speed",
  "edge.speed_limit",
  "edge.road_class",
  "edge.use",
  "edge.begin_shape_index",
  "edge.end_shape_index",
  "shape",
  "edge.names",
  "edge.source_percent_along",
  "edge.target_percent_along",
  "edge.traversability",
];

/** What the web app asks about the line of a route it got. */
export function aboutLine(line: Position[], live: Live, label: string): Question[] {
  const walk = {
    encoded_polyline: encodePolyline(line, 6),
    shape_match: "walk_or_snap",
    costing: "auto",
  };
  const speeds = { costing_options: { auto: { speed_types: LIVE } }, date_time: { type: 0 } };
  const filters = (attributes: string[]) => ({ filters: { attributes, action: "include" } });
  return [
    {
      kind: `line of a route: limits, lanes${label}`,
      path: "/trace_attributes",
      body: { ...walk, ...filters(DETAILS) },
      live,
    },
    {
      kind: `line of a route: live speeds${label}`,
      path: "/trace_attributes",
      body: { ...walk, ...speeds, ...filters(BUSY) },
      live,
    },
    {
      kind: `line of a route: time now${label}`,
      path: "/trace_route",
      body: { ...walk, ...speeds, directions_type: "none" },
      live,
    },
    {
      kind: `line of a route: lanes (osrm)${label}`,
      path: "/trace_route",
      body: { ...walk, format: "osrm", directions_options: { language: "en-US" } },
      live,
    },
  ];
}

/** Questions like those of our apps and the traffic service, on one country. */
export function questions(
  country: Country,
  graph: Graph,
  random: Random,
  /** The ways a car takes now, to close some on it. */
  drive: (spots: Spot[]) => Edge[],
): Question[] {
  const out: Question[] = [];
  const nodes = country.roads.nodes;
  const ask = (kind: string, body: unknown, live: Live = {}) =>
    out.push({ kind, path: "/route", body, live });
  const [west, middle, east] = country.towns as [Town, Town, Town];
  type Town = (typeof country.towns)[number];
  const linked = new Set(graph.edges.flatMap((e) => [e.from, e.to]));
  /** Somewhere in town, a little off the road, as a tap on the map is. */
  const door = (town: Town): Spot => {
    const [x, y] = nodes[random.pick(town.doors.filter((d) => linked.has(d)))] as Spot;
    return [x + random.between(-12, 12), y + random.between(-12, 12)];
  };
  const pairs = (n: number, a: Town, b: Town) =>
    Array.from({ length: n }, (_, i): Spot[] => (i % 2 ? [door(a), door(b)] : [door(b), door(a)]));
  const apart = pairs(4, middle, east);
  const abroad = [...pairs(4, west, middle), ...pairs(4, west, east)];
  const within = [west, middle, east].flatMap((t) => pairs(2, t, t));

  for (const costing of ["auto", "bicycle", "pedestrian"] as const) {
    const by = { auto: "car", bicycle: "bike", pedestrian: "foot" }[costing];
    for (const spots of apart) ask(`${by}: between towns`, routeBody(spots, costing));
    for (const spots of abroad) ask(`${by}: across the border`, routeBody(spots, costing));
    for (const spots of within) ask(`${by}: inside a town`, routeBody(spots, costing));
  }
  for (const [a, b] of apart.slice(0, 2) as Array<[Spot, Spot]>)
    ask("car: with a stop", routeBody([a, door(west), b], "auto"));

  const island = country.roads.ways.at(-1)?.nodes as number[];
  for (const costing of ["auto", "pedestrian"] as const) {
    const by = costing === "auto" ? "car" : "foot";
    const on = nodes[random.pick(island)] as Spot;
    ask(`${by}: from the island`, routeBody([on, door(east)], costing));
    ask(`${by}: to the island`, routeBody([door(east), on], costing));
    ask(`${by}: within the island`, routeBody([on, nodes[island[1] as number] as Spot], costing));
  }
  for (const way of country.roads.ways.filter((w) => w.private)) {
    const farm = nodes[way.nodes.at(-1) as number] as Spot;
    for (const costing of ["auto", "bicycle", "pedestrian"] as const)
      ask("to a private road", routeBody([door(east), farm], costing));
    ask("from a private road", routeBody([farm, door(west)], "auto"));
  }

  for (const spots of [...apart.slice(0, 2), ...abroad.slice(0, 2)]) {
    ask("car: alternates 2", routeBody(spots, "auto", {}, { alternates: 2 }));
    ask("bike: alternates 2", routeBody(spots, "bicycle", {}, { alternates: 2 }));
    ask("foot: alternates 2", routeBody(spots, "pedestrian", {}, { alternates: 2 }));
    ask("car: no motorways", routeBody(spots, "auto", { use_highways: 0 }));
    ask("car: no ferries", routeBody(spots, "auto", { use_ferry: 0 }));
    ask("car: top speed 100", routeBody(spots, "auto", { top_speed: 100 }));
  }

  // --- closed and slow roads ---
  const free = [...apart, ...abroad.slice(0, 4)].map((spots) => ({ spots, edges: drive(spots) }));
  const both = (e: Edge, kph: number): Live => ({
    [e.key]: kph,
    ...(e.opposite.car && { [e.opposite.key]: kph }),
  });
  const heading = (e: Edge) => {
    const [a, b] = [placeOn(e.shape, 0.49), placeOn(e.shape, 0.51)];
    return Math.round(((Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI + 360) % 360);
  };
  for (const { spots, edges } of free) {
    const inner = edges.slice(1, -1);
    if (!inner.length) continue;
    const closed = random.pick(inner);
    const fast = inner.filter((e) => e.way.roadClass === "motorway" && e.way.use === "road");
    const shut = both(closed, 0);
    ask("closed on the way", routeBody(spots, "auto"), shut);
    ask("closed, ignore_closures", routeBody(spots, "auto", { ignore_closures: true }), shut);
    ask(
      "closed, without live speeds",
      routeBody(spots, "auto", { speed_types: LIVE.slice(0, 3) }),
      shut,
    );
    ask("closed, no date_time", routeBody(spots, "auto", {}, { date_time: undefined }), shut);
    ask("closed, alternates 2", routeBody(spots, "auto", {}, { alternates: 2 }), shut);
    if (fast.length) {
      const jam: Live = Object.fromEntries(fast.map((e) => [e.key, 12]));
      ask("jam on the motorway", routeBody(spots, "auto"), jam);
      ask(
        "motorway half as fast",
        routeBody(spots, "auto"),
        Object.fromEntries(fast.map((e) => [e.key, 50])),
      );
      const later = (min: number) => ({
        date_time: { type: 1, value: localTime(Date.now() + min * 60_000) },
      });
      ask("jam, leaving in 30 min", routeBody(spots, "auto", {}, later(30)), jam);
      ask("jam, leaving in 3 h", routeBody(spots, "auto", {}, later(180)), jam);
      ask(
        "motorway closed, leaving in 3 h",
        routeBody(spots, "auto", {}, later(180)),
        both(random.pick(fast), 0),
      );
    }
    const everywhere: Live = Object.fromEntries(
      graph.edges
        .filter((e) => e.car)
        .map((e) => [e.key, Math.max(4, 2 * Math.round(e.speedKph * 0.2))]),
    );
    ask("slow everywhere (0.4)", routeBody(spots, "auto"), everywhere);
    ask(
      "closed, no date_time, alternates 2",
      routeBody(spots, "auto", {}, { date_time: undefined, alternates: 2 }),
      shut,
    );
    // round a planned closure, as closureSpots() does
    const at = point(placeOn(closed.shape, 0.5));
    ask(
      "exclude_locations with a heading",
      routeBody(
        spots,
        "auto",
        {},
        {
          exclude_locations: [{ ...at, heading: heading(closed), heading_tolerance: 45 }],
        },
      ),
    );
    ask("exclude_locations", routeBody(spots, "auto", {}, { exclude_locations: [at] }));

    // on a closed road
    const here = placeOn(closed.shape, random.between(0.3, 0.7));
    ask("start on a closed edge", routeBody([here, spots[1] as Spot], "auto"), shut);
    ask("end on a closed edge", routeBody([spots[0] as Spot, here], "auto"), shut);
    ask(
      "start on a closed edge, ignore_closures",
      routeBody([here, spots[1] as Spot], "auto", { ignore_closures: true }),
      shut,
    );
    ask("start on an edge closed one way", routeBody([here, spots[1] as Spot], "auto"), {
      [closed.key]: 0,
    });
  }
  // the only roads into a town: no way at all
  const town = middle.at;
  const inTown = (n: number) => metres(nodes[n] as Spot, town) < 1200;
  const gates = graph.edges.filter((e) => e.car && inTown(e.from) !== inTown(e.to));
  const siege: Live = Object.fromEntries(gates.map((e) => [e.key, 0]));
  for (const spots of apart) {
    ask("town cut off", routeBody(spots, "auto"), siege);
    ask(
      "town cut off, ignore_closures",
      routeBody(spots, "auto", { ignore_closures: true }),
      siege,
    );
  }

  // --- lines of the feeds ---
  const noisy = ([x, y]: Spot, by: number): Spot => [
    x + random.between(-by, by),
    y + random.between(-by, by),
  ];
  const feed = (kind: string, line: Spot[], live: Live = {}, radius = 25) =>
    out.push({
      kind,
      path: "/trace_attributes",
      live,
      body: {
        shape: line.map(point),
        costing: "auto",
        shape_match: "map_snap",
        trace_options: {
          search_radius: radius,
          breakage_distance: 6000,
          interpolation_distance: 10,
        },
        filters: { attributes: TRACED, action: "include" },
      },
    });
  const cars = graph.edges.filter((e) => e.car && e.way.use !== "ferry");
  for (let i = 0; i < 30; i++) {
    const edge = random.pick(cars);
    const next = (graph.out.get(edge.to) ?? []).filter(
      (e) => e.car && e !== edge.opposite && e.way.use === edge.way.use,
    );
    const along = next.length ? [...edge.shape, ...random.pick(next).shape.slice(1)] : edge.shape;
    const total = along.slice(1).reduce((sum, p, k) => sum + metres(along[k] as Spot, p), 0);
    const step = random.between(40, 200);
    const n = Math.max(2, Math.ceil(total / step));
    const dense = Array.from({ length: n + 1 }, (_, k) => placeOn(along, k / n));
    const kind = edge.way.roadClass === "motorway" ? "motorway" : "road";
    feed(
      `feed line, 3 m off: ${kind}`,
      dense.map((p) => noisy(p, 3)),
    );
    if (i % 3 === 0)
      feed(
        "feed line on a road closed now",
        dense.map((p) => noisy(p, 3)),
        both(edge, 0),
      );
    if (i % 3 === 0)
      feed(
        "feed line, sparse",
        along.map((p) => noisy(p, 2)),
      );
    if (i % 3 === 1)
      feed(
        "feed line, part of an edge",
        [0.2, 0.5, 0.8].map((t) => noisy(placeOn(edge.shape, t), 3)),
      );
    if (edge.way.oneWay && i % 2) feed("feed line, against a one-way road", dense.toReversed());
  }
  const sea: Spot = [0, 8000];
  for (const [kind, by] of [
    ["exact line, 30 m off", 30],
    ["exact line, far off", 6000],
  ] as const)
    for (const shape_match of ["edge_walk", "walk_or_snap"])
      for (const edge of [random.pick(cars), random.pick(cars), random.pick(cars)])
        out.push({
          kind: `${kind}: ${shape_match}`,
          path: "/trace_attributes",
          live: {},
          body: {
            encoded_polyline: encodePolyline(
              edge.shape.map(([x, y]) => lonLat([x, y + by])),
              6,
            ),
            shape_match,
            costing: "auto",
            filters: { attributes: TRACED, action: "include" },
          },
        });
  feed("feed line in the fields", [sea, [100, 8000], [200, 8030]]);
  feed("feed line half in the fields", [...(cars[0] as Edge).shape, sea]);

  // --- places of the feeds ---
  for (let i = 0; i < 30; i++) {
    const edge = random.pick(cars);
    const spot = noisy(placeOn(edge.shape, random.between(0, 1)), 6);
    out.push({
      kind: "locate, 25 m",
      path: "/locate",
      live: {},
      body: {
        locations: [{ ...point(spot), radius: random.pick([15, 25, 60]) }],
        costing: "auto",
        verbose: true,
      },
    });
  }
  out.push({
    kind: "locate in the fields",
    path: "/locate",
    live: {},
    body: { locations: [{ ...point(sea), radius: 25 }], costing: "auto", verbose: true },
  });
  return out;
}

function localTime(ms: number): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Berlin",
    dateStyle: "short",
    timeStyle: "short",
  })
    .format(ms)
    .replace(" ", "T");
}
