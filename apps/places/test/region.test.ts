import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REGION } from "../src/region.ts";

describe("REGION", () => {
  it("is the box the data scripts build (TILES_BBOX in regions.sh)", () => {
    const sh = readFileSync(new URL("../../../scripts/data/regions.sh", import.meta.url), "utf8");
    const bbox = sh.match(/^TILES_BBOX="([^"]+)"/m)?.[1];
    expect(bbox?.split(",").map(Number)).toEqual([
      REGION.west,
      REGION.south,
      REGION.east,
      REGION.north,
    ]);
  });
});
