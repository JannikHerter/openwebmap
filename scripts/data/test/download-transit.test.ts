// scripts/data/download-transit.sh: which Swiss timetable year it downloads on a given day, and
// when it asks only for a newer file.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const script = readFileSync(resolve(import.meta.dirname, "../download-transit.sh"), "utf8");
// only the function: the script itself takes the transit lock and downloads
const fn = script.match(/^swiss_timetable_year\(\) \{\n[\s\S]*?\n\}\n/m)?.[0] ?? "";

const yearOn = (today: string) =>
  execFileSync("bash", ["-c", `${fn}swiss_timetable_year`], {
    env: { ...process.env, OWM_TODAY: today },
    encoding: "utf8",
  }).trim();

describe("swiss_timetable_year", () => {
  it("switches on the Sunday after the second Saturday of December", () => {
    expect(fn).not.toBe("");
    expect(yearOn("2026-01-05")).toBe("2026");
    expect(yearOn("2026-12-12")).toBe("2026"); // the second Saturday
    expect(yearOn("2026-12-13")).toBe("2027");
    expect(yearOn("2027-12-11")).toBe("2027");
    expect(yearOn("2027-12-12")).toBe("2028");
    // December starts on a Saturday: the second Saturday is the 8th
    expect(yearOn("2029-12-08")).toBe("2029");
    expect(yearOn("2029-12-09")).toBe("2030");
    // December starts on a Sunday: the second Saturday is the 14th (not the 8th, the
    // Saturday after the second Sunday)
    expect(yearOn("2030-12-14")).toBe("2030");
    expect(yearOn("2030-12-15")).toBe("2031");
  });
});

const ims = script.match(/^if_modified_since\(\) \{[^\n]*\n[\s\S]*?\n\}\n/m)?.[0] ?? "";

describe("if_modified_since", () => {
  it("asks only for a newer file at the address the file came from", () => {
    expect(ims).not.toBe("");
    const dir = mkdtempSync(join(tmpdir(), "owm-download-transit-"));
    try {
      const file = join(dir, "ch.gtfs.zip");
      const source = join(dir, "ch.source");
      const asks = (url: string, force = "0") =>
        spawnSync("bash", ["-c", `${ims}if_modified_since "$@"`, "_", file, source, url], {
          env: { ...process.env, FORCE: force },
        }).status === 0;
      const y2026 = "https://example.org/gtfs_fp2026_20261210.zip";
      // no file yet
      expect(asks(y2026)).toBe(false);
      writeFileSync(file, "zip");
      writeFileSync(source, `${y2026}\n`);
      expect(asks(y2026)).toBe(true);
      // the next year's address: downloaded whatever its date
      expect(asks("https://example.org/gtfs_fp2027_20261210.zip")).toBe(false);
      expect(asks(y2026, "1")).toBe(false);
      rmSync(source);
      expect(asks(y2026)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
