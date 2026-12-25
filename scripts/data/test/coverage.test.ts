import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { LANGUAGES, page } from "../../../apps/web/coverage-page.ts";
import { coverage, DOC, pageCoverage, README, table, withTable } from "../coverage.ts";

it.each([DOC, README])(
  "the table of %s is the code's (else: node scripts/data/coverage.ts)",
  (file) => {
    expect(withTable(file)).toBe(readFileSync(file, "utf8"));
  },
);

it("the page /coverage has every served country and says where a part is", () => {
  const rows = pageCoverage();
  for (const lang of LANGUAGES) {
    const html = page(rows, lang);
    for (const { country } of rows) expect(html).toContain(`<details id="${country}"`);
    // (the texts for live.ts, at the end, still have theirs)
    expect(html.split("</footer>")[0]).not.toMatch(/undefined|\[object|\{\w+\}/);
  }
  const topic = (country: string, name: string) =>
    rows.find((r) => r.country === country)?.topics.find((t) => t.topic === name);
  expect(topic("lu", "Closures")).toMatchObject({ cell: "part", note: { places: ["motorways"] } });
  // the motorways' jams are off by default (ADR 0010): no speeds there
  expect(topic("de", "Speeds")?.note).toEqual({ places: ["Hamburg"] });
  expect(topic("pt", "Timetables")).toMatchObject({ cell: "part", note: "noTrains" });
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
