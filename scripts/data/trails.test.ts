import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Tags } from "./osm-ways.ts";
import { gradeOf, placeOf, trailOf } from "./trails.ts";

// Ways and places as they are in OSM (their numbers in front), without what says nothing here.
describe("how hard a path is", () => {
  it.each<[string, Tags, ReturnType<typeof trailOf>]>([
    ["w24750046", { highway: "path", foot: "yes", sac_scale: "alpine_hiking" }, { grade: 4 }],
    [
      "w25652192, hard to find",
      { highway: "path", sac_scale: "demanding_mountain_hiking", trail_visibility: "horrible" },
      { grade: 3, faint: 1 },
    ],
    [
      "w24058319, with a rope",
      {
        highway: "path",
        sac_scale: "demanding_mountain_hiking",
        safety_rope: "yes",
        trail_visibility: "excellent",
      },
      { grade: 3, ropes: 1 },
    ],
    [
      "w27849892, closed while birds breed",
      {
        highway: "path",
        sac_scale: "hiking",
        "access:conditional": "no @ (Mar 1 - Sep 30)",
        trail_visibility: "intermediate",
      },
      { grade: 1, closed: 1 },
    ],
    [
      "advice against it in winter is no ban",
      { highway: "path", sac_scale: "hiking", "access:conditional": "discouraged @ (Dec-May)" },
      { grade: 1 },
    ],
    [
      "w26710488, a via ferrata without a hiking grade",
      { highway: "via_ferrata", name: "Klettersteig Sagzahn", via_ferrata_scale: "2" },
      { ferrata: 1, scale: "K2", name: "Klettersteig Sagzahn" },
    ],
    [
      "w26731914",
      {
        highway: "via_ferrata",
        name: "Seebener Klettersteig (E)",
        sac_scale: "difficult_alpine_hiking",
        via_ferrata_scale: "5",
      },
      { grade: 6, ferrata: 1, scale: "K5", name: "Seebener Klettersteig (E)" },
    ],
    // nobody noted it: that is not the same as easy
    ["w22407846", { highway: "path", trail_visibility: "horrible" }, undefined],
    ["a value nobody defined", { highway: "path", sac_scale: "unknown" }, undefined],
    // easier than T1, and T1 would be wrong
    ["a promenade", { highway: "path", sac_scale: "strolling" }, undefined],
    ["a private path", { highway: "path", sac_scale: "hiking", access: "private" }, undefined],
    [
      "private, but not for people on foot",
      { highway: "track", sac_scale: "hiking", access: "private", foot: "yes" },
      { grade: 1 },
    ],
    ["one that is gone", { "abandoned:highway": "path", sac_scale: "hiking" }, undefined],
    ["one being built", { highway: "construction", sac_scale: "hiking" }, undefined],
    ["a closed one", { highway: "path", sac_scale: "hiking", disused: "yes" }, undefined],
  ])("%s", (_, tags, props) => expect(trailOf(tags)).toEqual(props));

  it("takes the hardest of several", () => {
    expect(gradeOf("hiking;mountain_hiking")).toBe(2);
    expect(gradeOf("T4")).toBe(4);
  });
});

describe("huts, shelters and drinking water", () => {
  it.each<[string, Tags, ReturnType<typeof placeOf>]>([
    [
      "n33519409",
      { tourism: "alpine_hut", name: "Gippelhütte", ele: "1499", seasonal: "summer" },
      { kind: "alpine_hut", name: "Gippelhütte" },
    ],
    [
      "n95823780, an inn too",
      { amenity: "restaurant", tourism: "alpine_hut", name: "Almgasthof Buchacker" },
      { kind: "alpine_hut", name: "Almgasthof Buchacker" },
    ],
    ["a club's own", { tourism: "wilderness_hut", access: "private" }, undefined],
    [
      "n322154322",
      { amenity: "shelter", bench: "yes", shelter_type: "weather_shelter" },
      { kind: "shelter" },
    ],
    ["a shelter without a type", { amenity: "shelter" }, { kind: "shelter" }],
    ["n619160994, a bus stop", { amenity: "shelter", shelter_type: "public_transport" }, undefined],
    [
      "n2083542741, a bus stop without a type",
      { amenity: "shelter", bus: "yes", highway: "bus_stop", public_transport: "platform" },
      undefined,
    ],
    ["one for cows", { amenity: "shelter", shelter_type: "field_shelter" }, undefined],
    ["n10", { amenity: "drinking_water" }, { kind: "drinking_water" }],
    [
      "n276519550, off in winter",
      { amenity: "drinking_water", name: "St. Wendelin", seasonal: "yes" },
      { kind: "drinking_water", name: "St. Wendelin", seasonal: 1 },
    ],
    [
      "n276719094, a spring that runs dry",
      { natural: "spring", drinking_water: "yes", intermittent: "yes" },
      { kind: "drinking_water", seasonal: 1, spring: 1 },
    ],
    // not to drink, or nobody says that it is
    ["n289108143", { natural: "spring", drinking_water: "no" }, undefined],
    ["a spring", { natural: "spring" }, undefined],
    ["n299031844", { amenity: "fountain", drinking_water: "conditional" }, undefined],
    ["a tap with a sign", { amenity: "drinking_water", "drinking_water:legal": "no" }, undefined],
    ["a dry one", { amenity: "drinking_water", drinking_water: "no" }, undefined],
    ["a broken one", { amenity: "drinking_water", operational_status: "closed" }, undefined],
    // a detail of something else
    ["a campsite", { tourism: "camp_site", drinking_water: "yes" }, undefined],
  ])("%s", (_, tags, props) => expect(placeOf(tags)).toEqual(props));
});

it("writes joined lines, wider under a signed route, and points for tippecanoe", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-trails-"));
  try {
    const file = (name: string) => join(dir, name);
    writeFileSync(
      file("relations.opl"),
      "r1 Troute=hiking,network=rwn,type=route Mw2@\nr2 Troute=bicycle,network=ncn Mw1@\n",
    );
    const way = (id: number, tags: string, nodes: [number, number, number][]) =>
      `w${id} T${tags} N${nodes.map(([n, x, y]) => `n${n}x${x}y${y}`).join(",")}\n`;
    writeFileSync(
      file("ways.opl"),
      way(1, "highway=path,sac_scale=hiking", [
        [1, 11.0, 47.0],
        [2, 11.01, 47.0],
      ]) +
        way(2, "highway=path,sac_scale=hiking", [
          [2, 11.01, 47.0],
          [3, 11.02, 47.0],
        ]) +
        way(3, "highway=path,sac_scale=hiking", [
          [4, 11.0, 47.1],
          [1, 11.0, 47.0],
        ]) +
        way(4, "highway=path", [
          [1, 11.0, 47.0],
          [9, 11.0, 46.9],
        ]),
    );
    const place = (properties: object, geometry: object) =>
      `\x1e${JSON.stringify({ type: "Feature", geometry, properties })}\n`;
    writeFileSync(
      file("places.geojsonseq"),
      place(
        { "@type": "way", "@id": 5, tourism: "alpine_hut", name: "Hütte", building: "yes" },
        {
          type: "MultiPolygon",
          coordinates: [
            [
              [
                [11, 47],
                [11.002, 47],
                [11.002, 47.002],
                [11, 47.002],
                [11, 47],
              ],
            ],
          ],
        },
      ),
    );
    const log = execFileSync(process.execPath, [
      join(import.meta.dirname, "trails.ts"),
      file("relations.opl"),
      file("ways.opl"),
      file("places.geojsonseq"),
      dir,
    ]).toString();
    const read = (name: string) =>
      readFileSync(file(name), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    const trails = read("trails.geojsonl");
    expect(trails.map((f) => [f.properties, f.geometry.coordinates.length])).toEqual([
      [{ grade: 1 }, 3],
      [{ grade: 1, route: 2 }, 2],
    ]);
    expect(trails[0].tippecanoe).toEqual({ minzoom: 12 });
    expect(read("places.geojsonl")).toEqual([
      {
        type: "Feature",
        tippecanoe: { minzoom: 10 },
        geometry: { type: "Point", coordinates: [11.001, 47.001] },
        properties: { kind: "alpine_hut", name: "Hütte" },
      },
    ]);
    expect(log).toMatch(/\| at \| 13 \|/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
