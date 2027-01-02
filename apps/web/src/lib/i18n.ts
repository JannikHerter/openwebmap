/**
 * Tiny i18n: the UI language follows the browser unless the user picked one in the settings
 * (stored on this device). The dictionaries are JSON files in ./locales (one per language, the
 * format translation platforms such as Weblate edit); English is part of the bundle (its texts
 * for later views come with those: `addTexts`), the others load at startup (`languageReady`), so
 * each visitor downloads only their own.
 *
 * Add a language: docs/i18n.md#adding-a-language. In the languages of REQUIRED_LANGUAGES a
 * missing key is a type error (LOADERS) and i18n.test.ts checks the plural forms; the others may
 * miss a text, which is then English.
 */
import {
  type FollowingLanguageId,
  LANGUAGES,
  type LanguageId,
  type RequiredLanguageId,
} from "./languages.ts";
import en from "./locales/en.json" with { type: "json" };

export { LANGUAGES, type LanguageId, type RequiredLanguageId };

type EnKey = keyof typeof en;

/** The CLDR plural categories (Intl.PluralRules), for keys with a count ("1 stop", "2 stops"). */
export type PluralCategory = "zero" | "one" | "two" | "few" | "many" | "other";

/**
 * Keys with plural forms: `<key>_one`, `<key>_other` in English (i18next's JSON v4 convention,
 * which Weblate understands), and `_zero`, `_two`, `_few`, `_many` where a language needs them.
 */
type BaseOf<K> = K extends `${infer Base}_other` ? Base : never;
export type PluralKey = BaseOf<EnKey>;
/** The keys of plain messages, for `t`. */
export type MessageKey = Exclude<EnKey, `${PluralKey}_${PluralCategory}`>;

/** A complete dictionary: every English key, plus the plural forms English doesn't have. */
export type Dictionary = Record<EnKey, string> &
  Partial<Record<`${PluralKey}_${Exclude<PluralCategory, "one" | "other">}`, string>>;

type Language = (typeof LANGUAGES)[number] & {
  dir?: "rtl";
  narration?: LanguageId;
};

/** One file (chunk) per language, loaded on startup. */
const LOADERS: Record<
  // a missing key is a type error here
  Exclude<RequiredLanguageId, "en">,
  () => Promise<{ default: Dictionary; later?: LaterValues }>
> &
  // may miss keys (English instead); also has the labels of osmLabels.ts and missingPlace.ts
  Record<
    FollowingLanguageId,
    () => Promise<{ default: Record<string, string>; later?: LaterValues }>
  > = {
  de: () => import("./locales/de.json"),
  nl: () => import("./locales/nl.json"),
  fr: () => import("./locales/fr.json"),
  tr: () => import("./locales/tr.json"),
  ar: () => import("./locales/ar.json"),
  es: () => import("./locales/es.json"),
  it: () => import("./locales/it.json"),
  pl: () => import("./locales/pl.json"),
  pt: () => import("./locales/pt.json"),
  cs: () => import("./locales/cs.json"),
  da: () => import("./locales/da.json"),
  sv: () => import("./locales/sv.json"),
};

const LANGUAGE_KEY = "owm:language";

const languageOf = (id: string): Language | undefined =>
  (LANGUAGES as ReadonlyArray<Language>).find((l) => l.id === id);

/** The language picked in the settings, or "auto" (follow the browser). */
export function languagePreference(): LanguageId | "auto" {
  try {
    const stored = JSON.parse(localStorage.getItem(LANGUAGE_KEY) ?? "null") as unknown;
    return typeof stored === "string" && languageOf(stored) ? (stored as LanguageId) : "auto";
  } catch {
    return "auto";
  }
}

/**
 * Stores the choice and reloads: the language is read once at startup (map labels, search,
 * route instructions and formatting all depend on it).
 */
export function setLanguagePreference(choice: LanguageId | "auto"): void {
  try {
    if (choice === "auto") localStorage.removeItem(LANGUAGE_KEY);
    else localStorage.setItem(LANGUAGE_KEY, JSON.stringify(choice));
  } catch {
    return; // storage disabled: nothing to remember the choice in
  }
  window.location.reload();
}

/** The language picked in the settings, else the first of the browser's languages we have. */
export function detectLanguage(chosen: string, preferred: readonly string[]): LanguageId {
  if (chosen !== "auto" && languageOf(chosen)) return chosen as LanguageId;
  for (const lang of preferred) {
    const found = languageOf(lang.toLowerCase().split("-")[0] ?? "");
    if (found) return found.id;
  }
  return "en";
}

const current: Language = languageOf(
  detectLanguage(
    // no `typeof localStorage` check: with storage blocked (third-party cookies off, e.g. the
    // embed in a private window) the getter itself throws; languagePreference catches that
    languagePreference(),
    typeof navigator === "undefined" ? [] : (navigator.languages ?? [navigator.language]),
  ),
) as Language;

export const language: LanguageId = current.id;
/** BCP-47 tag for number and date formatting. */
export const locale: string = current.locale;
/** "rtl" for Arabic: set on <html>, and the layout follows (CSS logical properties). */
export const direction: "ltr" | "rtl" = current.dir ?? "ltr";

/**
 * The language of Valhalla's route instructions and the voice: the UI language where Valhalla
 * has it, English otherwise (Arabic). Everything spoken goes through `tSpeech`, so a sentence
 * isn't half Arabic, half English.
 */
export const speechLanguage: LanguageId = current.narration ?? current.id;
/** BCP-47 tag for Valhalla's `directions_options.language` and the voice. */
export const speechLocale: string = languageOf(speechLanguage)?.locale ?? "en-US";

type Texts = Record<string, string>;

/** A language's texts in the order of the English ones that load later (0: no text). */
type LaterValues = ReadonlyArray<string | 0>;

let dict: Texts = en;
let ready = language === "en";
let laterKeys: string[] = [];
let laterValues: LaterValues = [];

/**
 * The English texts only later views show: the production build takes them out of the first load
 * (dictionaries.ts), and has every such view's code wait for the file that calls this. Another
 * language has all its texts by then, or gets their keys here.
 */
export function addTexts(texts: Texts): void {
  Object.assign(en, texts);
  laterKeys = Object.keys(texts);
  fillLater();
}

function fillLater(): void {
  laterKeys.forEach((key, i) => {
    const text = laterValues[i];
    if (text) dict[key] = text;
  });
}

/**
 * Start loading the UI language's dictionary as soon as this module runs. Until it resolves,
 * `t` answers in English. Falls back to English when the file can't load (offline before the
 * service worker cached it).
 */
export const languageReady = loadLanguage();

async function loadLanguage(): Promise<void> {
  if (language === "en") return;
  try {
    const loaded = await LOADERS[language]();
    dict = loaded.default;
    laterValues = "later" in loaded ? (loaded.later ?? []) : [];
    fillLater();
  } catch {
    dict = en;
  }
  ready = true;
}

let warned = false;

function lookup(d: Texts, key: string): string {
  if (!ready && !warned && import.meta.env?.DEV) {
    warned = true;
    console.warn(`t("${key}") before languageReady: call it inside a function, not at import`);
  }
  return d[key] ?? (en as Texts)[key] ?? key;
}

function fill(text: string, params?: Record<string, string | number>): string {
  if (!params) return text;
  // A name can itself contain a placeholder or replacement text like "$&".
  return text.replace(/\{(\w+)\}/g, (token, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : token,
  );
}

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return fill(lookup(dict, key), params);
}

const pluralRules = new Map<string, Intl.PluralRules>();

/** The plural form for `n` in a language (by its locale), falling back to `_other`, and to English without one. */
function plural(d: Texts, tag: string, key: PluralKey, n: number): string {
  if (d !== en && d[`${key}_other`] === undefined) return plural(en, "en", key, n);
  let rules = pluralRules.get(tag);
  if (!rules) {
    rules = new Intl.PluralRules(tag);
    pluralRules.set(tag, rules);
  }
  return d[`${key}_${rules.select(n)}`] ?? lookup(d, `${key}_other`);
}

/**
 * A message with a count, in the form the language uses for it: "1 stop" / "3 stops", Polish
 * "2 przystanki" / "5 przystanków". `{n}` in the text is replaced by `n` unless `params` has it.
 */
export function tn(key: PluralKey, n: number, params?: Record<string, string | number>): string {
  return fill(plural(dict, locale, key, n), { n, ...params });
}

/**
 * One of a table's labels (place types, cuisines …) in the UI language. The tables name the
 * required languages; the others have theirs in their dictionary, under `key`.
 */
export function label(
  labels: Record<RequiredLanguageId, string>,
  key: `${"kind" | "cuisine" | "attribute" | "missingKind"}.${string}`,
): string {
  return (labels as Texts)[language] ?? dict[key] ?? labels.en;
}

/** `t` for what the voice says and Valhalla-adjacent text, in `speechLanguage`. */
export function tSpeech(key: MessageKey, params?: Record<string, string | number>): string {
  return fill(lookup(speechLanguage === language ? dict : en, key), params);
}
