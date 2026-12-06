package org.openwebmap.app.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import org.openwebmap.app.data.ThemeChoice

/*
 * The web app's colours (apps/web/src/styles.css) as a Material 3 scheme, so both look like
 * one product. No dynamic (wallpaper) colours: the green is the brand. What is chosen (filter
 * chips, toggle buttons: Material's secondary container) is in the soft green too, as on the web.
 */

private val Light = lightColorScheme(
    primary = Color(0xFF15803D),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFDCFCE7),
    onPrimaryContainer = Color(0xFF14532D),
    secondary = Color(0xFF1E40AF),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFDCFCE7),
    onSecondaryContainer = Color(0xFF14532D),
    background = Color.White,
    onBackground = Color(0xFF111827),
    surface = Color.White,
    onSurface = Color(0xFF111827),
    surfaceVariant = Color(0xFFF3F4F6),
    onSurfaceVariant = Color(0xFF4B5563),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color(0xFFFAFAFA),
    surfaceContainer = Color(0xFFF3F4F6),
    surfaceContainerHigh = Color(0xFFEEF2F7),
    surfaceContainerHighest = Color(0xFFE5E7EB),
    outline = Color(0xFF9CA3AF),
    outlineVariant = Color(0xFFE5E7EB),
    error = Color(0xFFDC2626),
    onError = Color.White,
    errorContainer = Color(0xFFFEE2E2),
    onErrorContainer = Color(0xFF7F1D1D),
    // a snackbar's action ("Undo") on its dark surface
    inversePrimary = Color(0xFF86EFAC),
)

private val Dark = darkColorScheme(
    primary = Color(0xFF22C55E),
    onPrimary = Color(0xFF052E14),
    primaryContainer = Color(0xFF14361F),
    onPrimaryContainer = Color(0xFFBBF7D0),
    secondary = Color(0xFF93C5FD),
    onSecondary = Color(0xFF0B1E4A),
    secondaryContainer = Color(0xFF14361F),
    onSecondaryContainer = Color(0xFFBBF7D0),
    background = Color(0xFF111418),
    onBackground = Color(0xFFE5E7EB),
    surface = Color(0xFF1B1F24),
    onSurface = Color(0xFFE5E7EB),
    surfaceVariant = Color(0xFF242A31),
    onSurfaceVariant = Color(0xFFB6BEC9),
    surfaceContainerLowest = Color(0xFF111418),
    surfaceContainerLow = Color(0xFF171B20),
    surfaceContainer = Color(0xFF1B1F24),
    surfaceContainerHigh = Color(0xFF242A31),
    surfaceContainerHighest = Color(0xFF2B323A),
    outline = Color(0xFF6B7280),
    outlineVariant = Color(0xFF374151),
    error = Color(0xFFF87171),
    onError = Color(0xFF450A0A),
    errorContainer = Color(0xFF7F1D1D),
    onErrorContainer = Color(0xFFFEE2E2),
    inversePrimary = Color(0xFF15803D),
)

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
fun OwmTheme(choice: ThemeChoice, content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (isDark(choice)) Dark else Light, shapes = OwmShapes, content = content)
}
