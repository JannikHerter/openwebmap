import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Position } from "../../../packages/shared/src/index.ts";
import { zoneLookup } from "../../../packages/shared/src/zone.ts";
import { zoneAt } from "../../../packages/shared/src/zone-at.ts";
import { ZONE_BORDERS } from "../../../packages/shared/src/zone-borders.ts";
import {
  GRID_ROWS,
  GRID_SOUTH,
  GRID_WEST,
  GRID_ZONES,
} from "../../../packages/shared/src/zone-grid.ts";
import { countryTable } from "../offline-areas.ts";
import {
  borderLines,
  encodeBorders,
  encodeGrid,
  KOTLIN_DATA,
  kotlinData,
  simplify,
  type Zones,
} from "../time-zones.ts";

const box = (west: number, south: number, east: number, north: number): Position[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];
const zone = (tzid: string, ...rings: Position[][]): Zones["features"][number] => ({
  properties: { tzid },
  geometry: { type: "Polygon", coordinates: rings },
});
/** What the apps answer for these zones. */
function lookup(...features: Zones["features"]) {
  const lines = borderLines({ features });
  return { lines, at: zoneLookup(encodeBorders(lines, (z) => z)) };
}

describe("the time zone borders", () => {
  // two neighbours that share the border at 10° E, as the source draws them
  const west = zone("Europe/West", [
    [0, 40],
    [10, 40],
    [10, 45],
    [10, 50],
    [0, 50],
    [0, 40],
  ]);
  const east = zone("Europe/East", [
    [10, 40],
    [20, 40],
    [20, 50],
    [10, 50],
    [10, 45],
    [10, 40],
  ]);

  it("keeps a shared border once, with the zone on each side", () => {
    const { lines, at } = lookup(west, east);
    expect(lines.filter((l) => l.left && l.right)).toHaveLength(1);
    expect(at([9.9, 45])).toBe("Europe/West");
    expect(at([10.1, 45])).toBe("Europe/East");
    // off the coast: the nearest one's
    expect(at([3, 38])).toBe("Europe/West");
    expect(at([18, 52])).toBe("Europe/East");
  });

  it("knows an enclave, whichever way its rings are drawn", () => {
    const hole = box(4, 44, 6, 46);
    for (const ring of [hole, hole.toReversed()]) {
      const { at } = lookup(zone("Europe/West", box(0, 40, 10, 50), ring), zone("Europe/In", hole));
      expect([at([5, 45]), at([5, 41]), at([5, 49]), at([3, 45])]).toEqual([
        "Europe/In",
        "Europe/West",
        "Europe/West",
        "Europe/West",
      ]);
    }
  });

  it("gives ground that two zones claim to the first, without a gap", () => {
    const { at } = lookup(
      zone("Europe/West", box(0, 40, 11, 50)),
      zone("Europe/East", box(9, 40, 20, 50)),
    );
    expect(at([8, 45])).toBe("Europe/West");
    expect(at([10, 45])).toBe("Europe/West");
    expect(at([12, 45])).toBe("Europe/East");
  });

  it("marks only the squares a border crosses", () => {
    const { lines } = lookup(west, east);
    const { zones, rows } = encodeGrid(
      encodeBorders(lines, (z) => z),
      lines,
    );
    const row = rows[45 - 27] ?? "";
    const at = (lon: number) => row[lon + 32] ?? "";
    expect(zones[at(5).charCodeAt(0) - 65]).toBe("Europe/West");
    expect(zones[at(15).charCodeAt(0) - 65]).toBe("Europe/East");
    // the border runs along 10°: both its neighbours look it up
    expect([at(9), at(10)].every((c) => c === c.toLowerCase())).toBe(true);
    expect([at(8), at(11)].every((c) => c === c.toUpperCase())).toBe(true);
  });

  it("leaves out only the points within the tolerance", () => {
    const line: Position[] = [
      [10, 45],
      [10.0002, 45.5],
      [10.1, 46],
      [10, 47],
    ];
    expect(simplify(line, 60)).toHaveLength(4);
    expect(simplify([line[0], [10.0002, 46], [10, 47]] as Position[], 60)).toEqual([
      [10, 45],
      [10, 47],
    ]);
  });
});

it("the Android app has the same borders", () => {
  const file = readFileSync(join(import.meta.dirname, "../../..", KOTLIN_DATA), "utf8");
  expect(file === kotlinData(ZONE_BORDERS, GRID_ZONES, GRID_ROWS)).toBe(true);
});

it("covers every country a build can take: outside it a place would get Berlin's clock", () => {
  // (the generated table's box, not the script's: that one can be wider until somebody runs it)
  const gridEast = GRID_WEST + (GRID_ROWS[0]?.length ?? 0);
  const gridNorth = GRID_SOUTH + GRID_ROWS.length;
  for (const { code, box, islands } of countryTable())
    for (const [west, south, east, north] of [box, ...islands]) {
      const inside =
        west >= GRID_WEST && south >= GRID_SOUTH && east <= gridEast && north <= gridNorth;
      // (Svalbard is outside, and has that clock)
      const berlins = () =>
        zoneAt([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]) === "Europe/Berlin";
      expect([code, inside || berlins()]).toEqual([code, true]);
    }
});
