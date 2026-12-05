package org.openwebmap.app.core.text

import java.time.Instant
import kotlin.math.roundToLong

/** How long ago, in the unit it is said in (web: lib/format.ts `formatAgo`). */
sealed interface Ago {
    data object JustNow : Ago
    data class Minutes(val n: Long) : Ago
    data class Hours(val n: Long) : Ago
    data object Yesterday : Ago
    data class Days(val n: Long) : Ago
}

/** "just now", "5 min ago", "3 h ago" (up to a day and a half), "yesterday", "4 days ago"; null for a time that can't be read. */
fun agoOf(iso: String, nowMs: Long): Ago? {
    val at = runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull() ?: return null
    val minutes = ((nowMs - at) / 60_000.0).roundToLong()
    if (minutes < 1) return Ago.JustNow
    if (minutes < 60) return Ago.Minutes(minutes)
    val hours = (minutes / 60.0).roundToLong()
    if (hours < 36) return Ago.Hours(hours)
    val days = (hours / 24.0).roundToLong()
    return if (days < 2) Ago.Yesterday else Ago.Days(days)
}
