package org.openwebmap.app.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.core.text.formatDistance
import java.util.Locale

internal val LocalDistanceUnits = compositionLocalOf { DistanceUnits.KILOMETRES }

@Composable
internal fun displayDistance(meters: Double, locale: Locale): String =
    formatDistance(meters, locale, LocalDistanceUnits.current)
