// scripts/data/overture-places.sql: the Overture places OSM lacks, with DuckDB (the version
// build-overture.sh installs into data/bin; CI installs it too) on a handful of places made
// here in Overture's schema.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OVERTURE_SOURCES } from "../../../apps/web/src/place/overture.ts";
import { categoriesCsv } from "../overture-categories.ts";
import { osmPlace } from "../overture-osm.ts";

const SQL = resolve(import.meta.dirname, "../overture-places.sql");
const DUCKDB = resolve(import.meta.dirname, "../../../data/bin/duckdb");

interface Fixture {
  id: string;
  name: string;
  at: [number, number];
  hierarchy: string[];
  confidence?: number;
  country?: string;
  status?: string;
  brand?: string;
  dataset?: string;
  freeform?: string;
  website?: string;
  phone?: string;
}

const q = (s: string | undefined) => (s === undefined ? "NULL" : `'${s.replaceAll("'", "''")}'`);
const row = (p: Fixture) => `(
  ${q(p.id)},
  {'primary': ${q(p.name)}},
  {'wikidata': ${q(p.brand)}},
  {'xmin': ${p.at[0]}, 'ymin': ${p.at[1]}, 'xmax': ${p.at[0]}, 'ymax': ${p.at[1]}},
  {'primary': ${q(p.hierarchy.at(-1))}, 'hierarchy': [${p.hierarchy.map(q).join(", ")}]},
  ${p.confidence ?? 0.95},
  [${q(p.website ?? `https://example.org/${p.id}`)}],
  [${q(p.phone ?? "+49 221 1234")}],
  [{'freeform': ${q(p.freeform ?? "Hauptstraße 5")}, 'locality': 'Köln', 'postcode': '50667',
    'country': ${q(p.country ?? "DE")}}],
  [{'dataset': ${q(p.dataset ?? "meta")}}],
  ${q(p.status ?? "open")}
)`;

// Köln, Leer and expansion checks in northern Denmark and Serbia.
const PLACES: Fixture[] = [
  {
    id: "ov-near",
    name: "Fjord Bageri",
    at: [9.99899, 57.68],
    hierarchy: ["bakery"],
    country: "DK",
  },
  { id: "ov-far", name: "Havn Bageri", at: [9.99899, 57.66], hierarchy: ["bakery"], country: "DK" },
  { id: "ov-known", name: "Сунце", at: [20.45, 44.81], hierarchy: ["cafe"], country: "RS" },
  { id: "ov-bakery", name: "Пекара 1", at: [20.44, 44.81], hierarchy: ["bakery"], country: "RS" },
  {
    id: "ov-chemist",
    name: "Апотека 1",
    at: [20.4401, 44.81],
    hierarchy: ["pharmacy"],
    country: "RS",
  },
  // only Overture knows it
  {
    id: "ov-dentist",
    name: "Zahnarztpraxis Dr. Mehring",
    at: [6.958, 50.941],
    hierarchy: ["health_care", "dentist", "dental_clinic"],
    dataset: "BrightQuery",
    // the country code twice, as Overture has a fifth of the German numbers
    phone: "+4949221123456",
  },
  {
    id: "ov-pizza",
    name: "Pizzeria Bella",
    // in Leer, whose area code 0491 makes "+49 491 …" look the same: it stays
    at: [7.45, 53.23],
    hierarchy: ["food_and_drink", "restaurant", "pizza_restaurant"],
    phone: "+49491123456",
  },
  // OSM has them: the same name a bit differently, the same chain, a rare word in common
  { id: "ov-same", name: "Café Reichard", at: [6.9571, 50.9411], hierarchy: ["cafe"] },
  // in capitals, which fold to the same as OSM's spelling without the umlaut
  { id: "ov-caps", name: "ÖZLEM", at: [6.9531, 50.9431], hierarchy: ["beauty_salon"] },
  {
    id: "ov-chain",
    name: "Lidl Filiale Köln Altstadt",
    at: [6.9551, 50.9391],
    hierarchy: ["shopping", "grocery_store"],
    brand: "Q151954",
  },
  // A listing pinned kilometres from its address. Another branch shares the website and
  // postcode, but its house number only starts with the same digit.
  {
    id: "ov-misplaced",
    name: "Auto Blau",
    at: [6.958, 50.941],
    hierarchy: ["auto_dealer"],
    website: "https://example.org/blau",
    freeform: "Hauptstraße 5-9",
    dataset: "Foursquare",
  },
  // the same with the number first, as in France and Luxembourg
  {
    id: "ov-misplaced-french",
    name: "Auto Rouge",
    at: [6.958, 50.931],
    hierarchy: ["auto_dealer"],
    website: "https://example.org/rouge",
    freeform: "12 bis, Rue Haute",
    dataset: "Foursquare",
  },
  {
    id: "ov-branch",
    name: "Auto Blau",
    at: [6.965, 50.965],
    hierarchy: ["auto_dealer"],
    website: "https://example.org/blau",
    freeform: "Hauptstraße 51",
    dataset: "Foursquare",
  },
  {
    id: "ov-rare",
    name: "Physiotherapie Schwaderlapp",
    at: [6.9521, 50.9401],
    hierarchy: ["health_care", "physical_therapy"],
  },
  // OSM has it under its new name, with this one as old_name; 170 m away, where only the same
  // name (or brand) counts
  {
    id: "ov-renamed",
    name: "Schuhhaus Kleinert",
    at: [6.975, 50.955],
    hierarchy: ["shopping", "shoe_store"],
  },
  // OSM has it with this brand, no name but an official name, 170 m away
  {
    id: "ov-brand",
    name: "Kamps",
    at: [6.985, 50.955],
    hierarchy: ["food_and_drink", "bakery"],
  },
  // next door to an OSM place whose alt_name shares only the quarter's name: not OSM's
  {
    id: "ov-neighbour",
    name: "Reifendienst Ehrenfeld",
    at: [6.9201, 50.9501],
    hierarchy: ["automotive", "automotive_repair", "tire_shop"],
  },
  // A shop inside a former Real, and a restaurant named for the theatre next door.
  {
    id: "ov-locksmith",
    name: "Schlüsseldienst im Realkauf",
    at: [6.91, 50.95],
    hierarchy: ["key_and_locksmith"],
  },
  {
    id: "ov-restaurant",
    name: "Paulaner am Kom(m)ödchen",
    at: [6.9, 50.95],
    hierarchy: ["restaurant"],
  },
  // The other direction: only a fragment of a closed shop's old_name.
  { id: "ov-sun", name: "Sonne", at: [6.89, 50.95], hierarchy: ["cafe"] },
  // Containment still counts for either part of a semicolon-separated current name.
  // A second OSM object also matches by alias alone.
  { id: "ov-current", name: "Bäckerei im Blaupark", at: [6.88, 50.95], hierarchy: ["bakery"] },
  // An old name with a spelling difference still identifies the same shop.
  { id: "ov-spelling", name: "Schuhhaus Kleiner", at: [6.975, 50.955], hierarchy: ["shoe_store"] },
  // not taken: unsure (the one confidence all of Foursquare's places have), closed, abroad, a
  // dropped and an unlisted category
  {
    id: "ov-unsure",
    name: "Trafik Sieben",
    at: [6.961, 50.945],
    hierarchy: ["shopping", "tobacco_shop"],
    confidence: 0.77,
    dataset: "Foursquare",
  },
  {
    id: "ov-closed",
    name: "Alte Buchhandlung",
    at: [6.962, 50.946],
    hierarchy: ["bookstore"],
    status: "permanently_closed",
  },
  {
    id: "ov-abroad",
    name: "Boulangerie",
    at: [6.963, 50.947],
    hierarchy: ["bakery"],
    country: "FR",
  },
  {
    id: "ov-hospital",
    name: "Klinik am Dom",
    at: [6.964, 50.948],
    hierarchy: ["health_care", "hospital"],
  },
  { id: "ov-school", name: "Grundschule Nord", at: [6.965, 50.949], hierarchy: ["school"] },
  // a firm: found in search, not drawn (SEARCH_ONLY), as Sailer GmbH in Ehingen
  {
    id: "ov-factory",
    name: "Maschinenbau Fabrik GmbH",
    at: [6.9655, 50.9495],
    hierarchy: [
      "services_and_business",
      "b2b_service",
      "manufacturer",
      "machinery_and_tool_manufacturer",
      "industrial_equipment_manufacturer",
    ],
  },
  // a narrower category under a broad one is drawn; so is a trade
  {
    id: "ov-agency",
    name: "Werbeagentur Blau",
    at: [6.9665, 50.9535],
    hierarchy: ["services_and_business", "professional_service", "advertising_agency"],
  },
  {
    id: "ov-electrician",
    name: "Elektro Funke",
    at: [6.9685, 50.9545],
    hierarchy: ["services_and_business", "home_service", "electrician"],
  },
  // a dropped category below a listed one: dropped too, not drawn as its parent
  {
    id: "ov-delivery",
    name: "Lieferblitz",
    at: [6.967, 50.952],
    hierarchy: ["food_and_drink", "restaurant", "food_delivery_service"],
  },
  {
    id: "ov-render",
    name: "Rosen Apotheke",
    at: [6.982, 50.96],
    hierarchy: ["pharmacy"],
    dataset: "RenderSEO",
  },
  {
    id: "ov-bird",
    name: "Bäckerei Morgen",
    at: [6.985, 50.96],
    hierarchy: ["bakery"],
    dataset: "Birdeye",
  },
  // a source whose licence we haven't checked
  {
    id: "ov-unknown",
    name: "Bäckerei Neuland",
    at: [6.966, 50.951],
    hierarchy: ["bakery"],
    dataset: "NewSource",
  },
  // Overture's own double: the surer one stays
  {
    id: "ov-double-a",
    name: "Friseur Haarscharf",
    at: [6.97, 50.95],
    hierarchy: ["hair_salon"],
    confidence: 0.9,
  },
  {
    id: "ov-double-b",
    name: "Friseur Haarscharf",
    at: [6.9702, 50.9501],
    hierarchy: ["hair_salon"],
    confidence: 0.8,
  },
  // … but one of a narrow category beats a surer search-only one: the bank stays on the map
  {
    id: "ov-bank",
    name: "Volksbank Mitte",
    at: [6.972, 50.952],
    hierarchy: ["services_and_business", "financial_service", "bank_or_credit_union"],
    confidence: 0.8,
  },
  {
    id: "ov-bank-broad",
    name: "Volksbank Mitte",
    at: [6.9721, 50.9521],
    hierarchy: ["services_and_business", "financial_service"],
    confidence: 0.95,
  },
];

// as overture-osm.ts writes them
const OSM = [
  osmPlace({
    geometry: { type: "Point", coordinates: [6.9101, 50.95] },
    properties: { name: "Kaufland", old_name: "Real" },
  }),
  osmPlace({
    geometry: { type: "Point", coordinates: [6.9001, 50.95] },
    properties: { name: "Kabarett", alt_name: "Kom(m)ödchen" },
  }),
  osmPlace({
    geometry: { type: "Point", coordinates: [6.8901, 50.95] },
    properties: { old_name: "Einkaufszentrum Sonnenblick" },
  }),
  osmPlace({
    geometry: { type: "Point", coordinates: [6.8801, 50.95] },
    properties: { name: "Atlas; Blau" },
  }),
  osmPlace({
    geometry: { type: "Point", coordinates: [6.8802, 50.95] },
    properties: { name: "Markthalle", old_name: "Bäckerei im Blaupark" },
  }),
  osmPlace({
    geometry: { type: "Point", coordinates: [7.03, 50.941] },
    properties: {
      name: "Autohaus Schmidt",
      brand: "Auto Blau",
      "contact:website": "https://example.org/blau/",
      "addr:postcode": "50667",
      "addr:street": "Hauptstraße",
      "addr:housenumber": "5",
    },
  }),
  osmPlace({
    geometry: { type: "Point", coordinates: [7.03, 50.931] },
    properties: {
      name: "Auto Rouge",
      website: "https://example.org/rouge",
      "addr:postcode": "50667",
      "addr:street": "Rue Haute",
      "addr:housenumber": "12 bis",
    },
  }),
  // 197 and 209 m east. With cells 0.0033 degrees wide both are two columns away.
  { lon: 10.00231, lat: 57.68, name: "Fjord Bageri", names: ["Fjord Bageri"] },
  { lon: 10.00251, lat: 57.66, name: "Havn Bageri", names: ["Havn Bageri"] },
  { lon: 20.4501, lat: 44.81, name: "СУНЦЕ", names: ["СУНЦЕ"] },
  { lon: 6.957, lat: 50.941, name: "Cafe Reichard", names: ["Cafe Reichard"] },
  {
    lon: 6.955,
    lat: 50.939,
    name: "Lidl",
    names: ["Lidl"],
    brand: "Lidl",
    brand_wikidata: "Q151954",
  },
  { lon: 6.952, lat: 50.9395, name: "Praxis Schwaderlapp", names: ["Praxis Schwaderlapp"] },
  { lon: 6.953, lat: 50.943, name: "Oezlem", names: ["Oezlem"] },
  // name=Laufwerk Sneakers, old_name=Schuhhaus Kleinert
  {
    lon: 6.975,
    lat: 50.9565,
    name: "Laufwerk Sneakers",
    names: ["Laufwerk Sneakers"],
    aliases: ["Schuhhaus Kleinert"],
  },
  { lon: 6.985, lat: 50.9565, aliases: ["Kamps Bäckerei Bahnhof West"], brand: "Kamps" },
  // alt_name=Pizzakurier Ehrenfeld: a word its neighbour has too, which doesn't make it OSM's
  {
    lon: 6.92,
    lat: 50.95,
    name: "Pizzeria Roma",
    names: ["Pizzeria Roma"],
    aliases: ["Pizzakurier Ehrenfeld"],
  },
];

let dir = "";
let warnings = "";
const out = () => join(dir, "out");
const more = () => join(dir, "more");
const lines = (file: string, folder = out()) =>
  readFileSync(join(folder, file), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

describe.skipIf(!existsSync(DUCKDB))("overture-places.sql", () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "owm-overture-"));
    execFileSync("mkdir", ["-p", out(), more()]);
    const parquet = join(dir, "places.parquet");
    const limits = "SET threads = 1; SET memory_limit = '256MB';";
    const fixtures = `${limits} COPY (SELECT * FROM (VALUES ${PLACES.map(row).join(",\n")}) AS t(id, names,
      brand, bbox, taxonomy, confidence, websites, phones, addresses, sources, operating_status))
      TO '${parquet}' (FORMAT parquet);`;
    execFileSync(DUCKDB, ["-no-agent", "-bail"], { input: fixtures });
    writeFileSync(join(dir, "osm.jsonl"), `${OSM.map((o) => JSON.stringify(o)).join("\n")}\n`);
    writeFileSync(join(dir, "categories.csv"), categoriesCsv());
    const query = (folder: string, countries: string, ...boxes: string[]) => {
      const vars = [
        limits,
        `SET VARIABLE places = '${parquet}';`,
        `SET VARIABLE osm = '${join(dir, "osm.jsonl")}';`,
        `SET VARIABLE categories = '${join(dir, "categories.csv")}';`,
        `SET VARIABLE countries = [${countries}];`,
        `SET VARIABLE boxes = [[${boxes.join("],[")}]];`,
        `SET VARIABLE out = '${folder}';`,
      ].join("\n");
      return execFileSync(DUCKDB, ["-no-agent", "-bail"], {
        input: `${vars}\n${readFileSync(SQL, "utf8")}`,
        encoding: "utf8",
      });
    };
    warnings = query(out(), "'DE','NL'", "2.5,45.8,17.2,55.1");
    query(more(), "'DE','NL','DK','RS'", "-7.0,41.2,24.2,55.1", "8.0,55.2,15.3,58.1");
  });
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("keeps only what OSM lacks, of the places Overture is sure of", () => {
    const names = lines("places.geojsonl").map((f) => f.properties.name);
    expect(names.sort()).toEqual([
      "Auto Blau",
      "Bäckerei Morgen",
      "Elektro Funke",
      "Friseur Haarscharf",
      "Paulaner am Kom(m)ödchen",
      "Pizzeria Bella",
      "Reifendienst Ehrenfeld",
      "Rosen Apotheke",
      "Schlüsseldienst im Realkauf",
      "Sonne",
      "Volksbank Mitte",
      "Werbeagentur Blau",
      "Zahnarztpraxis Dr. Mehring",
    ]);
  });

  it("finds the same place up to 200 m away at the north of a larger region, in a box of its own", () => {
    const danish = lines("places.jsonl", more()).filter(
      (line) => line.content[0].country_code === "dk",
    );
    expect(danish.map((line) => line.content[0].name.name)).toEqual(["Havn Bageri"]);
  });

  it("matches Cyrillic names without merging unrelated shops with the same number", () => {
    const serbian = lines("places.jsonl", more()).filter(
      (line) => line.content[0].country_code === "rs",
    );
    expect(serbian.map((line) => line.content[0].name.name).sort()).toEqual([
      "Апотека 1",
      "Пекара 1",
    ]);
  });

  it("puts the broad categories' firms into search only", () => {
    const search = lines("places.jsonl").map((l) => l.content[0]);
    expect(search.map((c) => c.name.name).sort()).toEqual([
      "Auto Blau",
      "Bäckerei Morgen",
      "Elektro Funke",
      "Friseur Haarscharf",
      "Maschinenbau Fabrik GmbH",
      "Paulaner am Kom(m)ödchen",
      "Pizzeria Bella",
      "Reifendienst Ehrenfeld",
      "Rosen Apotheke",
      "Schlüsseldienst im Realkauf",
      "Sonne",
      "Volksbank Mitte",
      "Werbeagentur Blau",
      "Zahnarztpraxis Dr. Mehring",
    ]);
    const tag = (name: string) => {
      const c = search.find((s) => s.name.name === name);
      return `${c?.osm_key}=${c?.osm_value}`;
    };
    expect(tag("Maschinenbau Fabrik GmbH")).toBe("office=company");
    expect(tag("Werbeagentur Blau")).toBe("office=advertising_agency");
    expect(tag("Elektro Funke")).toBe("craft=electrician");
    expect(tag("Volksbank Mitte")).toBe("amenity=bank");
  });

  it("drops the misplaced listing from search and tiles but keeps the other branch", () => {
    const dealers = lines("places.jsonl")
      .map((l) => l.content[0])
      .filter((c) => c.osm_value === "car");
    expect(dealers.map((c) => c.extra["overture:id"])).toEqual(["ov-branch"]);
    const pins = lines("places.geojsonl").filter((f) => f.properties.kind === "car");
    expect(pins.map((f) => f.geometry.coordinates)).toEqual([[6.965, 50.965]]);
  });

  it("draws them as our POI kinds, with the source for the credit", () => {
    const byName = Object.fromEntries(lines("places.geojsonl").map((f) => [f.properties.name, f]));
    const dentist = byName["Zahnarztpraxis Dr. Mehring"];
    expect(dentist.geometry).toEqual({ type: "Point", coordinates: [6.958, 50.941] });
    // (no kind_detail: nothing written for what a place hasn't)
    expect(dentist.properties).toEqual({
      kind: "dentist",
      name: "Zahnarztpraxis Dr. Mehring",
      overture: "BrightQuery",
    });
    // ids that the layer's OSM places (× 10 + 1–3) never have
    expect(dentist.id % 10).toBe(4);
    expect(Number.isSafeInteger(dentist.id)).toBe(true);
    expect(byName["Pizzeria Bella"].properties).toMatchObject({
      kind: "restaurant",
      kind_detail: "pizza",
    });
  });

  it("writes Photon dump lines without an OSM id for search", () => {
    const [dentist] = lines("places.jsonl")
      .map((l) => l.content[0])
      .filter((c) => c.name.name === "Zahnarztpraxis Dr. Mehring");
    expect(dentist).toEqual({
      osm_key: "amenity",
      osm_value: "dentist",
      name: { name: "Zahnarztpraxis Dr. Mehring" },
      address: { street: "Hauptstraße 5", city: "Köln" },
      postcode: "50667",
      country_code: "de",
      centroid: [6.958, 50.941],
      importance: 0,
      extra: {
        website: "https://example.org/ov-dentist",
        phone: "+49221123456",
        "overture:id": "ov-dentist",
        "overture:source": "BrightQuery",
      },
    });
    const pizza = lines("places.jsonl").find((l) => l.content[0].name.name === "Pizzeria Bella");
    expect(pizza.content[0].extra.cuisine).toBe("pizza");
    expect(pizza.content[0].extra.phone).toBe("+49491123456");
  });

  it("leaves out a source whose licence isn't checked, and says so", () => {
    expect(warnings.trim()).toBe(
      "WARNING: left out the places of sources whose licence is unchecked: NewSource",
    );
  });

  it("counts only matches that depend on an alias, once per listing and source", () => {
    const csv = readFileSync(join(out(), "stats.csv"), "utf8").trim().split("\n");
    expect(csv[0]).toBe(
      "dataset,candidates,in_osm,doubles,added,search_only,alias_only,alias_fragment_only",
    );
    // Both Schuhhaus spellings match an alias. The three fragments stay. The bakery
    // matches both a current name and an alias, so it counts only in in_osm.
    expect(csv).toContain("meta,20,8,2,10,1,2,3");
    expect(csv).toContain("BrightQuery,1,0,0,1,0,0,0");
    expect(csv).toContain("Foursquare,3,2,0,1,0,0,0");
    expect(csv).toContain("NewSource,1,0,0,0,0,0,0");
  });
});

it("checks the same sources as the apps, which take only these from links and files", () => {
  const sql = readFileSync(SQL, "utf8");
  const list = /CREATE TABLE licensed AS SELECT unnest\(\[([^\]]*)\]\)/.exec(sql)?.[1] ?? "";
  const sources = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  expect(sources).toEqual(OVERTURE_SOURCES);
  const kotlin = readFileSync(
    resolve(
      import.meta.dirname,
      "../../../apps/android/app/src/main/java/org/openwebmap/app/core/place/Overture.kt",
    ),
    "utf8",
  );
  const android = /val OVERTURE_SOURCES = listOf\(([^)]*)\)/.exec(kotlin)?.[1] ?? "";
  expect([...android.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual(OVERTURE_SOURCES);
});
