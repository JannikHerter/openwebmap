import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { TraitId } from "@openwebmap/shared/ask";
import type { Course, Dish, Fact, Place } from "./facts.ts";
import type { Lexicon } from "./parse/rules.ts";
import { type BrandWords, foldedWords, kindsOf } from "./places.ts";

/**
 * What we know, in one SQLite file: places with their tags, and what their own websites say,
 * every fact with its page, its words and the day we read it. The build writes it, the service
 * only reads it (docs/data-sources/website-facts.md).
 */

/** Another form of the file: it has to be built again. */
const FORMAT = "2";

/**
 * `spot`: where the places of a kind are, by squares of the map, so that a look for cafés in
 * a city doesn't read its benches and trees. A big lake has spots along its edge, too.
 */
const SCHEMA = `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE place (
    id INTEGER PRIMARY KEY, ref TEXT NOT NULL UNIQUE,
    lon REAL NOT NULL, lat REAL NOT NULL, tags TEXT NOT NULL
  ) STRICT;
  CREATE TABLE kind (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE) STRICT;
  CREATE TABLE spot (
    kind INTEGER NOT NULL, square INTEGER NOT NULL, place INTEGER NOT NULL, n INTEGER NOT NULL,
    lon REAL NOT NULL, lat REAL NOT NULL, PRIMARY KEY (kind, square, place, n)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE fact (
    place INTEGER NOT NULL, type TEXT NOT NULL, trait TEXT NOT NULL, value TEXT NOT NULL,
    url TEXT NOT NULL, quote TEXT NOT NULL, seen TEXT NOT NULL,
    PRIMARY KEY (place, type, trait, value)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE dish (
    place INTEGER NOT NULL, n INTEGER NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL,
    price REAL NOT NULL, course TEXT NOT NULL, vegan INTEGER NOT NULL, vegetarian INTEGER NOT NULL,
    url TEXT NOT NULL, quote TEXT NOT NULL, seen TEXT NOT NULL,
    PRIMARY KEY (place, n)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE brand (words TEXT PRIMARY KEY, name TEXT NOT NULL, find TEXT NOT NULL)
    STRICT, WITHOUT ROWID;
`;

/** A town's names, as people who ask in our languages call it. */
const NAME = /^((alt_|short_|official_)?name|name:(de|en|nl|fr|it|cs|da|sl))$/;
export type Box = [west: number, south: number, east: number, north: number];

/** A place as the table has it, without what its website says. */
export type Row = Place & { row: number };

/** Which of a box's places are worth reading. */
type Keep = (row: number, lon: number, lat: number) => boolean;

/** A place with everything we know about it. */
export interface Known extends Place {
  facts: Fact[];
  dishes: Dish[];
}

/** The side of a square, in degrees. */
export const SQUARE = 0.01;
const BEYOND = 0.5;
const COLUMN = 100_000;
const columnOf = (lon: number) => Math.floor(lon / SQUARE) + 18_000;
const rowOf = (lat: number) => Math.floor(lat / SQUARE) + 9000;

export class Store {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();

  constructor(file: string, write = false) {
    this.db = new DatabaseSync(file, { readOnly: !write });
    if (!write) return;
    this.db.exec(SCHEMA);
    this.setMeta("format", FORMAT);
  }

  /** false: built by an older version, nothing here can read it. */
  static readable(file: string): boolean {
    const store = new Store(file);
    try {
      return store.meta("format") === FORMAT;
    } finally {
      store.close();
    }
  }

  private sql(text: string): StatementSync {
    let s = this.statements.get(text);
    if (!s) {
      s = this.db.prepare(text);
      this.statements.set(text, s);
    }
    return s;
  }

  close() {
    this.db.close();
  }

  transaction(work: () => void) {
    this.db.exec("BEGIN");
    work();
    this.db.exec("COMMIT");
  }

  setMeta(key: string, value: string) {
    this.sql("INSERT OR REPLACE INTO meta VALUES (?, ?)").run(key, value);
  }

  meta(key: string): string | undefined {
    return (
      this.sql("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined
    )?.value;
  }

  /** The box there are facts for. */
  get area(): Box {
    return JSON.parse(this.meta("area") ?? "[0,0,0,0]") as Box;
  }

  /** Where places can be: nothing outside of it is worth a look (a lake's edge can stick out). */
  private get reach(): Box {
    if (!this.reaches) {
      const [w, s, e, n] = this.meta("area") ? this.area : [-180, -90, 180, 90];
      this.reaches = [w - BEYOND, s - BEYOND, e + BEYOND, n + BEYOND];
    }
    return this.reaches;
  }
  private reaches: Box | undefined;

  add(place: Place, facts: Fact[] = [], dishes: Dish[] = []) {
    const { lastInsertRowid: id } = this.sql(
      "INSERT INTO place (ref, lon, lat, tags) VALUES (?, ?, ?, ?)",
    ).run(place.id, place.lon, place.lat, JSON.stringify(place.tags));
    const spots = [[place.lon, place.lat] as const, ...(place.edge ?? [])];
    for (const name of new Set(kindsOf(place.tags))) {
      const kind = this.kindOf(name) ?? this.addKind(name);
      for (const [n, [lon, lat]] of spots.entries())
        this.sql("INSERT INTO spot VALUES (?, ?, ?, ?, ?, ?)").run(
          kind,
          columnOf(lon) * COLUMN + rowOf(lat),
          id,
          n,
          lon,
          lat,
        );
    }
    for (const f of facts)
      this.sql("INSERT OR IGNORE INTO fact VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        id,
        f.type,
        f.type === "trait" ? f.trait : "",
        f.type === "trait" ? (f.value ? "yes" : "no") : f.value,
        f.url,
        f.quote,
        f.seen,
      );
    dishes.forEach((d, n) => {
      this.sql("INSERT INTO dish VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        id,
        n,
        d.name,
        d.text,
        d.price,
        d.course,
        d.vegan ? 1 : 0,
        d.vegetarian ? 1 : 0,
        d.url,
        d.quote,
        d.seen,
      );
    });
  }

  private readonly kinds = new Map<string, number>();
  private kindOf(name: string): number | undefined {
    if (!this.kinds.size)
      for (const { id, name } of this.sql("SELECT * FROM kind").all() as Array<{
        id: number;
        name: string;
      }>)
        this.kinds.set(name, id);
    return this.kinds.get(name);
  }
  private addKind(name: string): number {
    const id = Number(this.sql("INSERT INTO kind (name) VALUES (?)").run(name).lastInsertRowid);
    this.kinds.set(name, id);
    return id;
  }

  /** Places of these kinds in a box, without their facts. */
  find(kinds: string[], box: Box, keep?: Keep): Row[] {
    return this.rows(false, kinds, box, keep);
  }

  /** The same for several boxes, each place once. */
  findAll(kinds: string[], boxes: Box[], keep: Keep): Row[] {
    const seen = new Set<number>();
    return boxes.flatMap((box) =>
      this.find(kinds, box, (row, lon, lat) => {
        if (seen.has(row)) return false;
        seen.add(row);
        return keep(row, lon, lat);
      }),
    );
  }

  /** Points on the edge of the big ones in a box: the place, where its edge is. */
  edges(kinds: string[], box: Box): Row[] {
    return this.rows(true, kinds, box);
  }

  private rows(edge: boolean, kinds: string[], box: Box, keep?: Keep): Row[] {
    const [w, s, e, n] = this.reach;
    const [west, south] = [Math.max(box[0], w), Math.max(box[1], s)];
    const [east, north] = [Math.min(box[2], e), Math.min(box[3], n)];
    const out: Row[] = [];
    // (a place can be of two of the kinds)
    const seen = new Set<string>();
    for (const name of new Set(kinds)) {
      const kind = this.kindOf(name);
      if (kind === undefined) continue;
      for (let column = columnOf(west); column <= columnOf(east); column++) {
        const spots = this.sql(
          "SELECT place, n, lon, lat FROM spot WHERE kind = ? AND square BETWEEN ? AND ?",
        ).all(
          kind,
          column * COLUMN + rowOf(south),
          column * COLUMN + rowOf(north),
        ) as unknown as Array<{ place: number; n: number; lon: number; lat: number }>;
        for (const { place, n, lon, lat } of spots) {
          if (n > 0 !== edge) continue;
          if (lon < west || lon > east || lat < south || lat > north) continue;
          const key = `${place} ${n}`;
          if (seen.has(key) || (keep && !keep(place, lon, lat))) continue;
          seen.add(key);
          // (the tags are read last: that is most of the work)
          const { ref, tags } = this.sql("SELECT ref, tags FROM place WHERE id = ?").get(place) as {
            ref: string;
            tags: string;
          };
          const known = JSON.parse(tags) as Record<string, string>;
          out.push({ row: place, id: ref, lon, lat, tags: known });
        }
      }
    }
    return out;
  }

  /** Everything, for the evals. */
  *all(): Generator<Place> {
    for (const r of this.sql("SELECT ref, lon, lat, tags FROM place").iterate() as Iterable<
      Record<"ref" | "tags", string> & Record<"lon" | "lat", number>
    >)
      yield { id: r.ref, lon: r.lon, lat: r.lat, tags: JSON.parse(r.tags) };
  }

  byRef(ref: string): Known | undefined {
    const r = this.sql("SELECT id AS row, ref, lon, lat, tags FROM place WHERE ref = ?").get(ref) as
      | { row: number; ref: string; lon: number; lat: number; tags: string }
      | undefined;
    return (
      r && this.known({ row: r.row, id: r.ref, lon: r.lon, lat: r.lat, tags: JSON.parse(r.tags) })
    );
  }

  /** What the place's own website says. */
  known(place: Row): Known {
    const facts = (
      this.sql("SELECT * FROM fact WHERE place = ?").all(place.row) as unknown as Array<{
        type: Fact["type"];
        trait: string;
        value: string;
        url: string;
        quote: string;
        seen: string;
      }>
    ).map(
      ({ type, trait, value, url, quote, seen }): Fact =>
        type === "trait"
          ? { type, trait: trait as TraitId, value: value === "yes", url, quote, seen }
          : { type, value, url, quote, seen },
    );
    const dishes = (
      this.sql("SELECT * FROM dish WHERE place = ? ORDER BY n").all(place.row) as unknown as Array<
        Omit<Dish, "vegan" | "vegetarian"> & { vegan: number; vegetarian: number; course: Course }
      >
    ).map((d): Dish => ({ ...d, vegan: d.vegan === 1, vegetarian: d.vegetarian === 1 }));
    return { ...place, facts, dishes };
  }

  /** The dishes our menus know, folded: what makes "Maultaschen" a dish in a question. */
  private dishWords(): Set<string> {
    const rows = this.sql("SELECT DISTINCT value FROM fact WHERE type = 'mention'").all();
    return new Set((rows as Array<{ value: string }>).map((r) => r.value));
  }

  addBrand({ words, name, find }: BrandWords) {
    this.sql("INSERT INTO brand VALUES (?, ?, ?)").run(words, name, find.join());
  }

  /** What the question reader knows of this area. */
  lexicon(): Required<Lexicon> {
    const dishes = this.dishWords();
    const brands = new Map(
      (this.sql("SELECT * FROM brand").all() as unknown as Record<keyof BrandWords, string>[]).map(
        ({ words, name, find }) => [words, { name, find: find.split(",") }],
      ),
    );
    const towns = new Set<string>();
    const rows = this.sql(
      "SELECT tags FROM place WHERE id IN (SELECT place FROM spot JOIN kind ON kind.id = spot.kind WHERE name IN ('place=city', 'place=town', 'place=village', 'place=suburb', 'place=quarter'))",
    ).all() as Array<{ tags: string }>;
    for (const { tags } of rows)
      for (const [key, value] of Object.entries(JSON.parse(tags) as Record<string, string>))
        if (NAME.test(key)) for (const n of value.split(";")) towns.add(foldedWords(n));
    return {
      isDish: (word) => dishes.has(word),
      brand: (words) => brands.get(words),
      isTown: (words) => towns.has(words),
    };
  }

  counts() {
    const n = (sql: string) => (this.sql(sql).get() as { n: number }).n;
    return {
      places: n("SELECT count(*) AS n FROM place"),
      withFacts: n(
        "SELECT count(*) AS n FROM (SELECT place FROM fact UNION SELECT place FROM dish)",
      ),
      facts: n("SELECT count(*) AS n FROM fact"),
      dishes: n("SELECT count(*) AS n FROM dish"),
    };
  }
}
