import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { parseWikipediaSummary } from "../../../apps/places/src/sources.ts";

function offlineSummary(extract: string): string {
  return execFileSync(
    "python3",
    [
      "-I",
      "-c",
      'import runpy, sys; print(runpy.run_path(sys.argv[1])["short"](sys.argv[2]))',
      resolve(import.meta.dirname, "../offline-wiki-texts.py"),
      extract,
    ],
    { encoding: "utf8" },
  ).trimEnd();
}

const lead =
  "Der Bahnhof liegt im Zentrum. Mit täglich 329.000 Reisenden zählt er zu den größten Bahnhöfen.";
const abbreviation = "Hier halten z.B. Regionalzüge und u. a. Busse nach St. Gallen.";

it.each([
  [`${lead} ${"Weitere Verbindungen ".repeat(12)}folgen.`, lead],
  [abbreviation, abbreviation],
  ["Bahnhof mit 1.500 Gleisen", "Bahnhof mit 1.500 Gleisen"],
])("keeps a continuous Wikipedia excerpt online and offline (%#)", (extract, expected) => {
  expect(parseWikipediaSummary({ extract })?.text).toBe(expected);
  expect(offlineSummary(extract)).toBe(expected);
});
