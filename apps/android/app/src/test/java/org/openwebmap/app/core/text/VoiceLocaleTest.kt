package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Locale

class VoiceLocaleTest {
    @Test
    fun samsungsThreeLetterCodesBecomeTheUsualOnes() {
        assertEquals(Locale.GERMANY, voiceLocale(Locale("deu", "DEU", "f00")))
        assertEquals(Locale("ru", "RU"), voiceLocale(Locale("rus", "RUS", "f00")))
        assertEquals(Locale.UK, voiceLocale(Locale("eng", "GBR", "default")))
        assertEquals("Deutsch (Deutschland)", voiceLocale(Locale("deu", "DEU", "f00")).getDisplayName(Locale.GERMAN))
    }

    @Test
    fun aLanguagesSecondCodeIsTheSameLanguage() {
        assertEquals(Locale.GERMANY, voiceLocale(Locale("ger", "DEU")))
        assertEquals(Locale("nl", "BE"), voiceLocale(Locale("dut", "BEL")))
    }

    @Test
    fun otherLocalesStay() {
        for (tag in listOf("de-DE", "de", "sr-Latn-RS", "es-419", "fil-PH", "und")) {
            val locale = Locale.forLanguageTag(tag)
            assertEquals(locale, voiceLocale(locale))
        }
        assertEquals(Locale("qqq", "QQQ", "f00"), voiceLocale(Locale("qqq", "QQQ", "f00")))
    }
}
