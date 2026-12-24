import { Kernel } from "../sim/kernel.ts";
import type { Random } from "../sim/random.ts";
import { makeCountry, type Town } from "../world/country.ts";
import { metres, type RoadClass, type Roads, type Spot, type Way } from "../world/roads.ts";

export interface RoutingCountry {
  roads: Roads;
  towns: Town[];
  /** Streets with one way in, the first part of the stem (`gate`). */
  neighbourhoods: Array<{ gate: number; ways: number[] }>;
  /** Nobody can drive there. */
  island: number;
  random: Random;
}

/** km/h of a street without a sign, by its class: here it gets the sign. */
const UNSIGNED: Partial<Record<RoadClass, number>> = {
  motorway: 130,
  residential: 30,
  service_other: 20,
};

/**
 * A seed's country (world/country.ts) for the routing questions: the same roads and ids, and
 * - every way has a `maxspeed`, every ferry a `duration`: the speeds the truth counts with;
 * - the ferry in the south is always there;
 * - a street that lies twice between the same two junctions is there once;
 * - more roads: a toll road, roads for residents only and private ones that would be short cuts,
 *   and two neighbourhoods with one way in.
 */
export function routingCountry(seed: number): RoutingCountry {
  const { random: all } = new Kernel({ seed, start: 0 });
  const country = makeCountry(all.fork("country"));
  const random = all.fork("routing questions");
  const nodes = [...country.roads.nodes];
  // (some seeds have a road there instead)
  const crossesRiver = (way: Way) =>
    way.roadClass === "secondary" &&
    way.nodes.every((n) => Math.abs((nodes[n] as Spot)[0] - 9000) <= 500);
  const ways = withoutTwins(country.roads.ways).map((way): Way => {
    if (crossesRiver(way)) {
      const minutes = Math.round(lengthOf(way, nodes) / 125);
      const { limit: _, ...rest } = way;
      return { ...rest, use: "ferry", names: ["Fähre"], minutes };
    }
    const limit = typeof way.limit === "number" ? way.limit : (UNSIGNED[way.roadClass] ?? 80);
    return { ...way, limit };
  });
  const island = (country.roads.ways.at(-1) as Way).id;
  const neighbourhoods: RoutingCountry["neighbourhoods"] = [];

  let last = Math.max(...country.roads.ways.map((w) => w.id));
  const add = (nodes: number[], names: string[], limit: number, more: Partial<Way> = {}) => {
    const roadClass = "residential";
    const more0 = { use: "road", oneWay: false, country: "DE" } as const;
    ways.push({ id: ++last, nodes, roadClass, names, limit, ...more0, ...more });
    return last;
  };
  const node = (x: number, y: number) =>
    nodes.push([x + random.between(-15, 15), y + random.between(-15, 15)]) - 1;
  const at = (n: number) => nodes[n] as Spot;
  /** The junction nearest to `x` on the old road in the north (primary) or south (secondary). */
  const on = (road: RoadClass, x: number) =>
    ways
      .filter((w) => w.roadClass === road)
      .flatMap((w) => w.nodes)
      .reduce((a, b) => (Math.abs(at(b)[0] - x) < Math.abs(at(a)[0] - x) ? b : a));

  /** From the old road in the north to the one in the south, over the motorway without an exit. */
  const across = (
    north: number,
    south: number,
    name: string,
    limit: number,
    more: Partial<Way>,
  ) => {
    const [a, b] = [on("primary", north), on("secondary", south)];
    const between = (share: number) =>
      node(at(a)[0] + (at(b)[0] - at(a)[0]) * share, at(a)[1] + (at(b)[1] - at(a)[1]) * share);
    const [up, down] = [between(0.35), between(0.65)];
    const roadClass = "unclassified";
    add([a, between(0.18), up], [name], limit, { roadClass, ...more });
    add([up, down], [name], limit, { roadClass, ...more, bridge: true });
    add([down, between(0.82), b], [name], limit, { roadClass, ...more });
  };
  across(1000, 3000, "B 99", 100, { roadClass: "trunk", toll: true });
  across(-7500, -7000, "Molenpad", 50, { destination: true, country: "NL" });
  across(10_000, 10_000, "Anliegerweg", 50, { destination: true });
  across(-16_000, -16_000, "Landgoed", 50, { private: true, country: "NL" });
  across(18_000, 18_000, "Gutsallee", 50, { private: true });

  /** One way in, two side streets and a ring at the end. */
  const neighbourhood = (gate: number, up: 1 | -1, name: string, country: "NL" | "DE") => {
    const [x, y] = at(gate);
    const stem = [gate, ...[250, 400, 550].map((far) => node(x, y + up * far))];
    const ways: number[] = [];
    const street = (nodes: number[]) => ways.push(add(nodes, [name], 30, { country }));
    for (let i = 1; i < stem.length; i++) street([stem[i - 1], stem[i]] as number[]);
    street([stem[1] as number, node(x - 180, y + up * 250)]);
    street([stem[2] as number, node(x + 180, y + up * 400)]);
    const far = node(x + 90, y + up * 750);
    street([stem[3] as number, node(x - 90, y + up * 750), far]);
    street([far, stem[3] as number]);
    neighbourhoods.push({ gate: ways[0] as number, ways });
  };
  neighbourhood(on("primary", 3000), 1, "Am Anger", "DE");
  neighbourhood(on("secondary", -9000), -1, "Het Hofje", "NL");

  return { roads: { nodes, ways }, towns: country.towns, neighbourhoods, island, random };
}

/** The wider road stays: a town's gate lies on its first street. */
function withoutTwins(ways: Way[]): Way[] {
  const pair = (a: number, b: number) => `${Math.min(a, b)} ${Math.max(a, b)}`;
  const pairs = (w: Way) => w.nodes.slice(1).map((n, i) => pair(w.nodes[i] as number, n));
  const wider = new Set(ways.filter((w) => w.roadClass === "unclassified").flatMap(pairs));
  return ways.filter((w) => w.roadClass !== "residential" || !pairs(w).some((p) => wider.has(p)));
}

/** A way's length in metres. */
export const lengthOf = (way: Way, nodes: Spot[]) =>
  way.nodes
    .slice(1)
    .reduce(
      (sum, n, i) => sum + metres(nodes[way.nodes[i] as number] as Spot, nodes[n] as Spot),
      0,
    );
