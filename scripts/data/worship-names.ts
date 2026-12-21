/**
 * Names for the places of worship OSM has without one: from Wikidata and the official monument
 * lists (docs/data-sources/worship-names.md). A chapel without a name isn't drawn on the map;
 * with its name from here it is (extra-pois.ts).
 *
 *   node worship-names.ts <osm.geojsonseq> <folder of the sources> > names.jsonl
 *
 * Input: osmium export (`@type`/`@id`) of `amenity=place_of_worship`, and the sources as
 * build-worship-names.sh downloads them. Output: one WorshipName a line. A name in OSM always
 * wins: named places only take part so that a source's entry isn't given to their neighbour.
 */
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Input, pointOf } from "./extra-pois.ts";
import { geoJsonSeq } from "./lines.ts";

type Position = number[];
type Mapped = { at: Position; rings?: Position[][] };

export interface WorshipName {
  /** "N123", "W123", "R123" */
  osm: string;
  name: string;
  /** which source knows it: "wikidata", or a monument list's id (SOURCES) */
  source: string;
  /** where it is, and OSM's `wikidata=*`: for the search, which doesn't have most of these
   *  places (geocoder's names.rs) */
  lon: number;
  lat: number;
  wikidata?: string;
}

/** An entry of a source. */
export interface Candidate {
  name: string;
  source: string;
  at: Position;
  /** the building's outer rings, when the source has them */
  rings?: Position[][];
  /** Wikidata's id, to match OSM's `wikidata=*` */
  qid?: string;
}

/** An OSM place of worship. */
export interface OsmWorship {
  osm: string;
  named: boolean;
  at: Position;
  rings?: Position[][];
  qid?: string;
  /** a shrine, a cross or a grotto: near a church, but not the church */
  shrine: boolean;
}

// ---- names ----

/** Says that the name is a place of worship's, in the region's languages. At the end of a word:
 *  a "Kapellenweg" or a "Kirchengemeinde" is no church. */
const WORSHIP =
  /(?:kirche|kirchlein|kirchle|kapelle|kapellchen|kapellele|käppele|münster|(?<!\p{L})dom|basilika|kathedrale|synagoge|moschee|kerk|kerkje|kapel|kapelletje|kapelleke|basiliek|kathedraal|moskee|église|chapelle|basilique|cathédrale|collégiale|\btemple|mosquée|chiesa|cappella|oratorio|basilica|baselgia)(?!\p{L})/iu;
/** "St. Martin", "Heilig Geist", "Sankt Anna": the usual title of a church's Wikidata entry. */
const DEDICATION =
  /^(st\.|ste\.|sankt|sint|saint|sainte|san|santa|santo|hl\.|heilig|mariä|maria|unsere liebe|onze|notre)[\s-]/i;
/** Something at or about a church, or no longer one. */
const NOT_WORSHIP =
  /pfarrh|pfarrsch|pfarrg|pastorat|pastorie|presbyt|cure\b|gemeindeh|kirchhof|kerkhof|kirchenmauer|kirchturm|kirchenruine|ruine|gasthaus|wohnhaus|schule|mesner|küster|kaplanei|friedhof(?!s?kapelle|s?kirche)|begraafplaats|cimetière|bodendenkmal|kloster(?!kirche|kapelle)|abtei(?!kirche)|abdij(?!kerk)|abbaye|couvent|monast|stift\b|ehem\b|ehemal|former|ancien|voormalig|profaniert|früher|\bturm\b|bildstock|schuur| en \p{L}*kapel|woning|\bhuis\b|huizen|klooster|^bei der|bzw|ausstattung|abgegangen|inschrift|gemeentehuis|orgel|glocke|ensemble|siedlung|straße|kreuzweg|#/iu;
/** A name of these words only says what the icon says. */
const BARE = new Set(
  (
    "kirche kapelle feldkapelle wegkapelle wegekapelle flurkapelle hofkapelle hauskapelle " +
    "weilerkapelle privatkapelle ortskapelle dorfkapelle waldkapelle bergkapelle kleine alte neue neugotische " +
    "barocke gotische pfarrkirche filialkirche dorfkirche synagoge moschee kerk kerkje kapel " +
    "kapelletje wegkapel wegkapelletje pijlerkapel pijlerkapelletje hoekkapel gevelkapel " +
    "veldkapel hoevekapel neogotische neogotisch bakstenen parochiekerk dorpskerk église " +
    "chapelle paroissiale temple chiesa cappella oratorio flur und van uit gedateerd"
  ).split(" "),
);

/** The name to show from a source's title, or undefined when it isn't one of a church. */
export function worshipName(title: string, dedication = false): string | undefined {
  // what else belongs to the monument: "Kirche St. Nicolai mit Ausstattung"
  // (and "Wegkapelle. Kleiner Massivbau", but not "Evang. Kirche")
  const [building = ""] = title.split(
    /[\r\n,;:]| mit | met | avec | bestehend | und ehem| und (?=\p{L}*(?:mühle|kreuz|haus|denkmal)(?!\p{L}))|(?<=\p{Ll}{7})\. /iu,
  );
  if (NOT_WORSHIP.test(building)) return undefined;
  const name = building
    // "St. Martin (Ulm)", "Kapelle St. Erhard [§ 28 DSchG]"
    .replace(/\s*[[(].*$/, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s.–-]+|[\s.–-]+$|^(sog\.|so genannte[rs]?|sogenannte[rs]?)\s*/gi, "");
  if (name.length < 4 || name.length > 60) return undefined;
  // the thing itself, not what it is at: "Inschrifttafel in der Kapelle"
  const [thing = ""] = name.split(/ (?:bei|vor|neben|an|am|in|im|bij|aan) /);
  if (!WORSHIP.test(thing) && !(dedication && DEDICATION.test(name))) return undefined;
  const words = name.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
  if (words.every((w) => BARE.has(w) || /^\d+$/.test(w))) return undefined;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// ---- sources ----

type Row = Record<string, string>;

/** The outer rings of a polygon, undefined for any other geometry. */
function outerRings(g: Input["geometry"]): Position[][] | undefined {
  if (g?.type === "Polygon") return [(g.coordinates as Position[][])[0] ?? []];
  if (g?.type === "MultiPolygon")
    return (g.coordinates as Position[][][]).map((rings) => rings[0] ?? []);
  return undefined;
}

/** The entries of a monument list's GeoJSON; `title` gives the name's text, if it is a church. */
function monuments(
  source: string,
  json: string,
  title: (p: Record<string, unknown>) => unknown,
): Candidate[] {
  const { features } = JSON.parse(json) as { features: Input[] };
  return features.flatMap((f) => {
    const text = title(f.properties ?? {});
    const name = typeof text === "string" ? worshipName(text) : undefined;
    if (!name || !f.geometry) return [];
    const at = pointOf(f.geometry);
    const rings = outerRings(f.geometry);
    return at ? [{ name, source, at, ...(rings ? { rings } : {}) }] : [];
  });
}

/** Wikidata's religious buildings of a country (build-worship-names.sh's query), as CSV. */
export function wikidata(csv: string, languages: string[]): Candidate[] {
  const [head, ...rows] = csvRows(csv);
  return rows.flatMap((cells) => {
    const row: Row = Object.fromEntries((head ?? []).map((key, i) => [key, cells[i] ?? ""]));
    const [, lon, lat] = /\(([-\d.]+) ([-\d.]+)\)/.exec(row.c ?? "") ?? [];
    const qid = /Q\d+$/.exec(row.i ?? "")?.[0];
    // the municipality's language ("Sint-Rochuskerk" isn't what a Walloon village calls its
    // church), and only when that isn't known the country's
    const label =
      row.lang && row[row.lang] !== undefined
        ? row[row.lang] || row.mul
        : languages.map((l) => row[l]).find(Boolean) || row.mul;
    const name = label ? worshipName(label, true) : undefined;
    if (!name || !qid || !lon || !lat) return [];
    return [{ name, source: "wikidata", at: [Number(lon), Number(lat)], qid }];
  });
}

/** The cells of a CSV text (RFC 4180: quoted cells may hold commas and line ends). */
function csvRows(csv: string): string[][] {
  const rows: string[][] = [[]];
  for (const m of csv.matchAll(/("(?:[^"]|"")*"|[^,\r\n]*)(,|\r?\n|$)/g)) {
    const [, cell = "", end] = m;
    rows.at(-1)?.push(cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell);
    if (end === "") break;
    if (end !== ",") rows.push([]);
  }
  return rows.filter((r) => r.length > 1);
}

/** The files of build-worship-names.sh, and how to read each. */
export const SOURCES: Record<string, (text: string) => Candidate[]> = {
  "wikidata-de.csv": (t) => wikidata(t, ["de"]),
  "wikidata-at.csv": (t) => wikidata(t, ["de"]),
  "wikidata-ch.csv": (t) => wikidata(t, ["de", "fr", "it"]),
  "wikidata-li.csv": (t) => wikidata(t, ["de"]),
  "wikidata-lu.csv": (t) => wikidata(t, ["fr", "de"]),
  "wikidata-be.csv": (t) => wikidata(t, ["nl", "fr", "de"]),
  "wikidata-nl.csv": (t) => wikidata(t, ["nl"]),
  // Baden-Württemberg: a free text that starts with the building's name
  "de-bw.json": (t) => monuments("de-bw", t, (p) => p.info),
  "de-sh.json": (t) => monuments("de-sh", t, (p) => p.LayerName === "Baudenkmal" && p.Ansprache),
  "be-vlg.json": (t) => monuments("be-vlg", t, (p) => p.naam),
};

// ---- OSM ----

const SHRINES = new Set(["wayside_shrine", "shrine", "cross", "wayside_cross", "lourdes_grotto"]);

export function osmWorship(f: Input): OsmWorship | undefined {
  const tags = f.properties ?? {};
  const at = pointOf(f.geometry);
  const type = { node: "N", way: "W", relation: "R" }[String(tags["@type"])];
  if (tags.amenity !== "place_of_worship" || !at || !type) return undefined;
  const rings = outerRings(f.geometry);
  const qid = /^Q\d+/.exec(String(tags.wikidata ?? ""))?.[0];
  return {
    osm: `${type}${tags["@id"]}`,
    named: Object.keys(tags).some((k) => k === "name" || k.startsWith("name:")),
    at,
    ...(rings ? { rings } : {}),
    ...(qid ? { qid } : {}),
    shrine: SHRINES.has(String(tags.place_of_worship)),
  };
}

// ---- matching ----

/** A monument list's outline is the building's; a Wikidata point is often only near it. */
const MAX_M = { outline: 15, point: 40 };

/** Metres east and north of `from`. */
function offset(from: Position, to: Position): [number, number] {
  const [x0 = 0, y0 = 0] = from;
  const [x1 = 0, y1 = 0] = to;
  return [(x1 - x0) * 111_320 * Math.cos((y0 * Math.PI) / 180), (y1 - y0) * 110_574];
}

/** Metres from a point to an area (0 inside it), or to a point. */
function distance(p: Position, rings: Position[][] | undefined, at: Position): number {
  if (!rings) return Math.hypot(...offset(p, at));
  let best = Number.POSITIVE_INFINITY;
  for (const ring of rings) {
    let inside = false;
    const points = ring.map((q) => offset(p, q));
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = points[i - 1] ?? [0, 0];
      const [bx, by] = points[i] ?? [0, 0];
      if (ay > 0 !== by > 0 && (ax * by - bx * ay) / (by - ay) > 0) inside = !inside;
      const [dx, dy] = [bx - ax, by - ay];
      const length = dx * dx + dy * dy;
      const t = length ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length)) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
    if (inside) return 0;
  }
  return best;
}

/** How far two things are apart: from the one's middle to the other, either way round (0: one
 *  is in the other). */
const gap = (a: Mapped, b: Mapped): number =>
  Math.min(distance(a.at, b.rings, b.at), distance(b.at, a.rings, a.at));

/** Things by place, to look up those around a point (cells of about 400 m). */
class Grid<T extends { at: Position }> {
  private readonly cells = new Map<string, T[]>();
  constructor(items: T[]) {
    for (const item of items) {
      const key = this.cell(item.at).join();
      const cell = this.cells.get(key);
      if (cell) cell.push(item);
      else this.cells.set(key, [item]);
    }
  }
  private cell([lon = 0, lat = 0]: Position): [number, number] {
    return [Math.floor(lon / 0.006), Math.floor(lat / 0.004)];
  }
  near(at: Position): T[] {
    const [x, y] = this.cell(at);
    return [-1, 0, 1].flatMap((i) =>
      [-1, 0, 1].flatMap((j) => this.cells.get(`${x + i},${y + j}`) ?? []),
    );
  }
}

/**
 * The names of the unnamed places: by OSM's `wikidata=*` first, then the monument list's entry
 * at the building, then the Wikidata entry next to it. By position, an entry only names the
 * place of worship nearest to it, whether that one has a name or not: else the chapel beside a
 * church got the church's.
 */
export function matchNames(places: OsmWorship[], candidates: Candidate[]): WorshipName[] {
  const byQid = new Map(candidates.flatMap((c) => (c.qid ? [[c.qid, c] as const] : [])));
  const tagged = new Set(places.flatMap((o) => o.qid ?? []));
  const osm = new Grid(places);
  // (an entry OSM links from a place is that place's)
  const entries = new Grid(candidates.filter((c) => !c.qid || !tagged.has(c.qid)));

  const nearest = (o: OsmWorship): Candidate | undefined => {
    const near = entries.near(o.at).flatMap((c) => {
      const d = gap(c, o);
      if (d > (c.rings ? MAX_M.outline : MAX_M.point)) return [];
      if (osm.near(c.at).some((other) => other !== o && gap(c, other) <= d)) return [];
      return [{ c, d }];
    });
    near.sort((a, b) => Number(!a.c.rings) - Number(!b.c.rings) || a.d - b.d);
    return near[0]?.c;
  };

  return places.flatMap((o) => {
    // (nor a church OSM has twice, once with its name: the building and a point in it)
    if (o.named || osm.near(o.at).some((other) => other.named && gap(o, other) === 0)) return [];
    const c = (o.qid && byQid.get(o.qid)) || (o.shrine ? undefined : nearest(o));
    if (!c) return [];
    const [lon = 0, lat = 0] = o.at;
    const known = { osm: o.osm, name: c.name, source: c.source, lon, lat };
    return [o.qid ? { ...known, wikidata: o.qid } : known];
  });
}

if (import.meta.main) {
  const [osmFile = "", folder = ""] = process.argv.slice(2);
  const candidates: Candidate[] = [];
  for (const [file, read] of Object.entries(SOURCES)) {
    const path = join(folder, file);
    if (!existsSync(path)) {
      console.error(`${file}: missing, left out`);
      continue;
    }
    const found = read(readFileSync(path, "utf8"));
    console.error(`${file}: ${found.length} names`);
    for (const c of found) candidates.push(c);
  }
  // the region's extract joins the countries': an object on a border comes twice
  const places = new Map<string, OsmWorship>();
  for await (const f of geoJsonSeq<Input>(createReadStream(osmFile))) {
    const place = osmWorship(f);
    if (place) places.set(place.osm, place);
  }
  const names = matchNames([...places.values()], candidates);
  for (const n of names) process.stdout.write(`${JSON.stringify(n)}\n`);
  const counts = Object.entries(Object.groupBy(names, (n) => n.source));
  const unnamed = [...places.values()].filter((o) => !o.named).length;
  console.error(
    `${names.length} of ${unnamed} unnamed places of worship named: ` +
      counts.map(([source, l]) => `${source} ${l?.length}`).join(", "),
  );
}
