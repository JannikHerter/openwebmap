import { describe, expect, it } from "vitest";
import { encodeGraphId } from "./graph-id.ts";
import { IdTable } from "./id-table.ts";

describe("IdTable", () => {
  it("numbers ids in the order they come and finds them again", () => {
    const table = new IdTable();
    // edges of neighbouring tiles on every level, more than the first arrays hold
    const ids: number[] = [];
    for (let tileId = 753_000; tileId < 753_010; tileId++)
      for (let level = 0; level < 3; level++)
        for (let id = 0; id < 200; id++) ids.push(encodeGraphId({ level, tileId, id }));
    ids.push(encodeGraphId({ level: 7, tileId: 2 ** 22 - 1, id: 2 ** 21 - 1 }));
    ids.forEach((id, n) => {
      expect(table.find(id)).toBe(-1);
      expect(table.add(id)).toBe(n);
    });
    ids.forEach((id, n) => {
      expect(table.add(id)).toBe(n);
      expect(table.find(id)).toBe(n);
      expect(table.at(n)).toBe(id);
    });
    expect(table.size).toBe(ids.length);
  });
});
