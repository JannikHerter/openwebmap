import { language } from "./i18n.ts";
import { isFollowing } from "./languages.ts";

/**
 * The imprint and privacy pages in the UI language (apps/web/public; German is the original), in
 * English for the languages without a translation of them.
 */
export function legalPage(page: "legal-notice" | "privacy"): string {
  if (language === "de") return page === "privacy" ? "/datenschutz" : "/impressum";
  return language === "en" || isFollowing(language) ? `/${page}` : `/${language}/${page}`;
}
