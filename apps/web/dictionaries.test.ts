import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { compactDictionary, dictionaryModule } from "./dictionaries.ts";

const dir = new URL("./src/lib/locales/", import.meta.url);
const read = (file: string) =>
  JSON.parse(readFileSync(new URL(file, dir), "utf8")) as Record<string, string>;

test.each(readdirSync(dir).filter((f) => f !== "en.json"))("%s is complete when built", (file) => {
  const en = read("en.json");
  const code = dictionaryModule(en, read(file), "./en.json")
    .replace(/^import .*$/m, "")
    .replace("export default", "return");
  expect(new Function("en", code)(en)).toEqual(read(file));
});

test("a missing text fails the build", () => {
  expect(() => compactDictionary({ close: "Close", back: "Back" }, { back: "Zurück" })).toThrow(
    'no text for "close"',
  );
});
