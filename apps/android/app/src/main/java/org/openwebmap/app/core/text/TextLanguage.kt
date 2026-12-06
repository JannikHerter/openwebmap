package org.openwebmap.app.core.text

import java.util.Locale

/**
 * The name of a text's language in the UI language ("German", "Deutsch", "Duits",
 * "allemand"), when it isn't the UI language: a place without a Wikipedia article in the
 * user's language gets the English or the local one, and the card says so
 * (web: place/textLanguage.ts `foreignLanguageName`).
 */
fun foreignLanguageName(textLang: String?, uiLang: String): String? {
    if (textLang.isNullOrBlank()) return null
    fun base(tag: String) = tag.lowercase(Locale.ROOT).substringBefore('-')
    if (base(textLang) == base(uiLang)) return null
    val text = Locale.forLanguageTag(textLang)
    // an unknown or malformed tag: the code says more than nothing
    if (text.language.isEmpty()) return textLang
    val name = text.getDisplayLanguage(Locale.forLanguageTag(uiLang))
    return name.takeIf { it.isNotBlank() && it != text.language } ?: textLang
}
