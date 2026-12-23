/**
 * The interface languages, apart from i18n.ts: the build (dictionaries.ts) and
 * scripts/i18n/translations.ts read them too, without a browser and without a dictionary.
 */

interface LanguageInfo {
  id: string;
  /** In the language itself. */
  name: string;
  /** BCP-47 tag for number/date/plural formatting and, without `narration`, Valhalla and the voice. */
  locale: string;
  dir?: "rtl";
  /** The language of route instructions and the voice when Valhalla doesn't have this one. */
  narration?: string;
}

/** The languages every new text needs: a missing one is a type error (i18n.ts `LOADERS`). */
export const REQUIRED_LANGUAGES = [
  { id: "en", name: "English", locale: "en-US" },
  { id: "de", name: "Deutsch", locale: "de-DE" },
  { id: "nl", name: "Nederlands", locale: "nl-NL" },
  { id: "fr", name: "Français", locale: "fr-FR" },
  { id: "tr", name: "Türkçe", locale: "tr-TR" },
  // Latin digits: route numbers, Valhalla's text and the map show them (docs/i18n.md#arabic).
  // Valhalla has no Arabic instructions: they and the voice stay English (`speechLanguage`).
  { id: "ar", name: "العربية", locale: "ar-u-nu-latn", dir: "rtl", narration: "en" },
] as const satisfies readonly LanguageInfo[];

/**
 * Languages that may miss a text: it is English until somebody translates it, and never fails a
 * build or a test. `pnpm translations` lists what is missing (docs/i18n.md#languages-that-may-miss-texts).
 */
export const FOLLOWING_LANGUAGES = [
  { id: "es", name: "Español", locale: "es-ES" },
  { id: "it", name: "Italiano", locale: "it-IT" },
  { id: "pl", name: "Polski", locale: "pl-PL" },
  // not "pt": alone it means Brazil, which counts differently (0 and 1.5 are singular there)
  { id: "pt", name: "Português", locale: "pt-PT" },
  { id: "cs", name: "Čeština", locale: "cs-CZ" },
  { id: "da", name: "Dansk", locale: "da-DK" },
  { id: "sv", name: "Svenska", locale: "sv-SE" },
] as const satisfies readonly LanguageInfo[];

export const LANGUAGES = [...REQUIRED_LANGUAGES, ...FOLLOWING_LANGUAGES] as const;

export type RequiredLanguageId = (typeof REQUIRED_LANGUAGES)[number]["id"];
export type FollowingLanguageId = (typeof FOLLOWING_LANGUAGES)[number]["id"];
export type LanguageId = RequiredLanguageId | FollowingLanguageId;

export const isFollowing = (id: string): id is FollowingLanguageId =>
  FOLLOWING_LANGUAGES.some((l) => l.id === id);

const PLURAL = /^(.+)_(?:zero|one|two|few|many|other)$/;

/** The English text a key belongs to: its own, or for a plural form the `_other` one. */
export function englishFor(en: Record<string, string>, key: string): string | undefined {
  if (en[key] !== undefined) return en[key];
  const base = PLURAL.exec(key)?.[1];
  return base && en[`${base}_other`];
}

const placeholders = (text: string) => new Set(text.match(/\{\w+\}/g) ?? []);

/**
 * Whether a translation still fits the English text: the same placeholders (a plural form may
 * leave one out, "one star"). After a change of the English text it may ask for something the app
 * no longer fills in, or leave out something new.
 */
export function fitsEnglish(en: Record<string, string>, key: string, text: string): boolean {
  const other = en[`${PLURAL.exec(key)?.[1]}_other`];
  const english = other ?? en[key];
  if (english === undefined || !text.trim()) return false;
  const wanted = placeholders(english);
  const has = placeholders(text);
  for (const p of has) if (!wanted.has(p)) return false;
  return other !== undefined || has.size === wanted.size;
}
