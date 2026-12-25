/**
 * The ski layer's features from OSM: pistes, their areas, and lifts
 * (docs/data-sources/pistes.md). Used by build-overlays.sh:
 *
 *   node pistes.ts <relations.opl> <ways.opl> <areas.geojsonseq> <out dir>
 *
 * writes pistes.geojsonl, areas.geojsonl and lifts.geojsonl for tippecanoe, and prints what each
 * country has. ways.opl needs the node locations on the ways (`locations_on_ways=true`).
 *
 * A piste is a way, or a relation of ways (route=piste) that are often ordinary tracks, or both.
 * So the build collects per way what runs over it, draws each way once, and joins neighbouring
 * ways that say the same (transit-lines.ts does it for the lines of public transport).
 */
import { createReadStream, createWriteStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { countryAt } from "../../packages/shared/src/countries.ts";
import { geoJsonSeq, lines } from "./lines.ts";
import { chainCoords, parseOplTags, planChains } from "./transit-lines.ts";

type Tags = Record<string, string>;

/**
 * What the map draws apart. `offpiste`: a descent that is mapped, but not groomed
 * (`piste:grooming=backcountry`), or freeride: often neither patrolled nor secured. It must never
 * look like a piste, and neither must a ski tour.
 */
export type PisteKind =
  | "downhill"
  | "nordic"
  | "sled"
  | "hike"
  | "offpiste"
  | "skitour"
  | "connection"
  | "park"
  | "play";

/** `piste:type` values we draw, in this order where a way has several ("nordic;hike"). */
const KINDS: [PisteKind, string[]][] = [
  ["downhill", ["downhill"]],
  ["nordic", ["nordic"]],
  ["sled", ["sled"]],
  ["hike", ["hike", "hiking", "snowshoe"]],
  ["skitour", ["skitour"]],
  ["connection", ["connection"]],
  ["park", ["snow_park"]],
  ["play", ["playground"]],
];

/** Difficulty as the colour of the sign: 1 green, 2 blue, 3 red, 4 black. */
const LEVELS: Record<string, number> = {
  novice: 1,
  easy: 2,
  intermediate: 3,
  advanced: 4,
  // (double black in Scandinavia, orange on some maps of the Alps: black says enough)
  expert: 4,
};
const UNSECURED = new Set(["freeride", "extreme"]);

/**
 * Countries whose signs have no green: the easiest pistes are blue there (DIN 32912, ÖNORM S 4610,
 * the Swiss SKUS guidelines, Italy's D.Lgs. 40/2021). Elsewhere in Europe green is the easiest.
 */
const NO_GREEN = new Set(["at", "ch", "de", "it", "li"]);

const values = (tag: string | undefined) => (tag ?? "").split(/[;,+]/).map((v) => v.trim());
const text = (tag: string | undefined) => tag?.trim().slice(0, 100) || undefined;

/** Not there any more, not yet, or not now. */
function gone(tags: Tags): boolean {
  return (
    ["abandoned", "disused", "piste:abandoned", "piste:disused"].some((k) => tags[k] === "yes") ||
    /^(closed|abandoned|disused|proposed|construction)$/.test(tags["piste:status"] ?? "")
  );
}

export function kindOf(tags: Tags): PisteKind | undefined {
  if (gone(tags)) return undefined;
  const types = values(tags["piste:type"]);
  const kind = KINDS.find(([, names]) => names.some((n) => types.includes(n)))?.[0];
  return isSlope(kind) && unsecured(tags) ? "offpiste" : kind;
}

const isSlope = (kind: PisteKind | undefined) => kind === "downhill" || kind === "connection";

const unsecured = (tags: Tags) =>
  UNSECURED.has(tags["piste:difficulty"] ?? "") || ungroomed(tags) || tags.patrolled === "no";

const ungroomed = (tags: Tags) =>
  values(tags["piste:grooming"]).some((v) => v === "backcountry" || v === "no" || v === "none");

export interface PisteProps {
  kind: PisteKind;
  /** The sign's colour, 1 green to 4 black; none: nobody mapped it. */
  level?: number;
  /** Very easy, in a country where that is blue too. */
  novice?: 1;
  name?: string;
  ref?: string;
  lit?: 1;
  /** Cross-country: prepared for one or both styles. */
  style?: "classic" | "skating" | "both";
  ungroomed?: 1;
}

/** What the map draws of a way or area, from its own tags and those of the relations over it. */
export function pisteOf(
  own: Tags,
  relations: Tags[],
  country: string | undefined,
): PisteProps | undefined {
  if (gone(own)) return undefined;
  const over = relations.flatMap((tags) => {
    const kind = kindOf(tags);
    return kind ? [{ kind, tags }] : [];
  });
  const rank = (k: PisteKind) =>
    // (off-piste is a kind of downhill)
    k === "offpiste" ? 0 : KINDS.findIndex(([name]) => name === k);
  let kind = kindOf(own) ?? over.map((r) => r.kind).sort((a, b) => rank(a) - rank(b))[0];
  if (!kind) return undefined;
  const same = over.filter((r) => rank(r.kind) === rank(kind)).map((r) => r.tags);
  const first = (key: string) => own[key] ?? same.find((tags) => tags[key])?.[key];
  // (the way may say that it is a piste, and its relation that nobody grooms it, or the other way
  // round)
  const said = ["piste:difficulty", "piste:grooming", "patrolled"].map((k) => [k, first(k) ?? ""]);
  if (isSlope(kind) && unsecured(Object.fromEntries(said))) kind = "offpiste";

  const props: PisteProps = { kind };
  const difficulty = first("piste:difficulty") ?? "";
  // (a park or a children's slope has none)
  const level = kind === "park" || kind === "play" ? undefined : LEVELS[difficulty];
  if (level) props.level = level;
  if (level === 1 && NO_GREEN.has(country ?? "")) {
    props.level = 2;
    props.novice = 1;
  }
  // a road's or path's own name is not the piste's
  const road = own.highway || own.waterway || own.railway;
  const names = (keys: string[], tags: Tags) => keys.map((k) => text(tags[k])).find(Boolean);
  const all = (key: "name" | "ref") => {
    const mine = names([`piste:${key}`, ...(road ? [] : [key])], own);
    if (mine) return mine;
    const theirs = new Set(same.map((tags) => names([`piste:${key}`, key], tags)).filter(Boolean));
    return [...theirs].slice(0, 3).join(" · ") || undefined;
  };
  const name = all("name");
  const ref = all("ref");
  if (name) props.name = name;
  if (ref && ref !== name) props.ref = ref;
  if (first("piste:lit") === "yes") props.lit = 1;
  const grooming = { "piste:grooming": first("piste:grooming") ?? "" };
  if (kind === "nordic") {
    const styles = values(grooming["piste:grooming"]);
    const classic = styles.includes("classic");
    const skating = styles.includes("skating") || styles.includes("skate");
    if (classic || skating)
      props.style = classic && skating ? "both" : classic ? "classic" : "skating";
  }
  // (what an off-piste descent or a ski tour is says it already)
  if (kind !== "offpiste" && kind !== "skitour" && ungroomed(grooming)) props.ungroomed = 1;
  return props;
}

export type LiftKind =
  | "cable_car"
  | "gondola"
  | "mixed_lift"
  | "chair_lift"
  | "funicular"
  | "drag_lift"
  | "magic_carpet";

const LIFTS: Record<string, LiftKind> = {
  cable_car: "cable_car",
  gondola: "gondola",
  mixed_lift: "mixed_lift",
  chair_lift: "chair_lift",
  drag_lift: "drag_lift",
  "t-bar": "drag_lift",
  "j-bar": "drag_lift",
  platter: "drag_lift",
  rope_tow: "drag_lift",
  magic_carpet: "magic_carpet",
};

export interface LiftProps {
  kind: LiftKind;
  /** Pulls people over snow: of no use to anybody on foot. */
  snow?: 1;
  /** Mapped as closed in summer. */
  winter?: 1;
  name?: string;
  ref?: string;
  /** People per cabin or chair. */
  seats?: number;
  minutes?: number;
}

/** "5", "4.5", "4,5" or "5:30" (minutes:seconds) → whole minutes. */
export function minutesOf(value: string | undefined): number | undefined {
  const m = /^(\d{1,2})(?:[.,](\d{1,2})|:([0-5]\d))?\s*(?:min(?:utes)?)?$/.exec(
    value?.trim() ?? "",
  );
  if (!m) return undefined;
  const all = Number(m[1]) + (m[2] ? Number(`0.${m[2]}`) : m[3] ? Number(m[3]) / 60 : 0);
  return all > 0 && all <= 60 ? Math.max(1, Math.round(all)) : undefined;
}

/** A lift for people; not one for goods, a zip line, a station, or one that is gone. */
export function liftOf(tags: Tags): LiftProps | undefined {
  const kind = tags.railway === "funicular" ? "funicular" : LIFTS[tags.aerialway ?? ""];
  if (!kind || gone(tags)) return undefined;
  const closed = (key: string) => tags[key] === "no" || tags[key] === "private";
  if (closed("access") || closed("aerialway:access")) return undefined;
  if (/freight|goods|industrial|military/.test(tags.usage ?? "")) return undefined;
  if (tags.service) return undefined; // a funicular's siding or yard
  const props: LiftProps = { kind };
  if (kind === "drag_lift" || kind === "magic_carpet") props.snow = 1;
  else if (tags["aerialway:summer:access"] === "no" || tags.seasonal === "winter") props.winter = 1;
  const name = text(tags.name);
  const ref = text(tags.ref);
  if (name) props.name = name;
  if (ref && ref !== name) props.ref = ref;
  const seats = Number(tags["aerialway:occupancy"]);
  if (Number.isInteger(seats) && seats > 0 && seats <= 250 && !props.snow) props.seats = seats;
  const minutes = minutesOf(tags["aerialway:duration"]);
  if (minutes) props.minutes = minutes;
  return props;
}

/** From which zoom on: what somebody looks for from afar first, what is short last. */
const PISTE_ZOOM: Record<PisteKind, number> = {
  downhill: 9,
  nordic: 10,
  sled: 11,
  hike: 11,
  offpiste: 11,
  skitour: 11,
  connection: 12,
  park: 12,
  play: 13,
};
export const minZoomOf = (props: PisteProps | LiftProps): number =>
  props.kind in PISTE_ZOOM
    ? // (drawn like a ski tour where nobody prepares it)
      PISTE_ZOOM[
        "ungroomed" in props && props.kind === "nordic" ? "skitour" : (props.kind as PisteKind)
      ]
    : props.kind === "magic_carpet"
      ? 13
      : props.kind === "drag_lift"
        ? 11
        : 9;

/** One way with what is drawn of it. */
export interface Drawn<P> {
  props: P;
  /** The OSM nodes at its ends. */
  first: number;
  last: number;
  /** lon, lat, lon, lat, … */
  coords: number[];
}

/** GeoJSON lines, one for all ways in a row that say the same. */
export function* joined<P extends PisteProps | LiftProps>(ways: Drawn<P>[]) {
  const groups = new Map<string, Drawn<P>[]>();
  for (const way of ways) {
    const key = JSON.stringify(way.props);
    const group = groups.get(key);
    if (group) group.push(way);
    else groups.set(key, [way]);
  }
  for (const group of groups.values()) {
    const { props } = group[0] as Drawn<P>;
    const ends = group.map(({ first, last }, i) => ({ id: i + 1, first, last }));
    for (const { path, seed } of planChains(ends)) {
      const flat = chainCoords(path, seed, (id) => (group[id - 1] as Drawn<P>).coords);
      const coordinates: [number, number][] = [];
      for (let i = 0; i < flat.length; i += 2)
        coordinates.push([flat[i] as number, flat[i + 1] as number]);
      yield {
        type: "Feature",
        tippecanoe: { minzoom: minZoomOf(props) },
        geometry: { type: "LineString", coordinates },
        properties: props,
      };
    }
  }
}

/** OPL fields after the id: `Tk=v Mw1@` → { T: "k=v", M: "w1@" }. */
export function oplFields(line: string): { id: number; f: Record<string, string> } {
  const [id = "", ...rest] = line.split(" ");
  const f: Record<string, string> = {};
  for (const part of rest) if (part) f[part[0] as string] = part.slice(1);
  return { id: Number(id.slice(1)), f };
}

/** `n1x7.1y46.2,n2x7.2y46.3` → its ends and coordinates; nodes the extract lacks are left out. */
export function oplNodes(text: string): Omit<Drawn<never>, "props"> | undefined {
  const coords: number[] = [];
  let first = 0;
  let last = 0;
  for (const m of text.matchAll(/n(\d+)x(-?[\d.]+)y(-?[\d.]+)/g)) {
    last = Number(m[1]);
    first ||= last;
    coords.push(Number(m[2]), Number(m[3]));
  }
  return coords.length >= 4 ? { first, last, coords } : undefined;
}

function lengthKm(coords: number[]): number {
  let km = 0;
  for (let i = 2; i < coords.length; i += 2) {
    const [x1, y1, x2, y2] = coords.slice(i - 2, i + 2) as [number, number, number, number];
    const x = (x2 - x1) * Math.cos(((y1 + y2) * Math.PI) / 360);
    km += Math.hypot(x, y2 - y1) * 111.2;
  }
  return km;
}

/** What each country has, for the build's log and the docs. */
class Totals {
  private rows = new Map<string, Record<string, number>>();
  add(country: string | undefined, column: string, amount: number) {
    for (const key of [country ?? "–", "all"]) {
      const row = this.rows.get(key) ?? {};
      row[column] = (row[column] ?? 0) + amount;
      this.rows.set(key, row);
    }
  }
  print() {
    const columns = ["downhill km", "with difficulty", "nordic km", "sled km", "hike km"];
    columns.push("offpiste km", "skitour km", "connection km", "lifts", "for walkers");
    console.log(`| country | ${columns.join(" | ")} |`);
    console.log(`|---|${columns.map(() => "---:|").join("")}`);
    const size = (r: Record<string, number>) => (r["downhill km"] ?? 0) + (r["nordic km"] ?? 0);
    for (const [country, row] of [...this.rows].sort(([, a], [, b]) => size(b) - size(a))) {
      const share = (100 * (row["with difficulty"] ?? 0)) / (row["downhill km"] || 1);
      const cells = columns.map((c) =>
        c === "with difficulty" ? `${Math.round(share)} %` : Math.round(row[c] ?? 0),
      );
      console.log(`| ${country} | ${cells.join(" | ")} |`);
    }
  }
}

async function main([relationsOpl, waysOpl, areasGeojson, out]: string[]) {
  if (!relationsOpl || !waysOpl || !areasGeojson || !out) {
    console.error("usage: pistes.ts <relations.opl> <ways.opl> <areas.geojsonseq> <out dir>");
    process.exit(2);
  }
  const over = new Map<number, Tags[]>();
  for await (const line of lines(createReadStream(relationsOpl))) {
    if (!line) continue;
    const { f } = oplFields(line);
    const tags = parseOplTags(f.T ?? "");
    // (a multipolygon's ways are the edge of an area)
    if (tags.type === "multipolygon" || tags.type === "site" || !kindOf(tags)) continue;
    for (const [, id] of (f.M ?? "").matchAll(/(?:^|,)w(\d+)@/g)) {
      const list = over.get(Number(id));
      if (list) list.push(tags);
      else over.set(Number(id), [tags]);
    }
  }

  const totals = new Totals();
  const pistes: Drawn<PisteProps>[] = [];
  const lifts: Drawn<LiftProps>[] = [];
  for await (const line of lines(createReadStream(waysOpl))) {
    if (!line) continue;
    const { id, f } = oplFields(line);
    const tags = parseOplTags(f.T ?? "");
    const relations = over.get(id) ?? [];
    if (!relations.length && !tags["piste:type"] && !tags.aerialway && !tags.railway) continue;
    const nodes = oplNodes(f.N ?? "");
    if (!nodes) continue;
    const middle = 2 * Math.floor(nodes.coords.length / 4);
    const country = countryAt([nodes.coords[middle] as number, nodes.coords[middle + 1] as number]);
    const lift = liftOf(tags);
    if (lift) {
      lifts.push({ props: lift, ...nodes });
      totals.add(country, "lifts", 1);
      if (!lift.snow && !lift.winter) totals.add(country, "for walkers", 1);
    }
    // an area's edge: drawn as an area (below)
    if (tags.area === "yes") continue;
    const piste = pisteOf(tags, relations, country);
    if (!piste) continue;
    pistes.push({ props: piste, ...nodes });
    const km = lengthKm(nodes.coords);
    totals.add(country, `${piste.kind} km`, km);
    if (piste.kind === "downhill" && piste.level) totals.add(country, "with difficulty", km);
  }

  async function* areas() {
    for await (const f of geoJsonSeq<{
      geometry?: { type: string; coordinates: [number, number][][][] };
      properties: Tags;
    }>(createReadStream(areasGeojson as string))) {
      const { "@type": type, "@id": _, ...tags } = f.properties;
      // a closed way without area=yes is a loop
      if (f.geometry?.type !== "MultiPolygon" || (type === "way" && tags.area !== "yes")) continue;
      const at = f.geometry.coordinates[0]?.[0]?.[0];
      const props = pisteOf(tags, [], at && countryAt(at));
      if (!props) continue;
      yield `${JSON.stringify({
        type: "Feature",
        tippecanoe: { minzoom: Math.max(12, minZoomOf(props)) },
        geometry: f.geometry,
        properties: props,
      })}\n`;
    }
  }
  const write = (name: string, features: AsyncIterable<string> | Iterable<string>) =>
    pipeline(features, createWriteStream(join(out, `${name}.geojsonl`)));
  function* texts(features: Iterable<object>) {
    for (const f of features) yield `${JSON.stringify(f)}\n`;
  }
  await write("pistes", texts(joined(pistes)));
  await write("lifts", texts(joined(lifts)));
  await write("areas", areas());
  totals.print();
}

if (import.meta.main) await main(process.argv.slice(2));
