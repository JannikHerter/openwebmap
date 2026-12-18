package org.openwebmap.app.data

import android.content.Context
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
    fun `idle camera saves preserve other settings including when both change together`() {
        val settings = Settings(context)
        val camera = Triple(6.96, 50.94, 13.0)
        settings.update { it.copy(camera = camera) }
        assertEquals(setOf("camera"), context.getSharedPreferences("settings", Context.MODE_PRIVATE).all.keys)
        assertEquals(camera, Settings(context).prefs.value.camera)
        settings.update { it.copy(accent = Accent.PURPLE, camera = camera.copy(third = 17.0)) }
        settings.update { it.copy(camera = null) }
        assertEquals(settings.prefs.value, Settings(context).prefs.value)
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
}
