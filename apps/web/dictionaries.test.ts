import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { dictionaryModule, usableTexts } from "./dictionaries.ts";
import { isFollowing } from "./src/lib/languages.ts";

const dir = new URL("./src/lib/locales/", import.meta.url);
type Texts = Record<string, string>;
const read = (file: string) => JSON.parse(readFileSync(new URL(file, dir), "utf8")) as Texts;
const built = (en: Texts, texts: Texts, lang: string) => {
  const code = dictionaryModule(en, texts, "./en.json", lang)
    .replace(/^import .*$/m, "")
    .replace("export default", "return");
  return new Function("en", code)(en);
};

test.each(readdirSync(dir).filter((f) => f !== "en.json"))("%s is complete when built", (file) => {
  const en = read("en.json");
  const lang = file.replace(".json", "");
  const texts = read(file);
  expect(built(en, texts, lang)).toEqual(isFollowing(lang) ? usableTexts(en, texts) : texts);
});

test("a text missing in a required language fails the build", () => {
  expect(() => built({ a: "A", b: "B" }, { a: "A" }, "de")).toThrow('de: no text for "b"');
});

test("a language that may miss texts is built without them and without unusable ones", () => {
  const en = { a: "A", b: "B", hi: "Hi {name}", stops_one: "{n} stop", stops_other: "{n} stops" };
  const pl = {
    a: "Ą",
    // English said {who} when this was translated
    hi: "Cześć {who}",
    stops_few: "{n} przystanki",
    stops_other: "{n} przystanku",
    "kind.cafe": "Kawiarnia",
  };
  const { hi, ...usable } = pl;
  expect(hi).toContain("{who}");
  expect(built(en, pl, "pl")).toEqual(usable);
});
