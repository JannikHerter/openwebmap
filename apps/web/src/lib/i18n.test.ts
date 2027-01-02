import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { detectLanguage, LANGUAGES, type PluralCategory, t, tn, tSpeech } from "./i18n.ts";
import { fitsEnglish, isFollowing } from "./languages.ts";

const dir = new URL("./locales/", import.meta.url);
const read = (lang: string) =>
  JSON.parse(readFileSync(new URL(`${lang}.json`, dir), "utf8")) as Record<string, string>;
const en = read("en");
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.replace(/\.json$/, ""));

/** The texts whose {date} is a day and short month (`formatDay` in fuel/fuel.ts). */
const SHORT_DATE_KEYS = ["fuelMaxNote"];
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

  // The others may miss texts, or have some that no longer fit English: that must not fail here,
  // whoever changed the English text (`pnpm translations` lists them, scripts/i18n).
  for (const lang of files.filter((l) => !isFollowing(l))) {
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

  it("end no sentence with a date that has its own full stop (“8. Dez..”)", () => {
    const wrong = LANGUAGES.flatMap(({ id, locale }) => {
      const short = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
      if (!short.format(new Date(2026, 11, 8)).endsWith(".")) return [];
      const dict = read(id);
      return SHORT_DATE_KEYS.filter((key) => dict[key]?.includes("{date}.")).map(
        (key) => `${id}: ${key}`,
      );
    });
    expect(wrong).toEqual([]);
  });
});

describe("detectLanguage", () => {
  it("picks the first browser language we have", () => {
    expect(detectLanguage("auto", ["fr-BE", "nl-BE"])).toBe("fr");
    expect(detectLanguage("auto", ["ja-JP", "nl"])).toBe("nl");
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

describe("fitsEnglish", () => {
  const english = { hi: "Hi {name}", stops_one: "1 stop", stops_other: "{n} stops" };

  it("takes the same placeholders, and a plural form without its number", () => {
    expect(fitsEnglish(english, "hi", "{name}, hola")).toBe(true);
    expect(fitsEnglish(english, "stops_one", "una parada")).toBe(true);
    expect(fitsEnglish(english, "stops_one", "{n} parada")).toBe(true);
    expect(fitsEnglish(english, "stops_few", "{n} przystanki")).toBe(true);
  });

  it("refuses what the app wouldn't fill in, what lacks something, and unknown keys", () => {
    expect(fitsEnglish(english, "hi", "Hola {nombre}")).toBe(false);
    expect(fitsEnglish(english, "hi", "Hola")).toBe(false);
    expect(fitsEnglish(english, "stops_few", "{count} przystanki")).toBe(false);
    expect(fitsEnglish(english, "hi", " ")).toBe(false);
    expect(fitsEnglish(english, "bye_few", "Adiós")).toBe(false);
  });
});

describe("a language that may miss texts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("./locales/pl.json");
    vi.doUnmock("./locales/pt.json");
    vi.resetModules();
  });

  it("falls back to English, text by text", async () => {
    vi.resetModules();
    vi.stubGlobal("navigator", { languages: ["pl-PL"] });
    vi.doMock("./locales/pl.json", () => ({
      default: {
        close: "Zamknij",
        stops_one: "{n} przystanek",
        stops_few: "{n} przystanki",
        stops_other: "{n} przystanku",
        "kind.cafe": "Kawiarnia",
      },
    }));
    const i18n = await import("./i18n.ts");
    await i18n.languageReady;
    expect(i18n.language).toBe("pl");
    expect(i18n.t("close")).toBe("Zamknij");
    expect(i18n.t("back")).toBe("Back");
    expect(i18n.tn("stops", 3)).toBe("3 przystanki");
    // no form for "many" yet: the one for the rest
    expect(i18n.tn("stops", 5)).toBe("5 przystanku");
    // no form at all: English with English's rules
    expect(i18n.tn("transfers", 1)).toBe("1 transfer");
    expect(i18n.tn("transfers", 2)).toBe("2 transfers");
    const labels = { en: "Café", de: "Café", nl: "Café", fr: "Café", tr: "Kafe", ar: "مقهى" };
    expect(i18n.label(labels, "kind.cafe")).toBe("Kawiarnia");
    expect(i18n.label({ ...labels, en: "Bar" }, "kind.bar")).toBe("Bar");
  });

  it("counts as in Portugal, not as in Brazil", async () => {
    vi.resetModules();
    vi.stubGlobal("navigator", { languages: ["pt-PT"] });
    vi.doMock("./locales/pt.json", () => ({
      default: { stops_one: "{n} paragem", stops_other: "{n} paragens" },
    }));
    const i18n = await import("./i18n.ts");
    await i18n.languageReady;
    expect(i18n.tn("stops", 1)).toBe("1 paragem");
    expect(i18n.tn("stops", 0)).toBe("0 paragens");
  });
});

describe("t, tn", () => {
  it("fills in parameters", () => {
    expect(t("stopMoved", { name: "Köln", n: 2, total: 3 })).toBe("Köln moved to position 2 of 3");
  });

  it("keeps a name literal even when it contains a placeholder or dollar sign", () => {
    expect(t("stopMoved", { name: "City {n}", n: 2, total: 3 })).toBe(
      "City {n} moved to position 2 of 3",
    );
    expect(t("offlineRename", { name: "$& Cafe" })).toBe("Rename $& Cafe");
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

  it("isolates Latin names in Arabic sentences, or a bracket at their end jumps to the other side", () => {
    // (U+2068 and U+2069 show nothing, so a new translation easily loses them)
    const ar = read("ar");
    expect(ar.wxOsmArea).toContain("\u2068{area}\u2069");
    expect(ar.forecastSource).toContain("\u2068{station}\u2069");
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
