import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FOLLOWING_LANGUAGES } from "../../apps/web/src/lib/languages.ts";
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
const following = FOLLOWING_LANGUAGES.map((l) => l.id as string);

describe("the Android app's texts", () => {
  // Android's lint would ask this of every language, also of those that may miss texts
  it.each(["de", "nl", "fr"])("%s has every text and no other", (lang) => {
    const texts = androidTexts(root, lang);
    const needed = neededTexts(english, lang);
    const base = (key: string) => key.replace(/#\w+$/, "");
    const names = new Set(Object.keys(needed).map(base));
    expect({
      missing: Object.keys(needed).filter((key) => !(key in texts)),
      extra: Object.keys(texts).filter((key) => !names.has(base(key))),
    }).toEqual({ missing: [], extra: [] });
  });

  // A text that asks for more than the app passes crashes it. After a change of the English text:
  // `pnpm translations clean` drops the ones of es, it, pl … that no longer fit
  it.each(following)("%s asks for the same placeholders as English", (lang) => {
    const wrong = Object.entries(androidTexts(root, lang)).filter(([key, text]) => {
      const en = english[key] ?? english[key.replace(/#\w+$/, "#other")];
      return en !== undefined && !fitsAndroid(en, text);
    });
    expect(wrong, "run `pnpm translations clean`").toEqual([]);
  });
});

describe("report", () => {
  const web = { a: "A", hi: "Hi {name}", stops_one: "{n} stop", stops_other: "{n} stops" };

  it("knows the forms a language needs", () => {
    expect(pluralForms("es")).toEqual(["one", "other"]);
    expect(pluralForms("pl")).toEqual(["one", "few", "many", "other"]);
    expect(Object.keys(neededTexts(web, "pl"))).toEqual([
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
    expect(report("web", web, texts, {}, "pl")).toEqual({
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

  it("is written with every form the language has, and without incomplete lists", () => {
    const out = writeStrings(
      parseStrings(xml),
      { "places#one": "%d lugar", "places#other": "%d lugares", "list[0]": "Uno" },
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
    "scripts/i18n/source",
  ];
  let copy = "";
  beforeAll(() => {
    copy = mkdtempSync(join(tmpdir(), "owm-translations-"));
    for (const file of files) cpSync(join(root, file), join(copy, file), { recursive: true });
  });
  afterAll(() => rmSync(copy, { recursive: true }));

  it("writes both apps' files, keeps the rest and leaves out what doesn't fit", () => {
    const before = translatedTexts(copy, "es");
    const refused = applyTexts(copy, "es", {
      web: { close: "Cerrar ya", stopMoved: "sin nada", noSuchText: "x" },
      labels: { "kind.cafe": "Cafetería nueva" },
    });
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
