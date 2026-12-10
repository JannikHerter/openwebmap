import { describe, expect, it } from "vitest";
import { withOwnMatches } from "./order.ts";
import type { Place } from "./photon.ts";

const p = (id: string): Place => ({ id, name: id, lngLat: [0, 0] });

describe("withOwnMatches", () => {
  it("puts the user's places first, after a chain's nearest stores", () => {
    const museum = p("museum");
    const ulm = p("ulm");
    const sindelfingen = p("sif");
    const other = p("x");
    const recent = p("recent");
    const ids = (places: Place[]) => places.map((x) => x.id);
    expect(ids(withOwnMatches([ulm, sindelfingen, other], [ulm, sindelfingen], [recent]))).toEqual([
      "ulm",
      "sif",
      "recent",
      "x",
    ]);
    // what the search put before the stores stays there
    expect(ids(withOwnMatches([museum, ulm, other], [ulm], [recent]))).toEqual([
      "museum",
      "ulm",
      "recent",
      "x",
    ]);
    // no chain: the user's places first, as always
    expect(ids(withOwnMatches([museum, other], [], [recent]))).toEqual(["recent", "museum", "x"]);
  });
});
