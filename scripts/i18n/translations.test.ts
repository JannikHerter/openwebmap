import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  androidTexts,
  applyTexts,
  fitsAndroid,
  neededTexts,
  parseStrings,
  pluralForms,
  report,
  sources,
  toAndroid,
  translatedTexts,
  writeStrings,
} from "./texts.ts";

const root = join(import.meta.dirname, "../..");
const english = androidTexts(root, "en");

describe("the Android app's texts", () => {
  // Android's lint would ask this of every language, also of those that may miss texts
  it.each(["de", "nl", "fr"])("%s has every text and no other", (lang) => {
    const texts = androidTexts(root, lang);
    const needed = neededTexts(english, pluralForms(lang));
    const base = (key: string) => key.replace(/#\w+$/, "");
    const names = new Set(Object.keys(needed).map(base));
    expect({
      missing: Object.keys(needed).filter((key) => !(key in texts)),
      extra: Object.keys(texts).filter((key) => !names.has(base(key))),
    }).toEqual({ missing: [], extra: [] });
  });

  it("takes a translation that asks for what English does", () => {
    expect(fitsAndroid("%1$s of %2$s", "de %2$s: %1$s")).toBe(true);
    expect(fitsAndroid("%1$s of %2$s", "de %2$s")).toBe(false);
    // Java reads "% d" as a number to fill in
    expect(fitsAndroid("%1$s left", "%1$s 5 % de")).toBe(false);
  });
});

describe("report", () => {
  const web = { a: "A", hi: "Hi {name}", stops_one: "{n} stop", stops_other: "{n} stops" };

  it("knows the forms a language needs", () => {
    expect(pluralForms("es")).toEqual(["one", "other"]);
    expect(pluralForms("pl")).toEqual(["one", "few", "many", "other"]);
    expect(Object.keys(neededTexts(web, pluralForms("pl")))).toEqual([
      "a",
      "hi",
      "stops_one",
      "stops_few",
      "stops_many",
      "stops_other",
    ]);
  });

  it("lists what is missing, unusable or no longer used", () => {
    const texts = { hi: "Cześć {who}", stops_one: "{n} przystanek", old: "Stare" };
    expect(report("web", web, texts, {}, neededTexts(web, pluralForms("pl")))).toEqual({
      missing: ["a", "stops_few", "stops_many", "stops_other"],
      changed: ["stops_one"],
      broken: ["hi"],
      gone: ["old"],
    });
  });
});

describe("strings.xml", () => {
  const xml = `<resources>
    <!-- <string name="no">No</string> -->
    <string name="hi">Hi %1$s</string>
    <string name="app" translatable="false">App</string>
    <plurals name="places">
        <item quantity="one">%d place</item>
        <item quantity="other">%d places</item>
    </plurals>
    <string-array name="list" tools:ignore="TypographyDashes">
        <item>One</item>
        <item>Two</item>
    </string-array>
</resources>`;

  it("is read with its plurals and lists", () => {
    expect(parseStrings(xml).flatMap((e) => e.texts.map((t) => t.key))).toEqual([
      "hi",
      "places#one",
      "places#other",
      "list[0]",
      "list[1]",
    ]);
  });

  it("is written with every form the language has, and without lists of sources", () => {
    const out = writeStrings(
      parseStrings(xml),
      {
        "places#one": "%d lugar",
        "places#other": "%d lugares",
        "list[0]": "Uno",
        "list[1]": "Dos",
      },
      "es",
    );
    expect(out).toContain('<item quantity="many">%d lugares</item>');
    expect(out).not.toContain("Uno");
    expect(out).not.toContain('name="hi"');
  });

  it("takes over a web translation", () => {
    expect(toAndroid("{a} of {b}", "%1$s of %2$s", "de {b}: {a}, l'«A & B»")).toBe(
      "de %2$s: %1$s, l\\'«A &amp; B»",
    );
  });
});

describe("applyTexts", () => {
  const files = [
    "apps/web/src/lib/locales",
    "apps/android/app/src/main/res",
    "apps/android/app/src/main/translations",
    "scripts/i18n/source",
  ];
  let copy = "";
  beforeEach(() => {
    copy = mkdtempSync(join(tmpdir(), "owm-translations-"));
    for (const file of files) cpSync(join(root, file), join(copy, file), { recursive: true });
  });
  afterEach(() => rmSync(copy, { recursive: true }));

  it("does not clean the first language if a later file cannot be read", () => {
    const spanish = join(copy, "apps/web/src/lib/locales/es.json");
    const previous = '{"retired":"old"}';
    writeFileSync(spanish, previous);
    writeFileSync(join(copy, "scripts/i18n/source/pl.json"), "{");
    expect(() => applyTexts(copy, [{ id: "es" }, { id: "pl" }])).toThrow(SyntaxError);
    expect(readFileSync(spanish, "utf8")).toBe(previous);
  });

  it("writes both apps' files, keeps the rest and leaves out what doesn't fit", () => {
    // (without what other changes to the English texts have made useless by now)
    applyTexts(copy, [{ id: "es" }]);
    const before = translatedTexts(copy, "es");
    const refused = applyTexts(copy, [
      {
        id: "es",
        added: {
          web: { close: "Cerrar ya", stopMoved: "sin nada", noSuchText: "x" },
          labels: { "kind.cafe": "Cafetería nueva" },
        },
      },
    ]);
    expect(refused).toEqual(["web stopMoved", "web noSuchText"]);
    const after = translatedTexts(copy, "es");
    expect(after.web).toEqual({ ...before.web, close: "Cerrar ya" });
    expect(after.labels["kind.cafe"]).toBe("Cafetería nueva");
    expect(after.android.arriveBy).toBe(before.android.arriveBy);
    expect(sources(copy, "es").web.close).toMatch(/^[0-9a-f]{8}$/);
    const kotlin = "apps/android/app/src/main/java/org/openwebmap/app/core/text/MoreLabels.kt";
    expect(readFileSync(join(copy, kotlin), "utf8")).toContain('"kind.cafe" to "Cafetería nueva"');
  });
});
