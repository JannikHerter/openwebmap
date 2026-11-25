import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDwd, WarningStore } from "../src/weather/dwd.ts";

const fc = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures", "dwd-warnings.json"), "utf8"),
);

describe("DWD weather warnings (real, trimmed sample)", () => {
  it("keeps moderate and stronger warnings with their texts", () => {
    const areas = parseDwd(fc);
    expect(areas.map((a) => a.warning.severity).sort()).toEqual(["moderate", "severe"]);
    const w = areas[0]?.warning;
    expect(w?.headline).toMatch(/^Amtliche/);
    expect(w?.group).toMatch(/^[A-Z]+$/);
    expect(w?.source).toBe("dwd");
  });

  it("finds warnings at a point inside the area and drops expired ones", () => {
    const areas = parseDwd(fc);
    const store = new WarningStore("test");
    store.set(areas);
    const first = areas[0];
    if (!first) throw new Error("fixture");
    // a vertex-average point of the first ring is inside these compact municipality areas
    const ring = first.polygons[0]?.[0] ?? [];
    const inside: [number, number] = [
      ring.reduce((s, p) => s + p[0], 0) / ring.length,
      ring.reduce((s, p) => s + p[1], 0) / ring.length,
    ];
    const onset = first.warning.onset ? Date.parse(first.warning.onset) : Date.now();
    expect(store.at([inside], onset + 60_000).warnings.map((w) => w.id)).toContain(
      first.warning.id,
    );
    expect(store.at([[0, 0]], onset).warnings).toEqual([]);
    const afterExpiry = first.warning.expires
      ? Date.parse(first.warning.expires) + 1
      : Number.MAX_SAFE_INTEGER;
    expect(store.at([inside], afterExpiry).warnings.map((w) => w.id)).not.toContain(
      first.warning.id,
    );
  });
});

describe("KNMI warnings", () => {
  it("reads warnings in force with their area and both languages, not expired ones", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { parseKnmi } = await import("../src/weather/dwd.ts");
    const json = JSON.parse(
      readFileSync(join(import.meta.dirname, "fixtures/knmi-warnings.json"), "utf8"),
    );
    // the fixture's only warning has expired
    expect(parseKnmi(json)).toEqual([]);
    json.warnings[0].status = "active";
    const [area] = parseKnmi(json);
    expect(area?.warning).toMatchObject({
      source: "knmi",
      group: "SLIPPERINESS",
      severity: "moderate",
      lang: "nl",
    });
    expect(area?.warning.translations?.en?.headline).toMatch(/icy road/);
    expect(area?.polygons.length).toBeGreaterThan(0);
  });
});
