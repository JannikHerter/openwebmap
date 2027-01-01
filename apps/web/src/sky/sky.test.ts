import { expect, test } from "vitest";
import { covers, creditAt, creditIn, inLeaf, parseSky } from "./sky.ts";
import { hiddenAt, sunAt } from "./sun.ts";

const MUENSTER: [number, number] = [7.63, 51.96];
const at = (iso: string) => Date.parse(iso);
const LEVELS = [0, 2, 4, 6.5, 9, 12, 15, 18.5, 22, 26, 30, 35, 41, 48, 57, 72];

/** Kinds of sky from their level per direction (0–15). */
const pack = (...kinds: number[][]) =>
  btoa(
    kinds
      .flatMap((levels) =>
        Array.from({ length: 8 }, (_, i) =>
          String.fromCharCode(((levels[2 * i] ?? 0) << 4) | (levels[2 * i + 1] ?? 0)),
        ),
      )
      .join(""),
  );
const file = (solid: string, trees: string) => ({
  version: 1,
  levels: LEVELS,
  solid,
  trees,
  tiles: "sky-1a2b3c4d.pmtiles",
  bounds: [5.8, 50.3, 9.5, 52.6],
  credit: "Geobasis NRW (dl-de/zero-2-0)",
});
const all = (level: number) => new Array<number>(16).fill(level);

test("the sun stands where the almanac says", () => {
  // the highest sun of the year: 90° minus the latitude plus the tilt of the earth's axis, due
  // south at 11:31 UTC (7.63° east is 30.5 minutes before Greenwich, the sun 1.9 minutes late)
  const noon = sunAt(at("2027-06-21T11:31:20Z"), MUENSTER);
  expect(noon.height).toBeCloseTo(90 - 51.96 + 23.44, 1);
  expect(noon.azimuth).toBeCloseTo(180, 0);
  expect(sunAt(at("2026-12-21T11:27:40Z"), MUENSTER).height).toBeCloseTo(90 - 51.96 - 23.44, 1);
  // at an equinox it rises in the east and sets in the west, everywhere
  const rises = sunAt(at("2027-03-20T05:36:50Z"), MUENSTER);
  expect(rises.height).toBeCloseTo(0, 0);
  expect(Math.abs(rises.azimuth - 90)).toBeLessThan(1);
  expect(sunAt(at("2027-03-20T17:30:00Z"), MUENSTER).azimuth).toBeGreaterThan(260);
});

test("a house or a tree hides the sun while the sun is behind it and lower", () => {
  const open = all(0);
  // 41° high from south-east to south-west (directions 6 to 10 of 16)
  const south = open.map((_, i) => (i >= 6 && i <= 10 ? 12 : 0));
  const sky = parseSky(file(pack(open, south), pack(south, open, all(15))));
  if (!sky) throw new Error("no table");
  // midday in winter (15° high), midday in summer (61° high), a summer morning in the east
  expect(hiddenAt(sky, at("2026-12-21T11:30:00Z"), MUENSTER)).toEqual({
    solid: [false, true],
    trees: [true, false, true],
  });
  for (const summer of ["2027-06-21T11:30:00Z", "2027-06-21T06:00:00Z"])
    expect(hiddenAt(sky, at(summer), MUENSTER)).toEqual({
      solid: [false, false],
      trees: [false, false, true],
    });
  // night is neither
  expect(hiddenAt(sky, at("2026-12-21T20:00:00Z"), MUENSTER)).toBeUndefined();
});

test("north is a direction like the others, also between the last one and the first", () => {
  // high only from north-west to north (directions 14, 15 and 0)
  const north = pack(all(0).map((_, i) => (i >= 14 || i === 0 ? 15 : 0)));
  const sky = parseSky(file(north, north));
  if (!sky) throw new Error("no table");
  // past the polar circle the sun stands in the north at midnight
  const tromso = [18.95, 69.65] as const;
  const midnight = at("2027-06-20T22:40:00Z");
  const { azimuth, height } = sunAt(midnight, tromso);
  expect(azimuth).toBeGreaterThan(350);
  expect(height).toBeGreaterThan(2);
  expect(hiddenAt(sky, midnight, tromso)?.solid).toEqual([true]);
});

test("a file of another format is no data", () => {
  const good = file(pack(all(0)), pack(all(0)));
  const sky = parseSky(good);
  expect(sky && covers(sky, [7.6, 51.95])).toBe(true);
  expect(sky && covers(sky, [2.35, 48.85])).toBe(false);
  for (const broken of [
    null,
    [],
    { ...good, version: 2 },
    { ...good, levels: LEVELS.slice(1) },
    { ...good, solid: "not base64!" },
    { ...good, trees: btoa("short") },
    { ...good, trees: undefined },
    { ...good, solid: "" },
    { ...good, tiles: "../elsewhere.pmtiles" },
    { ...good, bounds: [1, 2, 3] },
    { ...good, credit: undefined },
  ])
    expect(parseSky(broken)).toBeUndefined();
});

test("a place names whose heights it has, near a border both, and all of them where that isn't known", () => {
  const credit = "A (CC BY 4.0); B (dl-de/by-2-0)";
  const credits = [
    { text: "A (CC BY 4.0)", tiles: ["266/169", "267/169"] },
    { text: "B (dl-de/by-2-0)", tiles: ["267/169", "268/169"] },
  ];
  const good = { ...file(pack(all(0)), pack(all(0))), credit };
  const at = (more: object, ...places: [number, number][]) => {
    const sky = parseSky({ ...good, ...more });
    return sky && creditAt(sky, places);
  };
  // tile 266/169 is from 7.03° to 7.73° east, the next one to 8.44°
  expect(at({ credits }, MUENSTER)).toBe("A (CC BY 4.0)");
  expect(at({ credits }, [8, 51.96])).toBe(credit);
  expect(at({ credits }, [8.6, 51.96])).toBe("B (dl-de/by-2-0)");
  expect(at({ credits }, MUENSTER, [8.6, 51.96])).toBe(credit);
  expect(at({ credits }, [13.4, 52.5])).toBe(credit);
  for (const none of [
    undefined,
    "A",
    [null],
    [{ text: "A" }],
    [credits[0], { text: "B", tiles: [] }],
    [{ ...credits[0], text: "" }],
  ])
    expect(at({ credits: none }, MUENSTER)).toBe(credit);
  expect(at({ credits: [credits[0], { text: "B", tiles: ["266/169", null] }] }, MUENSTER)).toBe(
    credit,
  );

  // a view: each state with a tile in it, also one in the middle, and nobody where no state has one
  const inView = (more: object, box: [number, number, number, number]) => {
    const sky = parseSky({ ...good, ...more });
    return sky && creditIn(sky, box);
  };
  expect(inView({ credits }, [7.6, 51.9, 7.65, 52])).toBe("A (CC BY 4.0)");
  expect(inView({ credits }, [7.6, 51.9, 7.8, 52])).toBe(credit);
  expect(inView({ credits }, [5, 51, 10, 53])).toBe(credit);
  expect(inView({ credits }, [9.2, 51.9, 9.3, 52])).toBe("");
  // without the list only the bounds say
  expect(inView({}, [9.4, 51.9, 9.6, 52])).toBe(credit);
  expect(inView({}, [9.6, 51.9, 9.7, 52])).toBe("");
});

test("trees count as in leaf only from June to September", () => {
  const leafy = Array.from({ length: 12 }, (_, month) => inLeaf(Date.UTC(2027, month, 15)));
  expect(leafy.flatMap((leaf, month) => (leaf ? [month + 1] : []))).toEqual([6, 7, 8, 9]);
});
