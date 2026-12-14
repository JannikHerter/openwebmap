package org.openwebmap.app.ui

import androidx.compose.material3.ColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertEquals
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
        val device = colorScheme(dark = false, pink.copy(surface = Color.Magenta, primary = Color.Cyan))
        assertEquals(Color.Cyan, device.primary)
        assertEquals(green.surface, device.surface)
    }
}
