package org.openwebmap.app.data

import android.content.Context
import androidx.core.content.edit
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** The accent colour and the device's colours are kept in the settings. */
@RunWith(RobolectricTestRunner::class)
class AccentSettingTest {
    private val context: Context = ApplicationProvider.getApplicationContext()

    @After
    fun clear() {
        context.getSharedPreferences("settings", Context.MODE_PRIVATE).edit().clear().commit()
    }

    @Test
    fun `green without the device's colours until chosen, then kept`() {
        val first = Settings(context)
        assertEquals(Accent.GREEN, first.prefs.value.accent)
        assertFalse(first.prefs.value.deviceColors)
        first.update { it.copy(accent = Accent.PURPLE, deviceColors = true) }
        val next = Settings(context).prefs.value
        assertEquals(Accent.PURPLE, next.accent)
        assertTrue(next.deviceColors)
    }

    @Test
    fun `an accent this version doesn't know is green`() {
        // e.g. settings.xml moved over from a newer app on another phone
        context.getSharedPreferences("settings", Context.MODE_PRIVATE).edit { putString("accent", "MAUVE") }
        assertEquals(Accent.GREEN, Settings(context).prefs.value.accent)
    }
}
