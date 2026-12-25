import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cyclewaysOf, Parallel } from "./cycleways.ts";
import type { Tags } from "./osm-ways.ts";

/** "right lane own", "both none signs": what is drawn of a way, in short. */
const drawn = (tags: Tags, leftHand = false) =>
  cyclewaysOf(tags, leftHand).map(({ side, props: { kind, both, ...rest } }) =>
    [side ?? (both ? "both" : "along"), kind, ...Object.keys(rest)].join(" "),
  );

// Ways as they are in OSM (their numbers in front), without the tags that say nothing about bikes.
describe("what is there for bikes", () => {
  it.each<[string, Tags, string[]]>([
    // ways of their own
    ["a Dutch cycle track", { highway: "cycleway", foot: "yes" }, ["along track"]],
    [
      "w5017077, one sign for both",
      { highway: "path", bicycle: "designated", foot: "designated", segregated: "no" },
      ["along shared"],
    ],
    [
      "a path with a half for each",
      { highway: "path", bicycle: "designated", foot: "designated", segregated: "yes" },
      ["along track"],
    ],
    [
      "w9646821, a farm track",
      { highway: "track", bicycle: "designated", foot: "yes", motor_vehicle: "no" },
      ["along shared farm"],
    ],
    [
      "w114724696, a road without cars",
      { highway: "service", bicycle: "designated", foot: "designated", motor_vehicle: "no" },
      ["along shared"],
    ],
    [
      "w145086261, one for buses",
      { highway: "service", bicycle: "designated", bus: "designated", motor_vehicle: "no" },
      ["both bus"],
    ],
    [
      "w1098126261, a trail for mountain bikes",
      { highway: "path", bicycle: "designated", foot: "no", "mtb:scale": "2" },
      [],
    ],
    // roads
    [
      "w5123402, a cycle street",
      { highway: "residential", bicycle_road: "yes", cyclestreet: "yes", cycleway: "no" },
      ["along street"],
    ],
    [
      "a field track that is a cycle street",
      { highway: "track", bicycle: "designated", bicycle_road: "yes" },
      ["along street"],
    ],
    [
      "w5123405, a lane on the right",
      {
        highway: "secondary",
        "cycleway:left": "no",
        "cycleway:right": "lane",
        "cycleway:right:lane": "exclusive",
        oneway: "yes",
      },
      ["right lane own"],
    ],
    [
      "w27467056, lanes that cars may use",
      { highway: "tertiary", "cycleway:both": "lane", "cycleway:both:lane": "advisory" },
      ["both advisory"],
    ],
    [
      "w24045236, a track on one side, a lane on the other",
      {
        highway: "residential",
        "cycleway:left": "track",
        "cycleway:right": "lane",
        "cycleway:right:lane": "advisory",
      },
      ["left track", "right advisory"],
    ],
    [
      "w122797417, a lane, and a track that is a way of its own",
      {
        highway: "primary",
        "cycleway:left": "lane",
        "cycleway:left:lane": "exclusive",
        "cycleway:right": "separate",
      },
      ["left lane own"],
    ],
    [
      "w4065573, the bus lane",
      { highway: "primary", "cycleway:left": "no", "cycleway:right": "share_busway" },
      ["right bus"],
    ],
    [
      "w4257835, a pavement for both",
      { highway: "secondary", bicycle: "yes", "sidewalk:right:bicycle": "designated" },
      ["right shared"],
    ],
    // one-way streets
    [
      "w9397866, a lane against it",
      { highway: "residential", cycleway: "opposite_lane", oneway: "yes" },
      ["left lane against"],
    ],
    [
      "w23978323, one each way",
      {
        highway: "residential",
        "cycleway:left": "lane",
        "cycleway:left:lane": "exclusive",
        "cycleway:left:oneway": "-1",
        "cycleway:right": "lane",
        "cycleway:right:lane": "advisory",
        oneway: "yes",
      },
      ["left lane against own", "right advisory"],
    ],
    ["the plain tag: where cars drive", { ...road("yes"), cycleway: "lane" }, ["right lane"]],
    ["a street in both directions", { ...road(), cycleway: "lane" }, ["both lane"]],
    ["mapped against its direction", { ...road("-1"), cycleway: "lane" }, ["left lane"]],
    [
      "w4394410, bikes may go against it, without a lane",
      { highway: "residential", cycleway: "opposite", oneway: "yes" },
      [],
    ],
  ])("%s", (_, tags, expected) => {
    expect(drawn(tags)).toEqual(expected);
  });

  it("knows on which side they drive", () => {
    expect(drawn({ ...road("yes"), cycleway: "lane" }, true)).toEqual(["left lane"]);
    expect(drawn({ ...road("yes"), cycleway: "opposite_track" }, true)).toEqual([
      "right track against",
    ]);
  });

  it("says that there is nothing only where somebody said so, for both sides", () => {
    const main = { highway: "primary" };
    // w5123401
    expect(drawn({ ...main, "cycleway:both": "no" })).toEqual(["along none"]);
    expect(drawn({ ...main, cycleway: "no" })).toEqual(["along none"]);
    // w13900513: a painted bike is no lane
    const signs = { "cycleway:both": "shared_lane", "cycleway:both:lane": "pictogram" };
    expect(drawn({ ...main, ...signs })).toEqual(["along none signs"]);
    // nobody said anything, or only about one side
    expect(drawn(main)).toEqual([]);
    expect(drawn({ ...main, "cycleway:right": "no" })).toEqual([]);
    expect(drawn({ ...main, "cycleway:left": "no", "cycleway:right": "separate" })).toEqual([]);
    // in a quiet street it is no news, and on some roads nobody may ride
    expect(drawn({ highway: "residential", cycleway: "no" })).toEqual([]);
    expect(drawn({ ...main, cycleway: "no", motorroad: "yes" })).toEqual([]);
    expect(drawn({ ...main, cycleway: "no", bicycle: "use_sidepath" })).toEqual([]);
  });

  it("leaves out what nobody may use", () => {
    expect(drawn({ highway: "cycleway", access: "private" })).toEqual([]);
    expect(drawn({ highway: "cycleway", bicycle: "dismount" })).toEqual([]);
    expect(drawn({ highway: "construction", cycleway: "lane" })).toEqual([]);
    expect(drawn({ highway: "cycleway", access: "no", bicycle: "designated" })).toEqual([
      "along track",
    ]);
  });
});

function road(oneway?: string): Tags {
  return { highway: "tertiary", ...(oneway ? { oneway } : {}) };
}

/** A point some metres east and north of 52° N 5° E. */
const at = (x: number, y: number): [number, number] => [
  5 + x / (111_200 * Math.cos((52 * Math.PI) / 180)),
  52 + y / 111_200,
];

it("finds the way of its own beside a road, on its side only", () => {
  const parallel = new Parallel();
  const north = [...at(0, 0), ...at(0, 900)];
  const right = parallel.add(north);
  const left = parallel.add([...at(0, 900), ...at(0, 0)]);
  const across = parallel.add([...at(-500, 450), ...at(500, 450)]);
  parallel.near([...at(9, -50), ...at(10, 700)]);
  expect(parallel.mapped(right)).toBe(true);
  expect(parallel.mapped(left)).toBe(false);
  expect(parallel.mapped(across)).toBe(false);
});

it("writes each thing once, a side's line with the side on its right", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-cycleways-"));
  try {
    const line = (...points: [number, number][]) =>
      points.map(([x, y], i) => `n${1000 * x + y + i + 1}x${at(x, y).join("y")}`).join(",");
    const ways = [
      // a street with a lane on its left, in two ways that make one line
      `w1 Thighway=residential,cycleway:left=lane N${line([0, 0], [0, 100])}`,
      `w2 Thighway=residential,cycleway:left=lane N${line([0, 100], [0, 200]).replace(/^n\d+/, "n102")}`,
      // a road whose right track is a way of its own too, and a bare one beside a track
      `w3 Thighway=primary,cycleway:both=track N${line([500, 0], [500, 300])}`,
      `w4 Thighway=cycleway N${line([509, 0], [509, 300])}`,
      `w5 Thighway=primary,cycleway=no N${line([519, 0], [519, 300])}`,
      `w6 Thighway=primary,cycleway=no N${line([900, 0], [900, 300])}`,
      // the same beside a cycle street of its own
      `w8 Thighway=primary,cycleway=no N${line([1500, 0], [1500, 300])}`,
      `w10 Thighway=cycleway,bicycle_road=yes N${line([1509, 0], [1509, 300])}`,
      // w18960864: a track on each side of a one-way street, the left one against it
      `w7 Thighway=tertiary,oneway=yes,cycleway:both=track,cycleway:left:oneway=-1 N${line([1200, 0], [1200, 300])}`,
    ];
    writeFileSync(join(dir, "ways.opl"), `${ways.join("\n")}\n`);
    writeFileSync(join(dir, "relations.opl"), "r1 Troute=bicycle,network=rcn Mw4@,w9@forward\n");
    const script = join(import.meta.dirname, "cycleways.ts");
    const args = [script, join(dir, "relations.opl"), join(dir, "ways.opl"), dir];
    const table = execFileSync(process.execPath, args, { encoding: "utf8" });
    const read = (name: string) =>
      readFileSync(join(dir, `${name}.geojsonl`), "utf8")
        .trim()
        .split("\n")
        .map((text) => JSON.parse(text));
    expect(read("cycleways").map((f) => f.properties)).toEqual([
      { kind: "track", route: 2 },
      { kind: "street" },
      { kind: "none" },
    ]);
    const sides = read("sides");
    expect(sides.map((f) => f.properties)).toEqual([
      { kind: "lane" },
      { kind: "track" },
      { kind: "track" },
      { kind: "track", against: 1 },
    ]);
    // on the left of a road to the north the line runs south, on the right north
    const south = sides.map(
      ({ geometry: { coordinates } }) => coordinates.at(-1)[1] < coordinates[0][1],
    );
    expect(south).toEqual([true, true, false, true]);
    expect(sides[0].geometry.coordinates).toHaveLength(3);
    expect(table).toContain("| nl |");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
