package org.openwebmap.app.core.api

import kotlinx.coroutines.delay
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

/** Everything that can change the order of the suggestions within a single search field. */
internal data class SuggestionKey(
    val text: String,
    val center: LngLat?,
    val zoom: Double,
    val language: String,
    val server: String,
    val limit: Int = 8,
)

/**
 * One phone or car search field, on its UI thread. Give a short prefix more time to grow.
 * For longer words, respond after a short pause while still limiting how often a burst of
 * typing starts a set of requests. A cancelled pause consumes no request slot.
 * The clock must count deep sleep too, so old results expire while the screen is off.
 */
internal class SuggestionSession(private val nowMs: () -> Long) {
    private var lastStart: Long? = null

    suspend fun waitForPause(text: String) {
        val pause = if (text.trim().length < 3) 250L else 120L
        val remaining = lastStart?.let { 250L - (nowMs() - it) } ?: 0L
        delay(maxOf(pause, remaining))
        lastStart = nowMs()
    }

    // Backspacing to a previous spelling is common. Reuse only successful online results
    // less than a minute old. A downloaded region can change or disappear at any moment.
    private class Entry(val key: SuggestionKey, val places: List<Place>, val at: Long)
    private val recent = LinkedHashMap<String, Entry>()

    /** Avoid a location lookup on each key when this text has never been searched. */
    fun cached(text: String, key: () -> SuggestionKey?): List<Place>? {
        val entry = recent[text] ?: return null
        if (nowMs() - entry.at >= 60_000) {
            recent.remove(text)
            return null
        }
        return entry.places.takeIf { key() == entry.key }
    }

    fun remember(key: SuggestionKey, answer: Found, places: List<Place> = answer.places) {
        recent.remove(key.text)
        if (places.isEmpty() || answer.fromPhone || !answer.complete) return
        recent[key.text] = Entry(key, places, nowMs())
        if (recent.size > 12) recent.remove(recent.keys.first())
    }
}
