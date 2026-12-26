package org.openwebmap.app.ui

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import org.openwebmap.app.data.Accent
import org.openwebmap.app.data.ThemeChoice

/*
 * The web app's colours (apps/web/src/styles.css) as a Material 3 scheme, so both look like
 * one product. The green is the brand and the default; the user can choose another accent
 * ([Accent]) or, on Android 12+, the device's (Material You). Only the accent changes: the
 * surfaces stay the web's neutral greys, beside the map. What is chosen (filter chips, toggle
 * buttons: Material's secondary container) is in the soft accent too, as on the web.
 */

private val Light = lightColorScheme(
    primary = Color(0xFF087451),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFDEF5EB),
    onPrimaryContainer = Color(0xFF07543F),
    secondary = Color(0xFF1E40AF),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFDEF5EB),
    onSecondaryContainer = Color(0xFF07543F),
    // the stars of ratings (web: --star)
    tertiary = Color(0xFFA16207),
    background = Color.White,
    onBackground = Color(0xFF152733),
    surface = Color.White,
    onSurface = Color(0xFF152733),
    surfaceVariant = Color(0xFFF1F5F6),
    onSurfaceVariant = Color(0xFF4B5563),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color(0xFFFAFAFA),
    surfaceContainer = Color(0xFFF1F5F6),
    surfaceContainerHigh = Color(0xFFE8EFF2),
    surfaceContainerHighest = Color(0xFFDCE4E8),
    outline = Color(0xFF7F909E),
    outlineVariant = Color(0xFFDCE4E8),
    // Keep the red readable (≥ 4.5:1) on every accent’s soft
    // tint, as a delay on the chosen route's card (ThemeTest)
    error = Color(0xFFB91C1C),
    onError = Color.White,
    errorContainer = Color(0xFFFEE2E2),
    onErrorContainer = Color(0xFF7F1D1D),
    // a snackbar's action ("Undo") on its dark surface
    inversePrimary = Color(0xFF8AF0CB),
)

private val Dark = darkColorScheme(
    primary = Color(0xFF53DFAE),
    onPrimary = Color(0xFF062E24),
    primaryContainer = Color(0xFF163E38),
    onPrimaryContainer = Color(0xFFB0F5DA),
    secondary = Color(0xFF93C5FD),
    onSecondary = Color(0xFF0B1E4A),
    secondaryContainer = Color(0xFF163E38),
    onSecondaryContainer = Color(0xFFB0F5DA),
    tertiary = Color(0xFFFBBF24),
    background = Color(0xFF101923),
    onBackground = Color(0xFFEFF5FA),
    surface = Color(0xFF1C2936),
    onSurface = Color(0xFFEFF5FA),
    surfaceVariant = Color(0xFF263747),
    onSurfaceVariant = Color(0xFFB6BEC9),
    surfaceContainerLowest = Color(0xFF101923),
    surfaceContainerLow = Color(0xFF162330),
    surfaceContainer = Color(0xFF1C2936),
    surfaceContainerHigh = Color(0xFF263747),
    surfaceContainerHighest = Color(0xFF304455),
    outline = Color(0xFF879BAB),
    outlineVariant = Color(0xFF394C5D),
    error = Color(0xFFFF9398),
    onError = Color(0xFF450A0A),
    errorContainer = Color(0xFF7F1D1D),
    onErrorContainer = Color(0xFFFEE2E2),
    inversePrimary = Color(0xFF087451),
)

/**
 * Green follows the web palette. The other accents use Tailwind shades.
 * Each foreground and background pair has at least 4.5:1 contrast (ThemeTest).
 */
private class AccentColors(
    val light: Color,
    val lightSoft: Color,
    val lightOnSoft: Color,
    val lightInverse: Color,
    val dark: Color,
    val darkOn: Color,
    val darkSoft: Color,
    val darkOnSoft: Color,
    val darkInverse: Color,
)

private fun colors(accent: Accent): AccentColors = when (accent) {
    Accent.GREEN -> AccentColors(
        Color(0xFF087451), Color(0xFFDEF5EB), Color(0xFF07543F), Color(0xFF8AF0CB),
        Color(0xFF53DFAE), Color(0xFF062E24), Color(0xFF163E38), Color(0xFFB0F5DA),
        Color(0xFF07543F),
    )
    Accent.TEAL -> AccentColors(
        Color(0xFF0F766E), Color(0xFFCCFBF1), Color(0xFF134E4A), Color(0xFF5EEAD4),
        Color(0xFF2DD4BF), Color(0xFF042F2E), Color(0xFF123333), Color(0xFF99F6E4),
        Color(0xFF115E59),
    )
    Accent.BLUE -> AccentColors(
        Color(0xFF1D4ED8), Color(0xFFDBEAFE), Color(0xFF1E3A8A), Color(0xFF93C5FD),
        Color(0xFF60A5FA), Color(0xFF172554), Color(0xFF192942), Color(0xFFBFDBFE),
        Color(0xFF1E40AF),
    )
    Accent.PURPLE -> AccentColors(
        Color(0xFF7E22CE), Color(0xFFF3E8FF), Color(0xFF581C87), Color(0xFFD8B4FE),
        Color(0xFFC084FC), Color(0xFF3B0764), Color(0xFF2E2042), Color(0xFFE9D5FF),
        Color(0xFF6B21A8),
    )
    Accent.PINK -> AccentColors(
        Color(0xFFBE185D), Color(0xFFFCE7F3), Color(0xFF831843), Color(0xFFF9A8D4),
        Color(0xFFF472B6), Color(0xFF500724), Color(0xFF3B1E31), Color(0xFFFBCFE8),
        Color(0xFF9D174D),
    )
    Accent.ORANGE -> AccentColors(
        Color(0xFFC2410C), Color(0xFFFFEDD5), Color(0xFF7C2D12), Color(0xFFFDBA74),
        Color(0xFFFB923C), Color(0xFF431407), Color(0xFF3D2618), Color(0xFFFED7AA),
        Color(0xFF9A3412),
    )
}

/** The app's scheme with an accent: the web's colours, the accent's roles replaced. */
internal fun colorScheme(dark: Boolean, accent: Accent): ColorScheme {
    val a = colors(accent)
    return if (dark) {
        withAccent(Dark, a.dark, a.darkOn, a.darkSoft, a.darkOnSoft, inverse = a.darkInverse)
    } else {
        withAccent(Light, a.light, Color.White, a.lightSoft, a.lightOnSoft, inverse = a.lightInverse)
    }
}

/**
 * The app's scheme with the device's accent (Material You's [device] scheme, Android 12+). Only
 * its accent and the pairs Material makes readable (onPrimary, inversePrimary) are taken. Its
 * containers are strong tones, and their text colours belong to them (white on near-black in the
 * monochrome theme): the soft tint is a little of the accent on the app's own background, with
 * the app's own text on it, so the red and grey texts of the chosen route's card stay readable
 * too. 10 % in the light scheme (more of a black accent would make the red unreadable), 15 % in
 * the dark one: Material You's dark accent is light (tone 80), so less of it than the dark
 * presets' 19 % of their 500 shades (ThemeTest checks a few palettes; an OEM's own palette is
 * not checked).
 */
internal fun colorScheme(dark: Boolean, device: ColorScheme): ColorScheme {
    val base = if (dark) Dark else Light
    val soft = lerp(base.background, device.primary, if (dark) 0.15f else 0.1f)
    return withAccent(base, device.primary, device.onPrimary, soft, base.onSurface, device.inversePrimary)
}

private fun withAccent(base: ColorScheme, accent: Color, onAccent: Color, soft: Color, onSoft: Color, inverse: Color) =
    base.copy(
        primary = accent,
        onPrimary = onAccent,
        primaryContainer = soft,
        onPrimaryContainer = onSoft,
        secondaryContainer = soft,
        onSecondaryContainer = onSoft,
        inversePrimary = inverse,
        // a tonal elevation's tint (NoServerCard)
        surfaceTint = accent,
    )

/**
 * "Open", "free": the brand's green whatever the accent (an orange or pink one would look
 * like the red of [good] = false: "closed", "in use").
 */
@Composable
@ReadOnlyComposable
internal fun goodOrBad(good: Boolean): Color = when {
    !good -> MaterialTheme.colorScheme.error
    MaterialTheme.colorScheme.surface.luminance() < 0.5f -> colors(Accent.GREEN).dark
    else -> colors(Accent.GREEN).light
}

/** The accent the swatch of [accent] shows: its colour in the scheme the app draws now. */
internal fun accentColor(accent: Accent, dark: Boolean): Color = colors(accent).let { if (dark) it.dark else it.light }

/** Material You's colours exist from Android 12. */
val deviceColorsAvailable: Boolean get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

@Composable
fun isDark(choice: ThemeChoice): Boolean = when (choice) {
    ThemeChoice.SYSTEM -> isSystemInDarkTheme()
    ThemeChoice.LIGHT -> false
    ThemeChoice.DARK -> true
}

/** Chips (Material's small shape) are pills, as the search bar and the web app's chips. */
private val OwmShapes = Shapes(small = CircleShape)

/** The corners of small labels and badges (a transit line, a note on the map): not pills. */
internal val LabelShape = RoundedCornerShape(8.dp)

@Composable
fun OwmTheme(
    choice: ThemeChoice,
    accent: Accent = Accent.GREEN,
    deviceColors: Boolean = false,
    content: @Composable () -> Unit,
) {
    val dark = isDark(choice)
    val context = LocalContext.current
    val scheme = remember(dark, accent, deviceColors, context) {
        if (deviceColors && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            colorScheme(dark, if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context))
        } else {
            colorScheme(dark, accent)
        }
    }
    MaterialTheme(colorScheme = scheme, shapes = OwmShapes, content = content)
}
