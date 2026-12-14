package org.openwebmap.app.ui

import androidx.compose.material3.ColorScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.data.Accent

/** The accents the user can choose: readable in both schemes, and green as before. */
class ThemeTest {
    private fun contrast(a: Color, b: Color): Double {
        val (hi, lo) = listOf(a.luminance(), b.luminance()).sortedDescending()
        return (hi + 0.05) / (lo + 0.05)
    }

    /** Text or an icon in the second colour on the first, as the app draws them. */
    private fun pairs(s: ColorScheme) = mapOf(
        "onPrimary on primary (buttons)" to (s.primary to s.onPrimary),
        "primary on background (links, headings)" to (s.background to s.primary),
        "primary on surface (sheets)" to (s.surface to s.primary),
        "onPrimaryContainer on primaryContainer" to (s.primaryContainer to s.onPrimaryContainer),
        "onSecondaryContainer on secondaryContainer (chosen chips)" to (s.secondaryContainer to s.onSecondaryContainer),
        "primary on primaryContainer (the web's chosen tabs)" to (s.primaryContainer to s.primary),
        "inversePrimary on inverseSurface (a snackbar's Undo)" to (s.inverseSurface to s.inversePrimary),
        // what else the chosen route's card (primaryContainer) says: a delay, the distance
        "error on primaryContainer" to (s.primaryContainer to s.error),
        "onSurfaceVariant on primaryContainer" to (s.primaryContainer to s.onSurfaceVariant),
        "error on surface" to (s.surface to s.error),
    )

    @Test
    fun `every accent is readable (at least 4,5 to 1) in the light and the dark scheme`() {
        for (accent in Accent.entries) for (dark in listOf(false, true)) {
            for ((what, pair) in pairs(colorScheme(dark, accent))) {
                val ratio = contrast(pair.first, pair.second)
                assertTrue("$accent ${if (dark) "dark" else "light"}: $what is $ratio", ratio >= 4.5)
            }
        }
    }

    /**
     * Material You's colours for a few wallpapers (Material Theme Builder: its baseline purple,
     * a blue, a red, an olive and a green) and Android 14's monochrome theme: primary, onPrimary,
     * onPrimaryContainer (the device's text on its own container, not taken), inversePrimary.
     */
    private val devicePalettes = listOf(
        listOf(0xFF000000, 0xFFE2E2E2, 0xFFFFFFFF, 0xFFC6C6C6) to listOf(0xFFFFFFFF, 0xFF1B1B1B, 0xFF000000, 0xFF474747),
        listOf(0xFF6750A4, 0xFFFFFFFF, 0xFF21005D, 0xFFD0BCFF) to listOf(0xFFD0BCFF, 0xFF381E72, 0xFFEADDFF, 0xFF6750A4),
        listOf(0xFF415F91, 0xFFFFFFFF, 0xFF001B3E, 0xFFAAC7FF) to listOf(0xFFAAC7FF, 0xFF0A305F, 0xFFD6E3FF, 0xFF415F91),
        listOf(0xFF904A43, 0xFFFFFFFF, 0xFF3B0907, 0xFFFFB4AB) to listOf(0xFFFFB4AB, 0xFF561E19, 0xFFFFDAD5, 0xFF904A43),
        listOf(0xFF6D5E0F, 0xFFFFFFFF, 0xFF211B00, 0xFFDBC66E) to listOf(0xFFDBC66E, 0xFF3A3000, 0xFFF8E287, 0xFF6D5E0F),
        listOf(0xFF4C662B, 0xFFFFFFFF, 0xFF102000, 0xFFB1D18A) to listOf(0xFFB1D18A, 0xFF1F3701, 0xFFCDEDA3, 0xFF4C662B),
    )

    @Test
    fun `the device's colours are readable too, on the app's own soft tint`() {
        for ((light, dark) in devicePalettes) for ((isDark, c) in listOf(false to light, true to dark)) {
            val device = if (isDark) {
                darkColorScheme(primary = Color(c[0]), onPrimary = Color(c[1]), onPrimaryContainer = Color(c[2]), inversePrimary = Color(c[3]))
            } else {
                lightColorScheme(primary = Color(c[0]), onPrimary = Color(c[1]), onPrimaryContainer = Color(c[2]), inversePrimary = Color(c[3]))
            }
            for ((what, pair) in pairs(colorScheme(isDark, device))) {
                val ratio = contrast(pair.first, pair.second)
                assertTrue("#%06X ${if (isDark) "dark" else "light"}: $what is $ratio".format(c[0] and 0xFFFFFFL), ratio >= 4.5)
            }
        }
    }

    @Test
    fun `the swatch shows the accent the scheme draws`() {
        for (accent in Accent.entries) for (dark in listOf(false, true)) {
            assertEquals(colorScheme(dark, accent).primary, accentColor(accent, dark))
        }
    }

    @Test
    fun `green, the default, keeps the web's colours`() {
        val light = colorScheme(dark = false, Accent.GREEN)
        assertEquals(Color(0xFF15803D), light.primary)
        assertEquals(Color(0xFFDCFCE7), light.secondaryContainer)
        assertEquals(Color(0xFF14532D), light.onPrimaryContainer)
        assertEquals(Color(0xFF86EFAC), light.inversePrimary)
        val dark = colorScheme(dark = true, Accent.GREEN)
        assertEquals(Color(0xFF22C55E), dark.primary)
        assertEquals(Color(0xFF052E14), dark.onPrimary)
        assertEquals(Color(0xFF14361F), dark.secondaryContainer)
        // (was 0xFF15803D: 3.9:1 on the snackbar)
        assertEquals(Color(0xFF166534), dark.inversePrimary)
    }

    @Test
    fun `an accent changes only the accent's roles, not the surfaces`() {
        val green = colorScheme(dark = false, Accent.GREEN)
        val pink = colorScheme(dark = false, Accent.PINK)
        assertEquals(green.surface, pink.surface)
        assertEquals(green.background, pink.background)
        assertEquals(green.secondary, pink.secondary)
        assertEquals(green.error, pink.error)
        // the device's colours (Material You) likewise: only its accent is taken
        val device = colorScheme(dark = false, pink.copy(surface = Color.Magenta, primary = Color.Cyan, primaryContainer = Color.Red))
        assertEquals(Color.Cyan, device.primary)
        assertEquals(green.surface, device.surface)
        assertNotEquals(Color.Red, device.primaryContainer)
        // … and its text on its own container isn't (white on the monochrome theme's black)
        assertEquals(green.onSurface, colorScheme(dark = false, pink.copy(onPrimaryContainer = Color.White)).onPrimaryContainer)
    }
}
