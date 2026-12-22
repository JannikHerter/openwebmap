import { describe, expect, it } from "vitest";
import {
  type Candidate,
  matchNames,
  type OsmWorship,
  SOURCES,
  wikidata,
  worshipName,
} from "./worship-names.ts";

describe("worshipName", () => {
  it("takes the building's name out of a title", () => {
    const names = {
      "Kapelle St. Erhard [§ 28 DSchG]": "Kapelle St. Erhard",
      "Kath. Pfarrkirche St. Blasius, Kirchstraße 3": "Kath. Pfarrkirche St. Blasius",
      "Kirche St. Nicolai mit Ausstattung": "Kirche St. Nicolai",
      "Wendelinskapelle. Kleiner Massivbau": "Wendelinskapelle",
      "Evang. Kirche Pflummern": "Evang. Kirche Pflummern",
      "So genannte Riedkapelle": "Riedkapelle",
      "Dom St. Blasien": "Dom St. Blasien",
      "Kapelle bei der Ziegelhütte": "Kapelle bei der Ziegelhütte",
    };
    for (const [title, name] of Object.entries(names)) expect(worshipName(title)).toBe(name);
  });

  it("leaves out what isn't a church, or only says that it is one", () => {
    for (const title of [
      "Domäne Maßhalderbuch",
      "Pfarrhaus der Kirche St. Martin",
      "Ehemalige Kapelle St. Anna",
      "Klosterruine",
      "Dorpsschool en kapel",
      "Kapellenweg 9",
      "Inschrifttafel in der Kapelle",
      "Hofkapelle und Mühle des Großjockenhofs",
      "Kapelle",
      "Kleine Wegkapelle",
      "Veldkapel uit 1850",
    ])
      expect(worshipName(title), title).toBeUndefined();
  });

  it("takes a bare dedication only from a source that lists churches", () => {
    expect(worshipName("St. Martin (Ulm)")).toBeUndefined();
    expect(worshipName("St. Martin (Ulm)", true)).toBe("St. Martin");
  });
});

describe("the sources", () => {
  it("reads Wikidata's CSV, in the language of the municipality", () => {
    const csv = [
      "i,c,lang,de,nl,fr,it,mul",
      'http://www.wikidata.org/entity/Q1,Point(4.5 50.5),fr,,Sint-Rochuskerk,"Église Saint-Roch, Ath",,',
      "http://www.wikidata.org/entity/Q2,Point(4.6 50.6),fr,,Sint-Annakerk,,,",
      "http://www.wikidata.org/entity/Q3,Point(4.7 50.7),,,Sint-Annakerk,,,",
    ].join("\r\n");
    expect(wikidata(csv, ["nl", "fr"])).toEqual([
      { name: "Église Saint-Roch", source: "wikidata", at: [4.5, 50.5], qid: "Q1" },
      { name: "Sint-Annakerk", source: "wikidata", at: [4.7, 50.7], qid: "Q3" },
    ]);
  });

  it("reads a monument list's outlines", () => {
    const json = JSON.stringify({
      features: [
        {
          geometry: { type: "Polygon", coordinates: [square(9.3, 48.2)] },
          properties: { info: "Kapelle St. Erhard [§ 28 DSchG]" },
        },
        {
          geometry: { type: "Polygon", coordinates: [square(9.4, 48.2)] },
          properties: { info: "Rathaus" },
        },
      ],
    });
    const read = SOURCES["de-bw.json"]?.(json) ?? [];
    expect(read).toMatchObject([{ name: "Kapelle St. Erhard", source: "de-bw" }]);
    expect(read[0]?.rings).toHaveLength(1);
  });
});

/** An outline of about 11 × 11 m with its south-west corner there. */
const square = (x: number, y: number, d = 0.0001) => [
  [x, y],
  [x + d * 1.5, y],
  [x + d * 1.5, y + d],
  [x, y + d],
  [x, y],
];
const place = (osm: string, at: number[], more: Partial<OsmWorship> = {}): OsmWorship => ({
  osm,
  named: false,
  at,
  shrine: false,
  ...more,
});
const entry = (name: string, at: number[], more: Partial<Candidate> = {}): Candidate => ({
  name,
  source: "wikidata",
  at,
  ...more,
});
/** So many metres north of the church at 48° N. */
const north = (m: number) => [9, 48 + m / 110_574];

describe("matchNames", () => {
  it("takes the entry OSM links first, then the outline, then the point next to it", () => {
    const linked = entry("Linked", [10, 50], { qid: "Q1" });
    const point = entry("Point", north(5), { qid: "Q2" });
    const outline = entry("Outline", north(12), { source: "de-bw", rings: [square(9, 48.0001)] });
    const at = north(0);
    const name = (o: OsmWorship, ...entries: Candidate[]) => matchNames([o], entries)[0]?.name;
    expect(name(place("W1", at, { qid: "Q1" }), point, outline, linked)).toBe("Linked");
    expect(name(place("W1", at), point, outline, linked)).toBe("Outline");
    expect(name(place("W1", at), point, linked)).toBe("Point");
    expect(name(place("W1", at), entry("Far", north(60)))).toBeUndefined();
  });

  it("doesn't give a church's name to the chapel beside it", () => {
    const church = place("W1", north(0), { named: true });
    const chapel = place("W2", north(30));
    expect(matchNames([church, chapel], [entry("Church", north(2))])).toEqual([]);
    // nor one that OSM links from the church, however near
    const linked = entry("Church", north(29), { qid: "Q1" });
    expect(matchNames([{ ...church, qid: "Q1" }, chapel], [linked])).toEqual([]);
  });

  it("leaves out a building whose church OSM has as a point in it, with its name", () => {
    const building = place("W1", north(0), { rings: [square(8.9999, 47.9999, 0.0002)] });
    const point = place("N1", north(3), { named: true });
    const entries = [entry("Church", north(0), { qid: "Q1" })];
    expect(matchNames([building, point], entries)).toEqual([]);
    expect(matchNames([{ ...building, qid: "Q1" }, point], entries)).toEqual([]);
  });

  it("names a shrine only by its own entry, and never what has a name", () => {
    const entries = [entry("Kapelle St. Anna", north(1), { qid: "Q1" })];
    expect(matchNames([place("N1", north(0), { shrine: true })], entries)).toEqual([]);
    expect(matchNames([place("N1", [9, 48], { shrine: true, qid: "Q1" })], entries)).toEqual([
      { osm: "N1", name: "Kapelle St. Anna", source: "wikidata", lon: 9, lat: 48, wikidata: "Q1" },
    ]);
    expect(matchNames([place("N1", north(0), { named: true, qid: "Q1" })], entries)).toEqual([]);
  });
});
