import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { coverage, DOC, table, withTable } from "../coverage.ts";

it("the table of coverage.md is the code's (else: node scripts/data/coverage.ts)", () => {
  const doc = readFileSync(DOC, "utf8");
  expect(withTable(doc)).toBe(doc);
});

it("git merges two pull requests that each add a source to neighbouring countries", () => {
  const rows = coverage().filter((r) => ["at", "be", "bg"].includes(r.country));
  /** The table with parking everywhere in these countries. */
  const withParking = (...countries: string[]) =>
    table(
      rows.map((r) =>
        countries.includes(r.country)
          ? { ...r, cells: r.cells.map((c, i) => (i === 8 ? "whole" : c)) }
          : r,
      ),
    );
  const dir = mkdtempSync(join(tmpdir(), "owm-coverage-"));
  try {
    const versions = { ours: withParking("at"), base: table(rows), theirs: withParking("be") };
    for (const [name, text] of Object.entries(versions)) writeFileSync(join(dir, name), text);
    const merged = spawnSync("git", ["merge-file", "-p", "ours", "base", "theirs"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(merged.status).toBe(0);
    expect(merged.stdout).toBe(withParking("at", "be"));
  } finally {
    rmSync(dir, { recursive: true });
  }
});
