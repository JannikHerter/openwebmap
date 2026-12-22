/**
 * The name of a text's language in the UI language ("German", "Deutsch", "Duits",
 * "allemand"), when it isn't the UI language: a place without a Wikipedia article in the
 * user's language gets the English or the local one (apps/places), and the card says so.
 * Ported to the Android app as core/text/TextLanguage.kt.
 */
export function foreignLanguageName(
  textLang: string | undefined,
  uiLang: string,
): string | undefined {
  if (!textLang) return undefined;
  const base = (tag: string) => tag.toLowerCase().split("-")[0];
  if (base(textLang) === base(uiLang)) return undefined;
  return languageName(textLang, uiLang);
}

export function languageName(textLang: string, uiLang: string): string {
  try {
    const name = new Intl.DisplayNames([uiLang], { type: "language", fallback: "none" }).of(
      textLang,
    );
    return name || textLang;
  } catch {
    return textLang; // not a well-formed tag: the code says more than nothing
  }
}
