import { language } from "./i18n.ts";
import { isFollowing } from "./languages.ts";

/**
 * The imprint and privacy pages (apps/web/public; German is the original) and the page of what works
 * where (coverage-page.ts) in the UI language, in English for the languages without a translation.
 */
export function legalPage(page: "legal-notice" | "privacy" | "coverage"): string {
  if (language === "de" && page !== "coverage")
    return page === "privacy" ? "/datenschutz" : "/impressum";
  return language === "en" || isFollowing(language) ? `/${page}` : `/${language}/${page}`;
}
