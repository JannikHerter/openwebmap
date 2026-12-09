package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TextLanguageTest {
    @Test
    fun `names another language in the UI language`() {
        assertEquals("German", foreignLanguageName("de", "en"))
        assertEquals("Englisch", foreignLanguageName("en", "de"))
        assertEquals("Duits", foreignLanguageName("de", "nl"))
        assertEquals("néerlandais", foreignLanguageName("nl", "fr"))
    }

    @Test
    fun `says nothing for the UI language or no language`() {
        assertNull(foreignLanguageName("de", "de"))
        assertNull(foreignLanguageName("en-GB", "en"))
        assertNull(foreignLanguageName(null, "en"))
        assertEquals("qaa", foreignLanguageName("qaa", "en"))
    }
}
