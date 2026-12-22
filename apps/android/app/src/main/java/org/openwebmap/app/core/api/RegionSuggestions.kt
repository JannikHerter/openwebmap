package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.offline.OfflineRegion

/**
 * One phone search field, on Main. While an exact search is still waiting, offer the same
 * spelling from the downloaded regions. Only the normal search can finish or fill the cache.
 */
internal class RegionSuggestions(
    private val scope: CoroutineScope,
    private val nowMs: () -> Long,
    private val available: () -> List<OfflineRegion>,
    private val current: (SuggestionKey) -> Boolean,
) {
    class Preview(
        val key: SuggestionKey,
        val regions: List<OfflineRegion>,
        val places: List<Place>,
        /** A finger is on the list; the same one for as long as it shows rows. */
        val touched: MutableStateFlow<Boolean>,
    )

    private val shown = MutableStateFlow<Preview?>(null)
    val preview = shown.asStateFlow()

    /** How long the last answer took if it was the server's, else 0. */
    private var usualMs = 0L

    fun canChoose(rows: Preview) = rows === shown.value && current(rows.key) && rows.regions == available()

    fun regionsChanged() {
        val rows = shown.value ?: return
        if (rows.regions != available()) shown.value = null
    }

    fun clear() {
        shown.value = null
    }

    /** The text changed: the rows that still fit stay while its own search is on its way. */
    fun typed(text: String) {
        val rows = shown.value ?: return
        if (text == rows.key.text) return
        // (a number must be the address itself: "4" also starts the postcode 45127)
        val fitting = if (text.any(Char::isDigit)) matching(text, rows.places) else stillMatching(rows.places, text)
        shown.value = if (fitting.isEmpty()) null else Preview(rows.key.copy(text = text), rows.regions, fitting, rows.touched)
    }

    /** `phone`: the same search in the downloaded regions; null where they can't stand in for it. */
    suspend fun find(key: SuggestionKey, phone: (suspend () -> Found)?, normal: suspend () -> Found): Found {
        val request = currentCoroutineContext().job
        val regions = available()
        // Short prefixes and 3–4 character airport codes need the full search.
        val lookup = if (phone == null || key.text.trim().length < 5 || regions.isEmpty()) null else {
            // A sibling in the field's scope: cancelling a blocking SQLite read can't stop it
            // halfway through. A server reply must never have to join that read.
            scope.launch {
                // After the typing pause, give the server the first chance: longer where its
                // answers usually take longer, or its rows would replace these a moment later.
                delay((2 * usualMs).coerceIn(250, 1000))
                fun wanted() = request.isActive && current(key) && regions == available()
                if (!wanted()) return@launch
                val answer = try {
                    phone()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    return@launch
                }
                val matches = matching(key.text, answer.places)
                if (!answer.fromPhone || matches.isEmpty()) return@launch
                awaitRelease()
                if (isActive && wanted()) shown.value = Preview(key, regions, matches, shown.value?.touched ?: MutableStateFlow(false))
            }
        }
        val began = nowMs()
        try {
            val answer = normal()
            usualMs = if (answer.fromPhone) 0 else nowMs() - began
            return answer
        } finally {
            lookup?.cancel()
            // (cancelled by the next key: `typed` has kept what fits it)
            if (request.isActive) {
                awaitRelease()
                clear()
            }
        }
    }

    /** A tap belongs to the place under the finger when it went down. */
    private suspend fun awaitRelease() {
        shown.value?.touched?.first { !it }
    }

    // Keep only the leading direct matches, in the phone's order. In a Cologne download
    // "Amsterdam" finds Amsterdamer Straße. Leave that and fuzzy matches to the final answer.
    private fun matching(text: String, places: List<Place>): List<Place> {
        val query = normalize(expandAbbreviations(text.trim()))
        return places.takeWhile { place ->
            val name = normalize(place.name)
            when {
                name == query -> true
                query.any(Char::isDigit) -> normalize(place.address.orEmpty().substringBefore(',')) == query
                else -> name.startsWith("$query ")
            }
        }
    }
}
