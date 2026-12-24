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

const SCHEMA = `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE place (
    id INTEGER PRIMARY KEY, ref TEXT NOT NULL UNIQUE,
    lon REAL NOT NULL, lat REAL NOT NULL, tags TEXT NOT NULL
  ) STRICT;
  CREATE VIRTUAL TABLE at USING rtree (id, west, east, south, north);
  CREATE VIRTUAL TABLE edge USING rtree (id, west, east, south, north, +place INTEGER);
  CREATE TABLE kind (kind TEXT NOT NULL, place INTEGER NOT NULL, PRIMARY KEY (kind, place))
    STRICT, WITHOUT ROWID;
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

/** A place with everything we know about it. */
export interface Known extends Place {
  facts: Fact[];
  dishes: Dish[];
}

const params = (n: number) => Array(n).fill("?").join(",");

export class Store {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();

  constructor(file: string, write = false) {
    this.db = new DatabaseSync(file, { readOnly: !write });
    if (write) this.db.exec(SCHEMA);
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

  add(place: Place, facts: Fact[] = [], dishes: Dish[] = []) {
    const { lastInsertRowid: id } = this.sql(
      "INSERT INTO place (ref, lon, lat, tags) VALUES (?, ?, ?, ?)",
    ).run(place.id, place.lon, place.lat, JSON.stringify(place.tags));
    this.sql("INSERT INTO at VALUES (?, ?, ?, ?, ?)").run(
      id,
      place.lon,
      place.lon,
      place.lat,
      place.lat,
    );
    for (const [lon, lat] of place.edge ?? [])
      this.sql("INSERT INTO edge (west, east, south, north, place) VALUES (?, ?, ?, ?, ?)").run(
        lon,
        lon,
        lat,
        lat,
        id,
      );
    for (const kind of new Set(kindsOf(place.tags)))
      this.sql("INSERT INTO kind VALUES (?, ?)").run(kind, id);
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

  /** Places of these kinds in a box, without their facts. */
  find(kinds: string[], box: Box): Row[] {
    return this.rows("at", "at.id", kinds, box);
  }

  /** Points on the edge of the big ones in a box: the place, where its edge is. */
  edges(kinds: string[], box: Box): Row[] {
    return this.rows("edge", "edge.place", kinds, box);
  }

  private rows(
    table: "at" | "edge",
    id: string,
    kinds: string[],
    [west, south, east, north]: Box,
  ): Row[] {
    if (!kinds.length) return [];
    const at = table === "at" ? "p.lon, p.lat" : "edge.west AS lon, edge.south AS lat";
    const rows = this.sql(
      `SELECT p.id AS row, p.ref, ${at}, p.tags FROM ${table}
       JOIN place p ON p.id = ${id}
       WHERE west >= ? AND east <= ? AND south >= ? AND north <= ?
         AND EXISTS (SELECT 1 FROM kind k WHERE k.place = ${id} AND k.kind IN (${params(kinds.length)}))`,
    ).all(west, east, south, north, ...kinds) as Array<{
      row: number;
      ref: string;
      lon: number;
      lat: number;
      tags: string;
    }>;
    return rows.map((r) => ({
      row: r.row,
      id: r.ref,
      lon: r.lon,
      lat: r.lat,
      tags: JSON.parse(r.tags) as Record<string, string>,
    }));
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
      "SELECT tags FROM place JOIN kind ON kind.place = place.id WHERE kind IN ('place=city', 'place=town', 'place=village', 'place=suburb', 'place=quarter')",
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
