package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.openwebmap.app.core.model.Place

private val separators = Regex("[^\\p{L}\\p{N}]+")

private fun words(s: String) = normalize(s).replace("ß", "ss").split(separators).filter { it.isNotEmpty() }

/** As in web's asYouType.ts, keep only rows that still match every word typed since. */
internal fun stillMatching(places: List<Place>, text: String): List<Place> {
    val wanted = words(expandAbbreviations(text))
    if (wanted.isEmpty()) return emptyList()
    return places.filter { place ->
        val have = words(listOfNotNull(place.name, place.address, place.tags["name"]).joinToString(" "))
        wanted.all { w -> have.any { it.startsWith(w) } }
    }
}

/**
 * One phone field, on Main. The exact search still owns the cache, errors and completion.
 * While the text grows, let one cheap local suggestion request survive subsequent keys.
 */
internal class PhoneSuggestions(
    private val scope: CoroutineScope,
    private val nowMs: () -> Long,
    private val key: (String) -> SuggestionKey,
    private val online: () -> Boolean,
    private val preview: suspend (SuggestionKey) -> List<Place>,
    private val loading: (List<Place>) -> Unit,
) {
    private val session = SuggestionSession(nowMs)
    private var exact: Job? = null
    private var early: Job? = null
    private var lastPreview: Long? = null
    private var lastEdit = 0L
    private var text = ""
    private var source: SuggestionKey? = null
    private var rows = emptyList<Place>()

    fun cancel() {
        exact?.cancel()
        early?.cancel()
        text = ""
        source = null
        rows = emptyList()
    }

    private fun current(request: SuggestionKey) = online() && request == key(request.text)

    fun previewIsCurrent() = source?.let(::current) == true

    fun search(
        query: String,
        submit: Boolean,
        allowPreview: Boolean,
        find: suspend (SuggestionKey) -> Found,
        done: (Found) -> Unit,
        failed: () -> Unit,
    ) {
        // A postcode like 50667 would match "Domkloster 5" even at house 4.
        // Leave numbers to the exact search, which understands addresses.
        val extending = !submit && allowPreview && text.isNotEmpty() && query.length > text.length &&
            query.startsWith(text) && query.none(Char::isDigit)
        if (extending && (source == null || previewIsCurrent())) exact?.cancel() else cancel()
        val now = nowMs()
        val interval = now - lastEdit
        lastEdit = now
        text = query
        val context by lazy { key(query) }
        val cached = if (submit) null else session.cached(query) { if (online()) context else null }
        if (cached != null) {
            early?.cancel()
            source = context
            rows = cached
            done(Found(cached))
            return
        }

        if (rows.isNotEmpty()) rows = stillMatching(rows, query)
        loading(rows)
        // Never fan out a burst into five HTTP calls per key. Try again only if the
        // previous prefix no longer helps, at most once per 600 ms. Pasting needs none.
        // An explicit airport code needs the filtered airport lookup in the full search.
        if (extending && query.trim().length >= 3 && queryAsAirportCode(query) != query.trim() &&
            rows.isEmpty() && early?.isActive != true &&
            lastPreview?.let { now - it < 600 } != true && online()
        ) {
            source = context
            lastPreview = now
            early = startPreview(context)
        }

        // A 150–200 ms typist would otherwise start and cancel a full search every
        // other key. Allow one more key while a preview is pending or still ambiguous.
        // Keep the usual cadence for a single candidate, exact name or house number.
        val batching = extending && interval in 120L..200L && (rows.size > 1 || early?.isActive == true) &&
            rows.none { it.name.equals(query, ignoreCase = true) }
        exact = scope.launch {
            if (!submit) {
                session.waitForPause(query)
                // Keep the original request slots even when we skip sending one. Otherwise
                // an intermediate search can take the slot the final spelling would have had.
                if (batching) delay(now + interval + 10 - nowMs())
            }
            // The full search may need all five foreground HTTP slots.
            early?.cancel()
            val request = key(query)
            val answer = try {
                find(request)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (isActive) {
                    rows = emptyList()
                    failed()
                }
                return@launch
            }
            if (!isActive) return@launch
            session.remember(request, answer)
            source = request
            rows = if (answer.fromPhone || !allowPreview) emptyList() else answer.places
            done(answer)
        }
    }

    private fun startPreview(request: SuggestionKey) = scope.launch {
        val places = try {
            preview(request)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return@launch
        }
        if (isActive && current(request)) {
            rows = stillMatching(places, text)
            loading(rows)
        }
    }
}
