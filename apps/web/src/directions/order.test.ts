import { describe, expect, it } from "vitest";
import { moveItem } from "./order.ts";

describe("moveItem", () => {
  it("moves an item down, the ones in between move up", () => {
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
  });

  it("moves an item up", () => {
    expect(moveItem(["a", "b", "c", "d"], 3, 1)).toEqual(["a", "d", "b", "c"]);
  });

  it("keeps nulls (empty fields) as items", () => {
    expect(moveItem(["a", null, "c"], 1, 2)).toEqual(["a", "c", null]);
  });

  it("leaves the list as it was for the same index or one out of range", () => {
    const list = ["a", "b"];
    expect(moveItem(list, 1, 1)).toEqual(["a", "b"]);
    expect(moveItem(list, 5, 0)).toEqual(["a", "b"]);
    expect(moveItem(list, 1, 1)).not.toBe(list);
  });
});
