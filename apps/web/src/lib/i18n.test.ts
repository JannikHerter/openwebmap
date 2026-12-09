import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectLanguage, LANGUAGES, type PluralCategory, t, tn, tSpeech } from "./i18n.ts";

const dir = new URL("./locales/", import.meta.url);
const read = (lang: string) =>
  JSON.parse(readFileSync(new URL(`${lang}.json`, dir), "utf8")) as Record<string, string>;
const en = read("en");
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.replace(/\.json$/, ""));

const CATEGORIES = ["zero", "one", "two", "few", "many", "other"];
const pluralBase = (key: string) => {
  const m = /^(.+)_(zero|one|two|few|many|other)$/.exec(key);
  return m && `${m[1]}_other` in en ? m[1] : undefined;
};
const placeholders = (text: string) => new Set(text.match(/\{\w+\}/g) ?? []);

/** The plural categories a language uses for counts people see (0 to 1000). */
function categoriesFor(lang: string): Set<string> {
  const rules = new Intl.PluralRules(lang);
  const used = new Set<string>();
  for (let n = 0; n <= 1000; n++) used.add(rules.select(n));
  return used;
}

describe("dictionaries", () => {
  it("has a file for every language and a language for every file", () => {
    expect(files.sort()).toEqual(LANGUAGES.map((l) => l.id).sort());
  });

  for (const lang of files) {
    const dict = read(lang);

    it(`${lang}: has every English key and no other`, () => {
      const extra = Object.keys(dict).filter((k) => !(k in en) && !pluralBase(k));
      const missing = Object.keys(en).filter((k) => !(k in dict));
      expect({ extra, missing }).toEqual({ extra: [], missing: [] });
    });

    it(`${lang}: no empty texts, no placeholder English doesn't have`, () => {
      const wrong: string[] = [];
      for (const [key, text] of Object.entries(dict)) {
        if (!text.trim()) wrong.push(`${key}: empty`);
        const base = pluralBase(key);
        // plural forms may leave {n} out ("one star", Arabic "نجمتان")
        const allowed = placeholders(base ? (en[`${base}_other`] ?? "") : (en[key] ?? ""));
        for (const p of placeholders(text)) if (!allowed.has(p)) wrong.push(`${key}: ${p}`);
        if (!base) for (const p of allowed) if (!text.includes(p)) wrong.push(`${key}: lacks ${p}`);
      }
      expect(wrong).toEqual([]);
    });

    it(`${lang}: has the plural forms the language needs`, () => {
      const needed = categoriesFor(lang);
      const bases = Object.keys(en)
        .map(pluralBase)
        .filter((b): b is string => b !== undefined);
      const missing = [...new Set(bases)].flatMap((base) =>
        [...needed].filter((c) => !(`${base}_${c}` in dict)).map((c) => `${base}_${c}`),
      );
      expect(missing).toEqual([]);
      // and only real categories
      for (const key of Object.keys(dict)) {
        const m = /_([a-z]+)$/.exec(key);
        if (pluralBase(key)) expect(CATEGORIES).toContain(m?.[1]);
      }
    });
  }
});

describe("detectLanguage", () => {
  it("picks the first browser language we have", () => {
    expect(detectLanguage("auto", ["fr-BE", "nl-BE"])).toBe("fr");
    expect(detectLanguage("auto", ["es-ES", "nl"])).toBe("nl");
    expect(detectLanguage("auto", [])).toBe("en");
  });

  it("picks Turkish and Arabic like any other language", () => {
    expect(detectLanguage("auto", ["tr-TR", "de-DE"])).toBe("tr");
    expect(detectLanguage("auto", ["ar-SY"])).toBe("ar");
  });

  it("prefers the language picked in the settings", () => {
    expect(detectLanguage("tr", ["de-DE"])).toBe("tr");
    expect(detectLanguage("xx", ["de-DE"])).toBe("de");
  });
});

describe("t, tn", () => {
  it("fills in parameters", () => {
    expect(t("stopMoved", { name: "Köln", n: 2, total: 3 })).toBe("Köln moved to position 2 of 3");
  });

  it("picks the plural form", () => {
    expect(tn("stops", 1)).toBe("1 stop");
    expect(tn("stops", 3)).toBe("3 stops");
    expect(tn("reviewStars", 4.5, { n: "4.5" })).toBe("4.5 stars");
    expect(tn("parkingFreeOf", 1, { total: 20 })).toBe("1 of 20 spaces free");
  });

  it("speaks in the narration language", () => {
    expect(tSpeech("arrived")).toBe("You have arrived");
  });

  it("covers every Arabic form in the Arabic dictionary", () => {
    const ar = read("ar");
    const rules = new Intl.PluralRules("ar");
    const form = (n: number) => ar[`stops_${rules.select(n) as PluralCategory}`];
    expect([0, 1, 2, 3, 11, 100].map(form)).toEqual([
      "دون محطات",
      "محطة واحدة",
      "محطتان",
      "{n} محطات",
      "{n} محطة",
      "{n} محطة",
    ]);
  });
});
