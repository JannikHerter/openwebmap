/**
 * The apps' texts in the languages that may miss some (languages.ts FOLLOWING_LANGUAGES): what is
 * missing, what was translated from an English text that has changed since, and writing
 * translations into both apps' files. The command is translations.ts.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  FOLLOWING_LANGUAGES,
  fitsEnglish,
  isFollowing,
  type LanguageId,
} from "../../apps/web/src/lib/languages.ts";
import { ATTRIBUTES } from "../../apps/web/src/place/attributes.ts";
import { CUISINES, KINDS } from "../../apps/web/src/place/osmLabels.ts";
import { MISSING_KINDS } from "../../apps/web/src/ui/missingPlace.ts";

export type Texts = Record<string, string>;
/** The web app's texts, both apps' labels of place types, and the Android app's texts. */
export const PARTS = ["web", "labels", "android"] as const;
export type Part = (typeof PARTS)[number];
export type AllTexts = Record<Part, Texts>;

const LOCALES = "apps/web/src/lib/locales";
const RES = "apps/android/app/src/main/res";
/** Of the languages that may miss texts: Gradle puts those that fit into the app. */
const TRANSLATIONS = "apps/android/app/src/main/translations";
const KOTLIN = "apps/android/app/src/main/java/org/openwebmap/app/core/text/MoreLabels.kt";

const PLURAL = /^(.+)([_#])(zero|one|two|few|many|other)$/;
const FORMS = ["zero", "one", "two", "few", "many", "other"];

/** The plural forms a language uses for whole numbers people see, and the one for the rest. */
export function pluralForms(lang: string): string[] {
  const rules = new Intl.PluralRules(lang);
  const used = new Set(["other"]);
  for (let n = 0; n <= 1000; n++) used.add(rules.select(n));
  return FORMS.filter((f) => used.has(f));
}

// --- Android's strings.xml ---------------------------------------------------------------

interface Element {
  tag: "string" | "plurals" | "string-array";
  name: string;
  /** Its attributes besides the name, as written. */
  attributes: string;
  /** Its text, or its items' by plural form or position. */
  texts: Array<{ key: string; text: string }>;
}

/** The translatable texts of a strings.xml, in its order. Keys: `name`, `name#few`, `name[0]`. */
export function parseStrings(xml: string): Element[] {
  const out: Element[] = [];
  const code = xml.replace(/<!--[\s\S]*?-->/g, "");
  for (const m of code.matchAll(
    /<(string|plurals|string-array) name="(\w+)"([^>]*)>([\s\S]*?)<\/\1>/g,
  )) {
    const [, tag, name, attributes, body] = m as unknown as [
      string,
      Element["tag"],
      string,
      string,
      string,
    ];
    if (/translatable="false"/.test(attributes)) continue;
    const texts =
      tag === "string"
        ? [{ key: name, text: body }]
        : [...body.matchAll(/<item(?: quantity="(\w+)")?>([\s\S]*?)<\/item>/g)].map((item, i) => ({
            key: tag === "plurals" ? `${name}#${item[1]}` : `${name}[${i}]`,
            text: item[2] ?? "",
          }));
    out.push({ tag, name, attributes, texts });
  }
  return out;
}

const textsOf = (elements: Element[]): Texts =>
  Object.fromEntries(elements.flatMap((e) => e.texts.map((t) => [t.key, t.text])));

/** A language's strings.xml with these texts, in the order of English's. */
export function writeStrings(english: Element[], texts: Texts, lang: string): string {
  const lines: string[] = [];
  // lint asks for all of CLDR's forms, also the one for millions
  const forms = new Intl.PluralRules(lang).resolvedOptions().pluralCategories;
  for (const { tag, name, attributes } of english) {
    if (tag === "string") {
      if (texts[name] !== undefined)
        lines.push(`    <string name="${name}"${attributes}>${texts[name]}</string>`);
      continue;
    }
    const other = texts[`${name}#other`];
    if (tag !== "plurals" || other === undefined) continue;
    lines.push(
      `    <plurals name="${name}"${attributes}>`,
      ...FORMS.filter((f) => forms.includes(f as Intl.LDMLPluralRule)).map(
        (f) => `        <item quantity="${f}">${texts[`${name}#${f}`] ?? other}</item>`,
      ),
      "    </plurals>",
    );
  }
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- May miss texts (English instead). \`pnpm translations\` lists them (docs/i18n.md). -->
<resources xmlns:tools="http://schemas.android.com/tools">
${lines.join("\n")}
</resources>
`;
}

/** (A "%" on its own counts too: it crashes a text with others.) */
const arguments_ = (text: string) =>
  (text.match(/%(?:%|(?:\d+\$)?[-.\d]*[a-z])?/g) ?? []).sort().join(" ");

/**
 * Whether an Android text asks for exactly what English does: one more would crash the app. The
 * same rule as app/build.gradle.kts, which leaves the others out of the app.
 */
export const fitsAndroid = (english: string, text: string): boolean =>
  !!text.trim() && arguments_(english) === arguments_(text);

// --- all texts ---------------------------------------------------------------------------

const json = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Texts;

function readAndroid(root: string, lang: string): Element[] {
  const folder = isFollowing(lang) ? TRANSLATIONS : RES;
  const path = join(root, folder, lang === "en" ? "values" : `values-${lang}`, "strings.xml");
  return existsSync(path) ? parseStrings(readFileSync(path, "utf8")) : [];
}

export const androidTexts = (root: string, lang: string): Texts => textsOf(readAndroid(root, lang));

/** Labels of place types, as the tables in the web app's code have them, in a required language. */
export function labelTable(lang: "en" | "de" | "fr"): Texts {
  const out: Texts = {};
  for (const [value, names] of Object.entries(KINDS)) out[`kind.${value}`] = names[lang];
  for (const [value, names] of Object.entries(CUISINES)) out[`cuisine.${value}`] = names[lang];
  for (const [value, names] of Object.entries(ATTRIBUTES)) out[`attribute.${value}`] = names[lang];
  for (const kind of MISSING_KINDS) out[`missingKind.${kind.id}`] = kind.label[lang];
  return out;
}

const isLabel = (key: string) => /^(?:kind|cuisine|attribute|missingKind)\./.test(key);

/**
 * English in every language that may miss texts: the addresses of the legal pages, which nobody
 * has translated, and the lists of data sources, whose credits must be complete at any time.
 */
const isTranslated = (key: string) => !/^legalNoticePath$|^privacyPolicyPath$|\[\d+\]$/.test(key);

/** The texts of English or another required language that translators see. */
export const requiredTexts = (root: string, lang: "en" | "de" | "fr"): AllTexts => ({
  web: json(join(root, LOCALES, `${lang}.json`)),
  labels: labelTable(lang),
  android: Object.fromEntries(
    Object.entries(androidTexts(root, lang)).filter(([key]) => isTranslated(key)),
  ),
});

function translatedWeb(root: string, lang: string) {
  const path = join(root, LOCALES, `${lang}.json`);
  const web = existsSync(path) ? Object.entries(json(path)) : [];
  return {
    web: Object.fromEntries(web.filter(([key]) => !isLabel(key))),
    labels: Object.fromEntries(web.filter(([key]) => isLabel(key))),
  };
}

/** What a following language has now. */
export function translatedTexts(root: string, lang: string): AllTexts {
  return { ...translatedWeb(root, lang), android: androidTexts(root, lang) };
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 8);
const sourceFile = (root: string, lang: string) => join(root, `scripts/i18n/source/${lang}.json`);

/** Of each translation, a hash of the English text it was made from. */
export function sources(root: string, lang: string): AllTexts {
  const path = sourceFile(root, lang);
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as AllTexts)
    : { web: {}, labels: {}, android: {} };
}

/** English's keys as a language needs them: with its own plural forms, from the `other` text. */
export function neededTexts(english: Texts, forms: string[]): Texts {
  const out: Texts = {};
  for (const [key, text] of Object.entries(english)) {
    const [, base, mark, form] = PLURAL.exec(key) ?? [];
    const other = `${base}${mark}other`;
    if (!form || !(other in english)) out[key] = text;
    else if (form === "other")
      for (const f of forms)
        out[`${base}${mark}${f}`] = english[`${base}${mark}${f}`] ?? (english[other] as string);
  }
  return out;
}

/** The English text a key is translated from; for a form English has no use for, the `other` one. */
function englishOf(needed: Texts, key: string): string | undefined {
  const [, base, mark] = PLURAL.exec(key) ?? [];
  return needed[key] ?? (base === undefined ? undefined : needed[`${base}${mark}other`]);
}

function fits(part: Part, english: Texts, needed: Texts, key: string, text: string): boolean {
  if (part === "web") return fitsEnglish(english, key, text);
  return part === "labels" ? !!text.trim() : fitsAndroid(englishOf(needed, key) ?? "", text);
}

export interface Report {
  /** No translation: English is shown. */
  missing: string[];
  /** The English text has changed since; the old translation is still shown. */
  changed: string[];
  /** Asks for other placeholders than English does now: the apps show English instead. */
  broken: string[];
  /** The app no longer has the text. */
  gone: string[];
}

export function report(
  part: Part,
  english: Texts,
  texts: Texts,
  source: Texts,
  needed: Texts,
): Report {
  const own = Object.keys(texts);
  const gone = own.filter((key) => englishOf(needed, key) === undefined);
  const broken = own.filter(
    (key) => !gone.includes(key) && !fits(part, english, needed, key, texts[key] as string),
  );
  return {
    missing: Object.keys(needed).filter((key) => texts[key] === undefined),
    changed: own.filter(
      (key) =>
        !gone.includes(key) &&
        !broken.includes(key) &&
        // (not a form that writeStrings filled in: Android's "many" of Spanish)
        (key in needed || key in source) &&
        source[key] !== hash(englishOf(needed, key) as string),
    ),
    broken,
    gone,
  };
}

// --- the Android app's texts that the web app has too -------------------------------------

const plainText = (s: string) =>
  s
    .replace(/\\(['"@?])/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replaceAll("%%", "%");
const xmlText = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/(['"])/g, "\\$1")
    .replace(/^([@?])/, "\\$1");

const WEB_PLACEHOLDER = /\{\w+\}/g;
const ANDROID_PLACEHOLDER = /%(?:\d+\$)?[-.\d]*[a-z]/g;

/** A text without what its placeholders are called and which apostrophe it has. */
const comparable = (s: string, placeholder: RegExp) =>
  s.replace(placeholder, "\0").replaceAll("’", "'");

/**
 * Web keys by Android key, for the texts both apps have: under the same key the same English text,
 * or any with the same English and German. A translation of the web app's serves both. For counts
 * it is the `_other` form (Android's has it as a form too, or as a plain text for 2 and more).
 */
export function sharedTexts(english: AllTexts, german: AllTexts): Map<string, string> {
  const id = (en = "", de = "", placeholder: RegExp) =>
    `${comparable(en, placeholder)}\n${comparable(de, placeholder)}`;
  const web = new Map<string, string>();
  for (const key of Object.keys(english.web))
    if (!key.endsWith("_one")) web.set(id(english.web[key], german.web[key], WEB_PLACEHOLDER), key);
  const out = new Map<string, string>();
  for (const [key, text] of Object.entries(english.android)) {
    if (key.endsWith("#one")) continue;
    const same = comparable(plainText(text), ANDROID_PLACEHOLDER);
    const found =
      comparable(english.web[key] ?? "", WEB_PLACEHOLDER) === same
        ? key
        : web.get(id(plainText(text), plainText(german.android[key] ?? ""), ANDROID_PLACEHOLDER));
    if (found) out.set(key, found);
  }
  return out;
}

/** The web key whose translation an Android text can take, in a language with these forms. */
function webKeyFor(shared: Map<string, string>, key: string, forms: string[]): string | undefined {
  const [, base, , form] = PLURAL.exec(key) ?? [];
  const web = shared.get(form ? `${base}#other` : key);
  if (!web?.endsWith("_other")) return form ? undefined : web;
  if (form) return web.replace(/other$/, form);
  // a plain text for "2 and more" needs one wording for all of them: Polish has several
  return forms.length > 2 ? undefined : web;
}

/** A web translation as Android's: `{name}` becomes what stands in its place in English. */
export function toAndroid(webEnglish: string, androidEnglish: string, text: string): string {
  const names: string[] = webEnglish.match(WEB_PLACEHOLDER) ?? [];
  const theirs = androidEnglish.match(ANDROID_PLACEHOLDER) ?? [];
  return xmlText(theirs.length ? text.replaceAll("%", "%%") : text).replace(
    WEB_PLACEHOLDER,
    (name) => theirs[names.indexOf(name)] ?? name,
  );
}

// --- writing -----------------------------------------------------------------------------

function kotlinLabels(labelsFor: (lang: LanguageId) => Texts): string {
  const quote = (s: string) => `"${s.replace(/[\\"$]/g, "\\$&")}"`;
  const tables = FOLLOWING_LANGUAGES.map(({ id }) => {
    const labels = Object.entries(labelsFor(id));
    return `private val ${id.toUpperCase()} by lazy {
    mapOf(
${labels.map(([key, text]) => `        ${quote(key)} to ${quote(text)},`).join("\n")}
    )
}`;
  });
  return `package org.openwebmap.app.core.text

/*
 * Written by \`pnpm translations\` from the web app's locales/<language>.json: don't edit.
 * The labels of OsmLabels.kt and MissingPlace.kt in the languages that may miss texts
 * (docs/i18n.md#languages-that-may-miss-texts).
 */

${tables.join("\n\n")}

/** "kind.cafe", "cuisine.pizza", "attribute.vegan", "missingKind.bakery" → the label in [language]. */
internal fun moreLabels(language: String): Map<String, String>? = when (language) {
${FOLLOWING_LANGUAGES.map(({ id }) => `    "${id}" -> ${id.toUpperCase()}`).join("\n")}
    else -> null
}
`;
}

function save(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const inOrder = (needed: Texts, texts: Texts): Texts => {
  const out: Texts = {};
  for (const key of Object.keys(needed)) if (texts[key] !== undefined) out[key] = texts[key];
  return out;
};

/** Keeps translations that fit English, fills Android gaps from the web and returns refused additions. */
export function applyTexts(
  root: string,
  updates: readonly { id: LanguageId; added?: Partial<AllTexts> }[],
): string[] {
  const english = requiredTexts(root, "en");
  const shared = sharedTexts(english, requiredTexts(root, "de"));
  const template = readAndroid(root, "en");
  // Read each input before writing anything. A malformed language file must not leave the
  // other languages half updated.
  const prepared = updates.map(({ id, added = {} }) =>
    prepareLanguage(root, id, added, english, shared),
  );
  const labels = new Map(prepared.map(({ lang, result }) => [lang, result.labels]));
  const kotlin = kotlinLabels((id) => labels.get(id) ?? translatedWeb(root, id).labels);
  const lines = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  for (const { lang, result, from } of prepared) {
    save(join(root, LOCALES, `${lang}.json`), lines({ ...result.web, ...result.labels }));
    save(
      join(root, TRANSLATIONS, `values-${lang}/strings.xml`),
      writeStrings(template, result.android, lang),
    );
    save(sourceFile(root, lang), lines(from));
  }
  save(join(root, KOTLIN), kotlin);
  return prepared.flatMap(({ refused }) => refused);
}

function prepareLanguage(
  root: string,
  lang: LanguageId,
  added: Partial<AllTexts>,
  english: AllTexts,
  shared: Map<string, string>,
) {
  const now = translatedTexts(root, lang);
  const before = sources(root, lang);
  const refused: string[] = [];
  const result = { web: {}, labels: {}, android: {} } as AllTexts;
  const from = { web: {}, labels: {}, android: {} } as AllTexts;
  const forms = pluralForms(lang);
  const neededWeb = neededTexts(english.web, forms);
  for (const part of PARTS) {
    const regular = part === "web" ? neededWeb : neededTexts(english[part], forms);
    const needed = { ...regular };
    // forms the language has beyond those for whole numbers up to 1000 ("4,5 hvězdičky")
    for (const key of Object.keys({ ...now[part], ...added[part] })) {
      const text = englishOf(needed, key);
      if (text !== undefined) needed[key] ??= text;
    }
    const usable = (key: string, text: string) =>
      key in needed && fits(part, english[part], needed, key, text);
    const texts: Texts = {};
    const source: Texts = {};
    for (const [key, text] of Object.entries(now[part])) {
      const filledIn = !(key in regular) && !(key in before[part]);
      if (!usable(key, text) || filledIn) continue;
      texts[key] = text;
      source[key] = before[part][key] ?? "";
    }
    const current = (key: string) => source[key] === hash(needed[key] as string);
    for (const [key, text] of Object.entries(added[part] ?? {})) {
      if (!usable(key, text)) refused.push(`${part} ${key}`);
      else {
        texts[key] = text;
        source[key] = hash(needed[key] as string);
      }
    }
    if (part === "android")
      for (const key of Object.keys(needed)) {
        const webKey = webKeyFor(shared, key, forms);
        const web = webKey && result.web[webKey];
        const webEnglish = webKey && englishOf(neededWeb, webKey);
        if (!web || !webEnglish || from.web[webKey] !== hash(webEnglish) || current(key)) continue;
        texts[key] = toAndroid(webEnglish, needed[key] as string, web);
        source[key] = hash(needed[key] as string);
      }
    result[part] = inOrder(needed, texts);
    from[part] = inOrder(needed, source);
  }
  return { lang, result, from, refused };
}
