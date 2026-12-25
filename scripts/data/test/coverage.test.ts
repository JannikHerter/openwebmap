import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { DOC, withTable } from "../coverage.ts";

it("the table of coverage.md is the code's (else: node scripts/data/coverage.ts)", () => {
  const doc = readFileSync(DOC, "utf8");
  expect(withTable(doc)).toBe(doc);
});
