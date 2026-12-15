/**
 * Tiny i18n: the UI language follows the browser unless the user picked one in the settings
 * (stored on this device). The dictionaries are JSON files in ./locales (one per language, the
 * format translation platforms such as Weblate edit); English is part of the bundle, the
 * others load at startup (`languageReady`), so each visitor downloads only their own.
 *
 * Add a language: a JSON file with every key of en.json, an entry in LANGUAGES and in LOADERS.
 * A missing key is a type error (LOADERS), the plural forms a language needs are checked by
 * i18n.test.ts.
 */
import en from "./locales/en.json" with { type: "json" };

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

/** UI languages, each named in its own language. */
export const LANGUAGES = [
  { id: "en", name: "English", locale: "en-US" },
  { id: "de", name: "Deutsch", locale: "de-DE" },
  { id: "nl", name: "Nederlands", locale: "nl-NL" },
  { id: "fr", name: "Français", locale: "fr-FR" },
  { id: "tr", name: "Türkçe", locale: "tr-TR" },
  // Latin digits: route numbers, Valhalla's text and the map show them (docs/i18n.md#arabic).
  // Valhalla has no Arabic instructions: they and the voice stay English (`speechLanguage`).
  { id: "ar", name: "العربية", locale: "ar-u-nu-latn", dir: "rtl", narration: "en" },
] as const satisfies ReadonlyArray<{
  id: string;
  name: string;
  /** BCP-47 tag for number/date formatting and, without `narration`, Valhalla and the voice. */
  locale: string;
  dir?: "rtl";
  /** The language of route instructions and the voice when Valhalla doesn't have this one. */
  narration?: string;
}>;

export type LanguageId = (typeof LANGUAGES)[number]["id"];
type Language = (typeof LANGUAGES)[number] & {
  dir?: "rtl";
  narration?: LanguageId;
};

/** One file (chunk) per language, loaded on startup: a missing key is a type error here. */
const LOADERS: Record<Exclude<LanguageId, "en">, () => Promise<{ default: Dictionary }>> = {
  de: () => import("./locales/de.json"),
  nl: () => import("./locales/nl.json"),
  fr: () => import("./locales/fr.json"),
  tr: () => import("./locales/tr.json"),
  ar: () => import("./locales/ar.json"),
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

let dict: Dictionary = en;
let ready = language === "en";

/**
 * Start loading the UI language's dictionary as soon as this module runs. Until it resolves,
 * `t` answers in English. Falls back to English when the file can't load (offline before the
 * service worker cached it).
 */
export const languageReady = loadLanguage();

async function loadLanguage(): Promise<void> {
  if (language === "en") return;
  try {
    dict = (await LOADERS[language]()).default;
  } catch {
    dict = en;
  }
  ready = true;
}

let warned = false;

function lookup(d: Dictionary, key: string): string {
  if (!ready && !warned && import.meta.env?.DEV) {
    warned = true;
    console.warn(`t("${key}") before languageReady: call it inside a function, not at import`);
  }
  return (d as Record<string, string>)[key] ?? (en as Record<string, string>)[key] ?? key;
}

function fill(text: string, params?: Record<string, string | number>): string {
  if (!params) return text;
  let out = text;
  for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v));
  return out;
}

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return fill(lookup(dict, key), params);
}

const pluralRules = new Map<string, Intl.PluralRules>();

/** The plural form for `n` in a language, falling back to `_other`. */
function plural(d: Dictionary, lang: string, key: PluralKey, n: number): string {
  let rules = pluralRules.get(lang);
  if (!rules) {
    rules = new Intl.PluralRules(lang);
    pluralRules.set(lang, rules);
  }
  const forms = d as Record<string, string>;
  return forms[`${key}_${rules.select(n)}`] ?? lookup(d, `${key}_other`);
}

/**
 * A message with a count, in the form the language uses for it: "1 stop" / "3 stops", Polish
 * "2 przystanki" / "5 przystanków". `{n}` in the text is replaced by `n` unless `params` has it.
 */
export function tn(key: PluralKey, n: number, params?: Record<string, string | number>): string {
  return fill(plural(dict, language, key, n), { n, ...params });
}

/** `t` for what the voice says and Valhalla-adjacent text, in `speechLanguage`. */
export function tSpeech(key: MessageKey, params?: Record<string, string | number>): string {
  return fill(lookup(speechLanguage === language ? dict : en, key), params);
}
