/**
 * How hard paths are, and the huts, shelters and drinking water along them, from OSM
 * (docs/data-sources/trails.md). Used by build-overlays.sh:
 *
 *   node trails.ts <relations.opl> <ways.opl> <places.geojsonseq> <out dir>
 *
 * writes trails.geojsonl and places.geojsonl for tippecanoe, and prints what each country has.
 * ways.opl needs the node locations on the ways (`locations_on_ways=true`), relations.opl has the
 * signed hiking routes: their lines are drawn over these, so what runs under one is drawn wider.
 *
 * Only paths whose difficulty somebody noted are in the tiles. Most have none, and the map must
 * not make them look easy.
 */
import { createReadStream, createWriteStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { countryAt } from "../../packages/shared/src/countries.ts";
import { type Input, NAME_KEYS, pointOf } from "./extra-pois.ts";
import { geoJsonSeq, lines } from "./lines.ts";
import {
  type Drawn,
  joined,
  lengthKm,
  middleOf,
  oplFields,
  oplNodes,
  routesOn,
  type Tags,
  Totals,
} from "./osm-ways.ts";
import { parseOplTags } from "./transit-lines.ts";

/** The SAC hiking scale, T1 to T6. */
const GRADES: Record<string, number> = {
  hiking: 1,
  mountain_hiking: 2,
  demanding_mountain_hiking: 3,
  alpine_hiking: 4,
  demanding_alpine_hiking: 5,
  difficult_alpine_hiking: 6,
};

export interface TrailProps {
  /** T1 to T6; none: nobody noted it (only on a via ferrata). */
  grade?: number;
  /** A climbing route with fixed steel ropes. */
  ferrata?: 1;
  /** How hard it is: Hüsler's "K1" to "K6", with "+" or "-". */
  scale?: string;
  /** A via ferrata's. */
  name?: string;
  /** Hard to see on the ground. */
  faint?: 1;
  /** Ropes, chains, rungs or a ladder at a hard spot. */
  ropes?: 1;
  /** Closed at some times (in winter, at night). */
  closed?: 1;
  /** A signed route runs here: 3 international or national, 2 regional, 1 local. */
  route?: number;
}

const yes = (value: string | undefined) => value !== undefined && value !== "no";
/** Not there any more, or not in use. */
const gone = (tags: Tags) =>
  yes(tags.disused) ||
  yes(tags.abandoned) ||
  /^(closed|broken)/.test(tags.operational_status ?? "");
/** Not for everybody. A word about people on foot counts more than one about all. */
const forbidden = (tags: Tags) => /^(no|private|customers)$/.test(tags.foot ?? tags.access ?? "");

/** `highway` of a way that is not there yet, or no longer. */
const NOT_THERE = /^(construction|proposed|planned|disused|abandoned|razed)$/;

/** The hardest grade a way says ("hiking;mountain_hiking", "T3"). */
export function gradeOf(value: string | undefined): number | undefined {
  const grades = (value ?? "").split(";").map((v) => {
    const said = v.trim();
    return GRADES[said] ?? Number(/^T([1-6])$/i.exec(said)?.[1] ?? 0);
  });
  return Math.max(...grades) || undefined;
}

/** What the map says of a path; undefined: nobody noted how hard it is, or it is closed. */
export function trailOf(tags: Tags): TrailProps | undefined {
  if (!tags.highway || NOT_THERE.test(tags.highway) || gone(tags) || forbidden(tags))
    return undefined;
  const ferrata = tags.highway === "via_ferrata";
  const grade = gradeOf(tags.sac_scale);
  if (!grade && !ferrata) return undefined;
  const props: TrailProps = {};
  if (grade) props.grade = grade;
  if (ferrata) {
    props.ferrata = 1;
    // (0 is a path with a rope: it says so below)
    const scale = /^K?([1-6][+-]?)$/i.exec(tags.via_ferrata_scale?.trim() ?? "")?.[1];
    if (scale) props.scale = `K${scale}`;
    const name = tags.name?.trim().slice(0, 100);
    if (name) props.name = name;
  }
  if (/^(bad|very_bad|poor|low|horrible|no)$/.test(tags.trail_visibility ?? "")) props.faint = 1;
  const aids = ["assisted_trail", "safety_rope", "rungs", "ladder", "via_ferrata_scale"];
  if (!ferrata && aids.some((key) => yes(tags[key]))) props.ropes = 1;
  const times = `${tags["access:conditional"] ?? ""};${tags["foot:conditional"] ?? ""}`;
  if (/(^|;)\s*(no|private)\s*@/.test(times)) props.closed = 1;
  return props;
}

export type PlaceKind = "alpine_hut" | "wilderness_hut" | "shelter" | "drinking_water";

export interface PlaceProps {
  kind: PlaceKind;
  /** Drinking water that is not there all year. */
  seasonal?: 1;
  /** Drinking water of a spring. */
  spring?: 1;
  [name: `name${string}`]: string;
}

/** What helps somebody on foot against rain; not a bus stop, and not one for animals. */
const SHELTERS = /^(basic_hut|lean_to|weather_shelter|picnic_shelter|rock_shelter|gazebo)$/;
const isStop = (tags: Tags) =>
  yes(tags.public_transport) || yes(tags.bus) || yes(tags.tram) || !!tags.highway || !!tags.railway;

function placeKind(tags: Tags): PlaceKind | undefined {
  if (tags.tourism === "alpine_hut" || tags.tourism === "wilderness_hut") return tags.tourism;
  if (tags.amenity === "shelter") {
    const type = tags.shelter_type;
    return (type ? SHELTERS.test(type) : !isStop(tags)) ? "shelter" : undefined;
  }
  // (`drinking_water=yes` is also a detail of campsites and restaurants)
  const water =
    tags.amenity === "drinking_water"
      ? (tags.drinking_water ?? "yes")
      : tags.natural === "spring" ||
          /^(water_tap|water_well|drinking_fountain)$/.test(tags.man_made ?? "") ||
          /^(fountain|water_point|watering_place)$/.test(tags.amenity ?? "")
        ? tags.drinking_water
        : undefined;
  return water === "yes" && tags["drinking_water:legal"] !== "no" ? "drinking_water" : undefined;
}

export function placeOf(tags: Tags): PlaceProps | undefined {
  const kind = placeKind(tags);
  if (!kind || gone(tags) || forbidden(tags)) return undefined;
  const props: PlaceProps = { kind };
  for (const key of NAME_KEYS) {
    const name = tags[key]?.trim().slice(0, 100);
    if (name) props[key as "name"] = name;
  }
  if (kind === "drinking_water") {
    if (yes(tags.seasonal) || yes(tags.intermittent)) props.seasonal = 1;
    if (tags.natural === "spring") props.spring = 1;
  }
  return props;
}

export const TRAILS_FROM = 12;
/** From which zoom on: huts first, they are what a tour is planned by. */
const PLACE_ZOOM: Record<PlaceKind, number> = {
  alpine_hut: 10,
  wilderness_hut: 12,
  shelter: 13,
  drinking_water: 13,
};

async function main([relationsOpl, waysOpl, placesGeojson, out]: string[]) {
  if (!relationsOpl || !waysOpl || !placesGeojson || !out) {
    console.error("usage: trails.ts <relations.opl> <ways.opl> <places.geojsonseq> <out dir>");
    process.exit(2);
  }
  const routes = await routesOn(relationsOpl, ["hiking", "foot"]);
  const totals = new Totals();
  const trails: Drawn<TrailProps>[] = [];
  for await (const line of lines(createReadStream(waysOpl))) {
    if (!line) continue;
    const { id, f } = oplFields(line);
    const props = trailOf(parseOplTags(f.T ?? ""));
    const nodes = props && oplNodes(f.N ?? "");
    if (!nodes) continue;
    const country = countryAt(middleOf(nodes.coords));
    const km = lengthKm(nodes.coords);
    totals.add(country, props.ferrata ? "via ferrata km" : `T${props.grade} km`, km);
    if (props.faint) totals.add(country, "faint km", km);
    if (props.ropes) totals.add(country, "ropes km", km);
    const route = routes.get(id);
    trails.push({ props: route ? { ...props, route } : props, ...nodes });
  }

  function* texts(features: Iterable<object>) {
    for (const f of features) yield `${JSON.stringify(f)}\n`;
  }
  async function* places() {
    for await (const f of geoJsonSeq<Input>(createReadStream(placesGeojson as string))) {
      const props = placeOf((f.properties ?? {}) as Tags);
      const at = props && pointOf(f.geometry);
      if (!at) continue;
      totals.add(countryAt(at as [number, number]), props.kind, 1);
      yield `${JSON.stringify({
        type: "Feature",
        tippecanoe: { minzoom: PLACE_ZOOM[props.kind] },
        geometry: { type: "Point", coordinates: at },
        properties: props,
      })}\n`;
    }
  }
  const write = (name: string, features: AsyncIterable<string> | Iterable<string>) =>
    pipeline(features, createWriteStream(join(out, `${name}.geojsonl`)));
  await write("trails", texts(joined(trails, () => TRAILS_FROM)));
  await write("places", places());
  const grades = [1, 2, 3, 4, 5, 6].map((n) => `T${n} km`);
  const columns = [...grades, "via ferrata km", "faint km", "ropes km"];
  totals.print([...columns, ...Object.keys(PLACE_ZOOM)], grades.length);
}

if (import.meta.main) await main(process.argv.slice(2));
