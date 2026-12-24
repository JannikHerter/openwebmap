import type { Position } from "@openwebmap/shared";
import { lonLat, type Roads, type Way } from "./roads.ts";

/**
 * The country as OSM would hold it, for the tools that read OSM: Valhalla's graph build. Ways keep
 * their ids, a node's is its number + 1. The border is x = 0: the Netherlands west of it, Germany
 * east (`BORDER_LON`; the time zones, which aren't in OSM, have the same).
 */
export const BORDER_LON = lonLat([0, 0])[0];
/** Far enough around the country, west, south, east, north. */
export const COUNTRY_BOX = [BORDER_LON - 1, 51.5, BORDER_LON + 1, 53] as const;

type Tags = Record<string, string>;
interface Member {
  type: "node" | "way";
  id: number;
  role: string;
}
interface Osm {
  nodes: Array<{ id: number; at: Position; tags: Tags }>;
  ways: Array<{ id: number; nodes: number[]; tags: Tags }>;
  relations: Array<{ id: number; members: Member[]; tags: Tags }>;
}

const HIGHWAY = { service_other: "service" } as const;
/** "A 1", "N342": a road's number, not a street's name. European routes are tagged apart. */
export const NUMBER = /^[A-Z]{1,2} ?\d+$/;

function tagsOf(way: Way): Tags {
  const { roadClass, use, limit, names } = way;
  const highway = roadClass in HIGHWAY ? HIGHWAY[roadClass as "service_other"] : roadClass;
  const refs = names.filter((n) => NUMBER.test(n));
  const join = (all: string[]) => all.join(";") || undefined;
  const tags: Record<string, string | undefined> = {
    ...(use === "ferry"
      ? { route: "ferry", foot: "yes", bicycle: "yes", motor_vehicle: "yes" }
      : { highway: use === "footway" ? "footway" : use === "ramp" ? `${highway}_link` : highway }),
    ref: join(refs.filter((n) => !n.startsWith("E"))),
    int_ref: join(refs.filter((n) => n.startsWith("E"))),
    name: join(names.filter((n) => !NUMBER.test(n))),
    maxspeed: limit === "unlimited" ? "none" : limit?.toString(),
    oneway: way.oneWay ? "yes" : undefined,
    lanes: way.lanes?.toString(),
    bridge: way.bridge ? "yes" : undefined,
    tunnel: way.tunnel ? "yes" : undefined,
    layer: way.bridge ? "1" : way.tunnel ? "-1" : undefined,
    junction: way.roundabout ? "roundabout" : undefined,
    access: way.private ? "private" : way.destination ? "destination" : undefined,
    toll: way.toll ? "yes" : undefined,
    duration: way.minutes ? `00:${String(way.minutes).padStart(2, "0")}` : undefined,
  };
  return Object.fromEntries(
    Object.entries(tags).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/** Where a ramp leaves a motorway: an exit's number by its node, from west to east. */
export function exitsOf(roads: Roads): Map<number, string> {
  const main = new Set(
    roads.ways.flatMap((w) => (w.roadClass === "motorway" && w.use === "road" ? w.nodes : [])),
  );
  const exits = roads.ways
    .filter((w) => w.use === "ramp")
    .map((w) => w.nodes[0] as number)
    .filter((n) => main.has(n));
  return new Map(exits.map((n) => [n, String(1 + Math.floor(exits.indexOf(n) / 2))]));
}

/** Nodes, ways, the two countries' borders and turn restrictions. */
export function osmOf(roads: Roads): Osm {
  const osm: Osm = { nodes: [], ways: [], relations: [] };
  const used = new Set(roads.ways.flatMap((w) => w.nodes));
  const exits = exitsOf(roads);
  roads.nodes.forEach((spot, n) => {
    if (!used.has(n)) return;
    const ref = exits.get(n);
    const tags: Tags = ref ? { highway: "motorway_junction", ref } : {};
    osm.nodes.push({ id: n + 1, at: lonLat(spot), tags });
  });
  for (const way of roads.ways)
    osm.ways.push({ id: way.id, nodes: way.nodes.map((n) => n + 1), tags: tagsOf(way) });

  const [west, south, east, north] = COUNTRY_BOX;
  const line = (
    [
      [west, south],
      [BORDER_LON, south],
      [east, south],
      [east, north],
      [BORDER_LON, north],
      [west, north],
    ] as Position[]
  ).map((at, i) => {
    const id = roads.nodes.length + 1 + i;
    osm.nodes.push({ id, at, tags: {} });
    return id;
  });
  const [sw, s, se, ne, n, nw] = line as [number, number, number, number, number, number];
  const lastWay = Math.max(...roads.ways.map((w) => w.id));
  const admin = { boundary: "administrative", admin_level: "2" };
  for (const [i, nodes] of [
    [n, nw, sw, s],
    [s, se, ne, n],
    [s, n],
  ].entries())
    osm.ways.push({ id: lastWay + 1 + i, nodes, tags: admin });
  for (const [i, [name, iso]] of (
    [
      ["Nederland", "NL"],
      ["Deutschland", "DE"],
    ] as const
  ).entries())
    osm.relations.push({
      id: i + 1,
      members: [lastWay + 1 + i, lastWay + 3].map((id) => ({ type: "way", id, role: "outer" })),
      tags: { type: "boundary", ...admin, name, "ISO3166-1": iso, "ISO3166-1:alpha2": iso },
    });
  for (const { id, rule, from, via, to } of roads.restrictions ?? [])
    osm.relations.push({
      id,
      members: [
        { type: "way", id: from, role: "from" },
        ...("node" in via
          ? [{ type: "node" as const, id: via.node + 1, role: "via" }]
          : via.ways.map((id) => ({ type: "way" as const, id, role: "via" }))),
        { type: "way", id: to, role: "to" },
      ],
      tags: { type: "restriction", restriction: rule },
    });
  return osm;
}

// --- OSM's binary format (osm.pbf): Valhalla reads no other -------------------------------------

/** A protobuf field's number and its value: a number (varint), bytes or text. */
type Field = [field: number, value: number | bigint | Uint8Array | string];

function varint(value: number | bigint): number[] {
  const out: number[] = [];
  let rest = BigInt.asUintN(64, BigInt(value));
  for (; rest > 127n; rest >>= 7n) out.push(Number(rest & 127n) | 128);
  out.push(Number(rest));
  return out;
}
const zigzag = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);
const packed = (values: number[]) => Uint8Array.from(values.flatMap(varint));
/** Each as the difference to the one before. */
const deltas = (values: number[]) => packed(values.map((v, i) => zigzag(v - (values[i - 1] ?? 0))));

function message(...fields: Field[]): Buffer {
  return Buffer.concat(
    fields.map(([field, value]) => {
      if (typeof value === "number" || typeof value === "bigint")
        return Uint8Array.from([...varint(field * 8), ...varint(value)]);
      const bytes = typeof value === "string" ? Buffer.from(value) : value;
      return Buffer.concat([
        Uint8Array.from([...varint(field * 8 + 2), ...varint(bytes.length)]),
        bytes,
      ]);
    }),
  );
}

export function osmPbf(roads: Roads): Buffer {
  const { nodes, ways, relations } = osmOf(roads);
  const texts = new Map([["", 0]]);
  const text = (t: string) => {
    if (!texts.has(t)) texts.set(t, texts.size);
    return texts.get(t) as number;
  };
  const tagged = (tags: Tags): Field[] => [
    [2, packed(Object.keys(tags).map(text))],
    [3, packed(Object.values(tags).map(text))],
  ];
  const degrees = (d: number) => zigzag(Math.round(d * 1e7));
  const groups = [
    nodes.map(
      ({ id, at, tags }): Field => [
        1,
        message([1, zigzag(id)], ...tagged(tags), [8, degrees(at[1])], [9, degrees(at[0])]),
      ],
    ),
    ways.map((w): Field => [3, message([1, w.id], ...tagged(w.tags), [8, deltas(w.nodes)])]),
    relations.map(
      ({ id, members, tags }): Field => [
        4,
        message(
          [1, id],
          ...tagged(tags),
          [8, packed(members.map((m) => text(m.role)))],
          [9, deltas(members.map((m) => m.id))],
          [10, packed(members.map((m) => (m.type === "node" ? 0 : 1)))],
        ),
      ],
    ),
  ].map((group): Field => [2, message(...group)]);
  const strings = message(...[...texts.keys()].map((t): Field => [1, t]));
  const blob = (type: string, data: Buffer) => {
    const body = message([1, data]);
    const header = message([1, type], [3, body.length]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(header.length);
    return Buffer.concat([size, header, body]);
  };
  return Buffer.concat([
    blob("OSMHeader", message([4, "OsmSchema-V0.6"], [4, "DenseNodes"], [16, "bottle"])),
    blob("OSMData", message([1, strings], ...groups)),
  ]);
}
