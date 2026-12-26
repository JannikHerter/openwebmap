import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { joined, oplNodes } from "./osm-ways.ts";
import { liftOf, minutesOf, minZoomOf, pisteOf } from "./pistes.ts";

const downhill = (tags: Record<string, string> = {}) => ({ "piste:type": "downhill", ...tags });

describe("pistes", () => {
  it("has the colour of the country's sign", () => {
    const level = (difficulty: string, country: string) => {
      const p = pisteOf(downhill({ "piste:difficulty": difficulty }), [], country);
      return [p?.level, p?.novice];
    };
    expect(level("novice", "fr")).toEqual([1, undefined]);
    // no green signs there: blue, and the card says "very easy"
    expect(level("novice", "at")).toEqual([2, 1]);
    expect(level("easy", "at")).toEqual([2, undefined]);
    expect(level("intermediate", "ch")).toEqual([3, undefined]);
    expect(level("expert", "no")).toEqual([4, undefined]);
    // not mapped, or nothing we know: no colour is made up
    expect(pisteOf(downhill(), [], "at")).toEqual({ kind: "downhill" });
    expect(level("schwierig", "at")).toEqual([undefined, undefined]);
  });

  it("never takes what isn't secured for a piste", () => {
    for (const tags of [
      { "piste:difficulty": "freeride" },
      { "piste:difficulty": "extreme" },
      { "piste:difficulty": "advanced", "piste:grooming": "backcountry" },
      { "piste:grooming": "no" },
      { patrolled: "no" },
    ] as Record<string, string>[])
      expect(pisteOf(downhill(tags), [], "at")?.kind).toBe("offpiste");
    expect(pisteOf({ "piste:type": "skitour" }, [downhill()], "at")?.kind).toBe("skitour");
    expect(pisteOf({ "piste:type": "connection", "piste:grooming": "no" }, [], "at")?.kind).toBe(
      "offpiste",
    );
    // the way says one half, its route the other
    const wild = downhill({ "piste:grooming": "backcountry" });
    expect(pisteOf(downhill(), [wild], "at")?.kind).toBe("offpiste");
    const track = { highway: "track", patrolled: "no" };
    expect(pisteOf(track, [downhill({ "piste:difficulty": "easy" })], "at")?.kind).toBe("offpiste");
    // a groomed piste that such a route uses too stays one
    expect(pisteOf(downhill({ "piste:grooming": "classic" }), [wild], "at")?.kind).toBe("downhill");
  });

  it("leaves out what is gone or closed for good", () => {
    expect(pisteOf(downhill({ "piste:abandoned": "yes" }), [], "at")).toBeUndefined();
    expect(pisteOf(downhill({ "piste:status": "closed" }), [], "at")).toBeUndefined();
    // the way is an ordinary track, the route over it is not used any more
    expect(pisteOf({ highway: "track" }, [downhill({ abandoned: "yes" })], "at")).toBeUndefined();
  });

  it("takes from the routes what the way doesn't say, not the road's own name", () => {
    const track = { highway: "track", name: "Forstweg" };
    const loipe = (name: string) => ({ "piste:type": "nordic", name, "piste:difficulty": "easy" });
    expect(pisteOf(track, [loipe("Dorfloipe"), loipe("Waldloipe")], "de")).toEqual({
      kind: "nordic",
      level: 2,
      name: "Dorfloipe · Waldloipe",
    });
    expect(
      pisteOf(
        { "piste:type": "nordic;hike", "piste:grooming": "classic;skating", "piste:lit": "yes" },
        [],
        "de",
      ),
    ).toEqual({ kind: "nordic", style: "both", lit: 1 });
  });
});

describe("lifts", () => {
  it("knows which are of use to somebody on foot", () => {
    expect(
      liftOf({
        aerialway: "gondola",
        name: "Bergbahn",
        "aerialway:occupancy": "8",
        "aerialway:duration": "7:40",
      }),
    ).toEqual({ kind: "gondola", name: "Bergbahn", seats: 8, minutes: 8 });
    expect(liftOf({ aerialway: "t-bar" })).toEqual({ kind: "drag_lift", snow: 1 });
    expect(liftOf({ aerialway: "chair_lift", "aerialway:summer:access": "no" })).toEqual({
      kind: "chair_lift",
      winter: 1,
    });
    expect(liftOf({ railway: "funicular" })).toEqual({ kind: "funicular" });
  });

  it("leaves out what carries nobody", () => {
    for (const tags of [
      { aerialway: "goods" },
      { aerialway: "zip_line" },
      { aerialway: "station" },
      { aerialway: "cable_car", access: "private" },
      { aerialway: "chair_lift", abandoned: "yes" },
      { railway: "funicular", service: "siding" },
      { railway: "rail" },
    ] as Record<string, string>[])
      expect(liftOf(tags)).toBeUndefined();
  });

  it("reads a ride's minutes", () => {
    const cases = ["5", "4.5", "4,5", "5:30", "0:20", "7 min", "90", "0", "lang", undefined];
    expect(cases.map(minutesOf)).toEqual([5, 5, 5, 6, 1, 7, ...Array(4).fill(undefined)]);
  });
});

it("joins the ways of a piste that say the same", () => {
  const way = (first: number, last: number, name: string) => ({
    props: { kind: "downhill" as const, name },
    first,
    last,
    coords: [first, 46, last, 46],
  });
  const features = [...joined([way(1, 2, "A"), way(3, 2, "A"), way(3, 4, "B")], minZoomOf)];
  expect(features).toHaveLength(2);
  const [a] = features;
  expect(a?.geometry.coordinates.map(([x]) => x).sort()).toEqual([1, 2, 3]);
  expect(a?.tippecanoe.minzoom).toBe(minZoomOf({ kind: "downhill" }));
});

it("leaves out nodes the extract doesn't have", () => {
  expect(oplNodes("n1x7.1y46.2,n2xy,n3x7.3y46.3")).toEqual({
    first: 1,
    last: 3,
    coords: [7.1, 46.2, 7.3, 46.3],
  });
  expect(oplNodes("n1x7.1y46.2,n2xy")).toBeUndefined();
});

it("writes pistes, areas and lifts from osmium's exports", () => {
  const dir = mkdtempSync(join(tmpdir(), "pistes-"));
  try {
    const nodes = (...ids: number[]) => `N${ids.map((n) => `n${n}x11.${n}y47.1`).join(",")}`;
    writeFileSync(
      join(dir, "relations.opl"),
      "r1 Troute=piste,type=route,piste:type=nordic,name=Loipe Mw3@,n9@x\n" +
        "r2 Ttype=multipolygon,piste:type=downhill Mw4@outer\n",
    );
    writeFileSync(
      join(dir, "ways.opl"),
      [
        `w1 Tpiste:type=downhill,piste:difficulty=easy ${nodes(1, 2)}`,
        // the edge of an area is not a piste of its own
        `w2 Tpiste:type=downhill,area=yes ${nodes(1, 2, 3, 1)}`,
        `w3 Thighway=track ${nodes(3, 4)}`,
        `w4 T ${nodes(5, 6, 7, 5)}`,
        `w5 Taerialway=gondola,name=Bahn ${nodes(1, 5)}`,
      ].join("\n"),
    );
    const area = (id: string, type: string, tags: object) =>
      JSON.stringify({
        type: "Feature",
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [
              [
                [11.1, 47],
                [11.2, 47],
                [11.2, 47.1],
                [11.1, 47],
              ],
            ],
          ],
        },
        properties: { "@type": type, "@id": id, "piste:type": "downhill", ...tags },
      });
    writeFileSync(
      join(dir, "areas.geojsonseq"),
      // (the last is a loop, not an area)
      [area("2", "way", { area: "yes" }), area("2", "relation", {}), area("9", "way", {})].join(
        "\n",
      ),
    );
    const out = execFileSync(
      process.execPath,
      [
        join(import.meta.dirname, "pistes.ts"),
        join(dir, "relations.opl"),
        join(dir, "ways.opl"),
        join(dir, "areas.geojsonseq"),
        dir,
      ],
      { encoding: "utf8" },
    );
    const props = (name: string) =>
      readFileSync(join(dir, `${name}.geojsonl`), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).properties);
    expect(props("pistes")).toEqual([
      { kind: "downhill", level: 2 },
      { kind: "nordic", name: "Loipe" },
    ]);
    expect(props("lifts")).toEqual([{ kind: "gondola", name: "Bahn" }]);
    expect(props("areas")).toEqual([{ kind: "downhill" }, { kind: "downhill" }]);
    expect(out).toMatch(/\| at \| \d+ \| 100 % \|/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
