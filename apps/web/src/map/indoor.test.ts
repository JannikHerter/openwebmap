import { describe, expect, it } from "vitest";
import { levelsOf } from "./indoor.ts";

describe("levelsOf", () => {
  it("splits level lists and sorts them, lowest first", () => {
    expect(levelsOf(["0", "-1;0", "1", "", "2;3", "1"])).toEqual(["-1", "0", "1", "2", "3"]);
  });
});
