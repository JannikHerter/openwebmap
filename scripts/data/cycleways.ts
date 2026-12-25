/**
 * What there is for bikes on and beside each road, from OSM (docs/data-sources/cycleways.md).
 * Used by build-overlays.sh:
 *
 *   node cycleways.ts <relations.opl> <ways.opl> <out dir>
 *
 * writes cycleways.geojsonl (ways of their own, and roads as a whole) and sides.geojsonl (what
 * runs on one side of a road) for tippecanoe, and prints what each country has. ways.opl needs
 * the node locations on the ways (`locations_on_ways=true`), relations.opl has the signed cycle
 * routes: their lines are drawn over these, so what runs under one has to be drawn wider.
 *
 * OSM maps a cycle track in two ways: as a way of its own, or as a tag of the road (`cycleway=*`
 * and its `:left`, `:right`, `:both`). What is mapped both ways is drawn once, where it is.
 */
import { createReadStream, createWriteStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { drivesOnLeft } from "../../apps/web/src/lib/roadRules.ts";
import { countryAt } from "../../packages/shared/src/countries.ts";
import { lines } from "./lines.ts";
import {
  type Drawn,
  joined,
  lengthKm,
  middleOf,
  oplFields,
  oplNodes,
  type Tags,
  Totals,
} from "./osm-ways.ts";
import { parseOplTags, reversePoints } from "./transit-lines.ts";

/** From the most of one's own to nothing. */
export type CycleKind =
  /** Apart from the cars: a way of its own, or a track beside the road. */
  | "track"
  /** A road made for bikes (Fahrradstraße, fietsstraat); cars may be guests. */
  | "street"
  /** Apart from the cars, but shared with people on foot, or with a farmer's tractor. */
  | "shared"
  /** Painted on the road. */
  | "lane"
  /** Painted, and cars may drive on it (Schutzstreifen, suggestiestrook). */
  | "advisory"
  /** A bus lane that bikes may use. */
  | "bus"
  /** Somebody looked, and there is nothing of these on either side. Never: "nobody mapped it". */
  | "none";

export interface CycleProps {
  kind: CycleKind;
  /** On both sides of the road. */
  both?: 1;
  /** Against a one-way street. */
  against?: 1;
  /** A lane that OSM says is for bikes only. */
  own?: 1;
  /** `none`, but with bikes painted on the road. */
  signs?: 1;
  /** `shared`: a farm or forest track. */
  farm?: 1;
  /** A signed route runs here: 3 international or national, 2 regional, 1 local. */
  route?: number;
}

type Side = "left" | "right";
const SIDES = ["left", "right"] as const;

const MAIN = /^(trunk|primary|secondary|tertiary)(_link)?$/;
const ROAD =
  /^((trunk|primary|secondary|tertiary)(_link)?|unclassified|residential|living_street|service|road|busway)$/;
/** What can be a cycle street besides a road: a field track, an old town's pedestrian street. */
const STREET = /^(track|cycleway|path|footway|pedestrian)$/;
/** Of these, what a sign for bikes stands at is a way apart from the cars. */
const PATH = /^(path|footway|pedestrian|bridleway)$/;
const no = (value: string | undefined) => value === "no" || value === "none";
const closed = (value: string | undefined) => value === "no" || value === "private";
/** Motor vehicles that don't make a road a road: the farmer's and the forester's. */
const NO_CARS = /^(no|private|agricultural|forestry|agricultural;forestry|permit|delivery)$/;

/** May nobody ride here, whatever is painted? */
function shut(tags: Tags): boolean {
  if (/^(no|private|dismount)$/.test(tags.bicycle ?? "")) return true;
  const allowed = /^(yes|designated|permissive)$/.test(tags.bicycle ?? "");
  return !allowed && (closed(tags.access) || (closed(tags.vehicle) && tags.highway !== "cycleway"));
}

/** A way that is there for bikes itself, not a road's side. */
function ownWay(tags: Tags): CycleProps | undefined {
  const { highway = "", foot, segregated } = tags;
  const designated = tags.bicycle === "designated";
  if (highway === "cycleway") {
    // (`foot=yes` without more says only that walking is allowed: Dutch cycle tracks have it)
    const shared = segregated === "no" || (foot === "designated" && segregated !== "yes");
    return { kind: shared ? "shared" : "track" };
  }
  if (!designated) return undefined;
  // a trail that is signposted for mountain bikes is no cycle track
  if (/^[1-6]/.test(tags["mtb:scale"] ?? "")) return undefined;
  if (PATH.test(highway)) return { kind: segregated === "yes" || no(foot) ? "track" : "shared" };
  if (highway === "track") return { kind: "shared", farm: 1 };
  if (highway === "service" && NO_CARS.test(tags.motor_vehicle ?? tags.vehicle ?? "")) {
    const bus = /^(yes|designated)$/.test(tags.bus ?? tags.psv ?? "");
    return bus ? { kind: "bus", both: 1 } : { kind: "shared" };
  }
  return undefined;
}

/** What one side of a road has: `separate` is a way of its own, `undefined` that nobody said. */
function sideOf(tags: Tags, side: Side, leftHand: boolean): CycleProps | "separate" | undefined {
  const other = side === "left" ? "right" : "left";
  // (of the key without a side: `cycleway=lane` in a one-way street is where cars drive, and
  // `opposite_lane` on the other side)
  const oneway = /^(yes|1|true|-1)$/.test(tags.oneway ?? "") || tags.junction === "roundabout";
  const kerb: Side = leftHand !== (tags.oneway === "-1") ? "left" : "right";
  const whole = tags.cycleway;
  const said = tags[`cycleway:${side}`] ?? tags["cycleway:both"];
  let value = said;
  if (!value && whole) {
    // (a side of its own tag beside it: the plain key says nothing about this side)
    if (tags[`cycleway:${other}`]) return undefined;
    if (!oneway || no(whole)) value = whole;
    else if (whole.startsWith("opposite")) value = side === kerb ? "no" : whole;
    else value = side === kerb ? whole : "no";
  }
  const detail = (key: string) =>
    tags[`cycleway:${side}:${key}`] ?? tags[`cycleway:both:${key}`] ?? tags[`cycleway:${key}`];
  const against =
    oneway && (value?.startsWith("opposite_") || (!!said && detail("oneway") === "-1"))
      ? { against: 1 as const }
      : {};
  const walk =
    tags[`sidewalk:${side}:bicycle`] ?? tags["sidewalk:both:bicycle"] ?? tags["sidewalk:bicycle"];
  const kind = value?.replace(/^opposite_/, "");
  if (kind === "track") {
    return { kind: detail("segregated") === "no" ? "shared" : "track", ...against };
  }
  if (kind === "lane") {
    const how = detail("lane");
    if (how === "advisory" || how === "soft_lane") return { kind: "advisory", ...against };
    if (how === "pictogram") return { kind: "none", signs: 1 };
    return { kind: "lane", ...against, ...(how === "exclusive" ? { own: 1 as const } : {}) };
  }
  if (kind === "soft_lane") return { kind: "advisory", ...against };
  if (kind === "share_busway") return { kind: "bus", ...against };
  if (kind === "separate" || kind === "sidepath") return "separate";
  // a pavement with the sign for both
  if (walk === "designated") return { kind: "shared" };
  if (kind === "shared_lane" || kind === "pictogram") return { kind: "none", signs: 1 };
  return no(kind) ? { kind: "none" } : undefined;
}

/** What the map draws of a way: along it (`side` missing), on one side, or on each. */
export function cyclewaysOf(tags: Tags, leftHand = false): { side?: Side; props: CycleProps }[] {
  const { highway = "" } = tags;
  if (shut(tags) || tags.area === "yes") return [];
  const street = tags.bicycle_road === "yes" || tags.cyclestreet === "yes";
  if (street && STREET.test(highway)) return [{ props: { kind: "street" } }];
  const own = street ? undefined : ownWay(tags);
  if (own) return [{ props: own }];
  if (!ROAD.test(highway)) return [];
  const sides = SIDES.map((side) => ({ side, props: sideOf(tags, side, leftHand) }));
  const [left, right] = sides.map(({ props }) => props);
  const drawn = sides.flatMap(({ side, props }) =>
    typeof props === "object" && props.kind !== "none" ? [{ side, props }] : [],
  );
  const same = drawn.length === 2 && JSON.stringify(left) === JSON.stringify(right);
  const all = [
    ...(street ? [{ props: { kind: "street" as const } }] : []),
    ...(same ? [{ props: { ...(left as CycleProps), both: 1 as const } }] : drawn),
  ];
  if (all.length) return all;
  // nothing at all: only where both sides say so, and on roads where it matters
  if (typeof left !== "object" || typeof right !== "object") return [];
  if (!MAIN.test(highway) || tags.motorroad === "yes" || tags.bicycle === "use_sidepath") return [];
  const signs = left.signs || right.signs ? { signs: 1 as const } : {};
  return [{ props: { kind: "none", ...signs } }];
}

/** From which zoom on: whole tracks first, what matters in a street last. */
const ZOOM: Record<CycleKind, number> = {
  track: 11,
  street: 11,
  shared: 11,
  lane: 12,
  advisory: 13,
  bus: 13,
  none: 13,
};
export const minZoomOf = (props: CycleProps): number => ZOOM[props.kind];

/** Metres per degree of latitude. */
const DEGREE_M = 111_200;
/** A road's stretch in `Parallel`: its first point and the one after its last. */
type Stretch = [from: number, to: number];

/**
 * Tracks that are a tag of the road and a way of their own beside it. `add` takes the road's side
 * (its line turned so that the side is on the right), `near` a way of its own, and `mapped` says
 * whether one runs along the most of it.
 */
export class Parallel {
  private static CELL_M = 200;
  private static REACH_M = 10;
  // Where the track should be: every 25 m along the road, 8 m to the right, in metres. Europe has
  // tens of millions of them, so they are bare numbers, and those of a cell a chain.
  private x = new Float64Array(1024);
  private y = new Float64Array(1024);
  private next = new Int32Array(1024);
  private hit = new Uint8Array(1024);
  private count = 0;
  private cells = new Map<number, number>();

  private static metres(lon: number, lat: number): [number, number] {
    return [lon * DEGREE_M * Math.cos((lat * Math.PI) / 180), lat * DEGREE_M];
  }
  private static cell = (v: number) => Math.floor(v / Parallel.CELL_M);
  // (both between -200,000 and 200,000)
  private static key = (cx: number, cy: number) => cx * 1_000_000 + cy;

  private point(x: number, y: number) {
    const i = this.count++;
    if (i === this.x.length) {
      const larger = <T extends Float64Array | Int32Array | Uint8Array>(old: T): T => {
        const now = new (old.constructor as new (length: number) => T)(2 * i);
        now.set(old);
        return now;
      };
      [this.x, this.y, this.next, this.hit] = [
        larger(this.x),
        larger(this.y),
        larger(this.next),
        larger(this.hit),
      ];
    }
    const key = Parallel.key(Parallel.cell(x), Parallel.cell(y));
    this.x[i] = x;
    this.y[i] = y;
    this.next[i] = this.cells.get(key) ?? -1;
    this.cells.set(key, i);
  }

  add(coords: number[]): Stretch {
    const from = this.count;
    for (let i = 2; i < coords.length; i += 2) {
      const [ax, ay] = Parallel.metres(coords[i - 2] as number, coords[i - 1] as number);
      const [bx, by] = Parallel.metres(coords[i] as number, coords[i + 1] as number);
      const length = Math.hypot(bx - ax, by - ay);
      if (!length) continue;
      const [ux, uy] = [(bx - ax) / length, (by - ay) / length];
      const steps = Math.max(1, Math.round(length / 25));
      for (let k = 0; k < steps; k++) {
        const along = ((k + 0.5) * length) / steps;
        this.point(ax + ux * along + uy * 8, ay + uy * along - ux * 8);
      }
    }
    return [from, this.count];
  }

  near(coords: number[]) {
    const { cell, key } = Parallel;
    const reach = Parallel.REACH_M;
    for (let i = 2; i < coords.length; i += 2) {
      const [ax, ay] = Parallel.metres(coords[i - 2] as number, coords[i - 1] as number);
      const [bx, by] = Parallel.metres(coords[i] as number, coords[i + 1] as number);
      const [dx, dy] = [bx - ax, by - ay];
      const square = dx * dx + dy * dy;
      for (let cx = cell(Math.min(ax, bx) - reach); cx <= cell(Math.max(ax, bx) + reach); cx++)
        for (let cy = cell(Math.min(ay, by) - reach); cy <= cell(Math.max(ay, by) + reach); cy++)
          for (let p = this.cells.get(key(cx, cy)) ?? -1; p >= 0; p = this.next[p] as number) {
            const [x, y] = [this.x[p] as number, this.y[p] as number];
            const t = square ? ((x - ax) * dx + (y - ay) * dy) / square : 0;
            const on = Math.min(1, Math.max(0, t));
            if (Math.hypot(ax + on * dx - x, ay + on * dy - y) <= reach) this.hit[p] = 1;
          }
    }
  }

  mapped([from, to]: Stretch): boolean {
    let hits = 0;
    for (let i = from; i < to; i++) hits += this.hit[i] as number;
    return hits > (to - from) / 2;
  }
}

/** `route` of the signed routes' ways, by the way's id. */
async function routesOn(relationsOpl: string): Promise<Map<number, number>> {
  const over = new Map<number, number>();
  for await (const line of lines(createReadStream(relationsOpl))) {
    if (!line) continue;
    const { f } = oplFields(line);
    const tags = parseOplTags(f.T ?? "");
    if (tags.route !== "bicycle" && tags.route !== "mtb") continue;
    const level = /^[in]cn$/.test(tags.network ?? "") ? 3 : tags.network === "rcn" ? 2 : 1;
    for (const [, way] of (f.M ?? "").matchAll(/(?:^|,)w(\d+)@/g))
      over.set(Number(way), Math.max(level, over.get(Number(way)) ?? 0));
  }
  return over;
}

async function main([relationsOpl, waysOpl, out]: string[]) {
  if (!relationsOpl || !waysOpl || !out) {
    console.error("usage: cycleways.ts <relations.opl> <ways.opl> <out dir>");
    process.exit(2);
  }
  const routes = await routesOn(relationsOpl);
  const totals = new Totals();
  const whole: Drawn<CycleProps>[] = [];
  const sides: Drawn<CycleProps>[] = [];
  /** Tracks beside a road, until it is known which are mapped on their own too. */
  const beside: { side: Side; way: Drawn<CycleProps>; points: Stretch; country?: string }[] = [];
  /** Main roads without anything, until it is known that no track is mapped beside them. */
  const bare: { way: Drawn<CycleProps>; points: Stretch[]; country?: string }[] = [];
  const parallel = new Parallel();
  /** The lines of the ways apart from a road, which may be such a track. */
  const apart: number[][] = [];
  const add = (way: Drawn<CycleProps>, side: Side | undefined) => {
    if (!side) whole.push(way);
    // (turned so that the side is on the right: the map moves the line to its right)
    else if (side === "right") sides.push(way);
    else
      sides.push({
        ...way,
        first: way.last,
        last: way.first,
        coords: reversePoints(way.coords),
      });
  };
  for await (const line of lines(createReadStream(waysOpl))) {
    if (!line) continue;
    const { id, f } = oplFields(line);
    const tags = parseOplTags(f.T ?? "");
    if (!tags.highway) continue;
    const nodes = oplNodes(f.N ?? "");
    if (!nodes) continue;
    const country = countryAt(middleOf(nodes.coords));
    const km = lengthKm(nodes.coords);
    const found = cyclewaysOf(tags, drivesOnLeft(country));
    const route = routes.get(id);
    for (const { side, props: said } of found) {
      const props = route ? { ...said, route } : said;
      const way = { props, ...nodes };
      const road = side || props.both || props.kind === "none";
      if (!road) {
        add(way, side);
        if (props.kind !== "street" || STREET.test(tags.highway)) apart.push(nodes.coords);
      } else if (props.kind === "track" || props.kind === "shared") {
        const { both, ...one } = props;
        for (const s of both ? SIDES : side ? [side] : []) {
          const coords = s === "right" ? nodes.coords : reversePoints(nodes.coords);
          const points = parallel.add(coords);
          beside.push({
            side: s,
            way: { props: one, ...nodes },
            points,
            ...(country ? { country } : {}),
          });
        }
        continue;
      } else if (props.kind === "none") {
        const points = [nodes.coords, reversePoints(nodes.coords)].map((c) => parallel.add(c));
        bare.push({ way, points, ...(country ? { country } : {}) });
        continue;
      } else add(way, side);
      totals.add(country, road ? `road ${props.kind} km` : `${props.kind} km`, km);
    }
  }
  for (const coords of apart) parallel.near(coords);
  // one road's two sides are next to each other in the list
  for (let i = 0; i < beside.length; i++) {
    const one = beside[i] as (typeof beside)[number];
    const two = beside[i + 1];
    const pair = two?.way.coords === one.way.coords ? two : undefined;
    const left = [one, ...(pair ? [pair] : [])].filter(({ points }) => !parallel.mapped(points));
    const km = lengthKm(one.way.coords);
    totals.add(one.country, left.length ? "road track km" : "mapped twice km", km);
    // (one of them against the one-way street: a line for each)
    const same = JSON.stringify(left[0]?.way.props) === JSON.stringify(left[1]?.way.props);
    if (left.length === 2 && same)
      add({ ...one.way, props: { ...one.way.props, both: 1 } }, undefined);
    else for (const { way, side } of left) add(way, side);
    if (pair) i++;
  }
  // (`cycleway=no` is right where the track is a way of its own, but the map would say "nothing")
  for (const { way, points, country } of bare) {
    const nothing = !points.some((side) => parallel.mapped(side));
    if (nothing) add(way, undefined);
    totals.add(country, nothing ? "road none km" : "none, but a track km", lengthKm(way.coords));
  }

  function* texts(features: Iterable<object>) {
    for (const f of features) yield `${JSON.stringify(f)}\n`;
  }
  const write = (name: string, features: Iterable<object>) =>
    pipeline(texts(features), createWriteStream(join(out, `${name}.geojsonl`)));
  await write("cycleways", joined(whole, minZoomOf));
  await write("sides", joined(sides, minZoomOf, true));
  const columns = ["track km", "shared km", "street km", "road track km", "road lane km"];
  columns.push("road advisory km", "road bus km", "road none km", "none, but a track km");
  columns.push("mapped twice km");
  totals.print(columns, 5);
}

if (import.meta.main) await main(process.argv.slice(2));
