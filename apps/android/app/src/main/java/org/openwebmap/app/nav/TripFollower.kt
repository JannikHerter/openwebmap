package org.openwebmap.app.nav

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.openwebmap.app.core.api.FollowAnswer
import org.openwebmap.app.core.api.FollowedTrip
import org.openwebmap.app.core.api.Known
import org.openwebmap.app.core.api.Lost
import org.openwebmap.app.core.api.Said
import org.openwebmap.app.core.api.TransitException
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.brokenAt
import org.openwebmap.app.core.api.ridesOf
import org.openwebmap.app.core.api.withLive

private const val SAME_CHANCES_MS = 5 * 60_000L

/** What a followed trip is asked with: the transit service, or a test's. */
interface TripQuestions {
    /** How it does now, without the chances; null: it can't be followed. */
    suspend fun follow(trip: FollowedTrip): FollowAnswer?

    /** The answer with its chances, which take longer. */
    suspend fun withChances(trip: FollowedTrip, answer: FollowAnswer): FollowAnswer
}

/**
 * The one trip by public transport that somebody is on: asks how it does until it is over. By the
 * clock, not by the position (docs/data-sources/transit.md, "Following a trip").
 */
class TripFollower(private val scope: CoroutineScope, private val questions: TripQuestions, private val clock: () -> Long) {
    private val _state = MutableStateFlow<FollowedTrip?>(null)
    val state: StateFlow<FollowedTrip?> = _state.asStateFlow()
    private var job: Job? = null

    private val _nextAsk = MutableStateFlow<Long?>(null)

    /** When it asks next, epoch ms; null while it asks. */
    val nextAsk: StateFlow<Long?> = _nextAsk.asStateFlow()

    fun start(trip: TransitItinerary, query: String, server: String) = follow(FollowedTrip(trip, query, server))

    /** Goes on another way than the trip's. */
    fun take(way: TransitItinerary) {
        _state.value?.let { follow(it.taking(way)) }
    }

    /** What they say themselves about the ride; null: they take it back. */
    fun say(said: Said?) {
        _state.value?.let { follow(it.copy(said = said)) }
    }

    fun stop() {
        job?.cancel()
        _state.value = null
    }

    private fun follow(trip: FollowedTrip) {
        _state.value = trip
        askOn()
    }

    /** The phone slept, and with it the time until the next question. */
    fun wake() {
        val at = _nextAsk.value ?: return
        if (_state.value != null && clock() >= at) askOn()
    }

    private fun askOn() {
        job?.cancel()
        _nextAsk.value = null
        job = scope.launch {
            while (true) {
                ask()
                val now = clock()
                val current = _state.value ?: return@launch
                if (now > current.over) break
                val wait = current.nextAskMs(now)
                _nextAsk.value = now + wait
                delay(wait)
                _nextAsk.value = null
            }
            _state.value = null
        }
    }

    private fun show(answer: FollowAnswer) = _state.update {
        val now = it?.copy(answer = answer, failed = false)
        if (now?.waitsForLate(clock()) == true) now.copy(said = null, answer = answer.copy(said = null)) else now
    }

    /** An answer with its chances: worked out again when it says something else than `before`, or after a while. */
    private suspend fun rated(asked: FollowedTrip, next: FollowAnswer, before: FollowAnswer?): FollowAnswer {
        if (next.plan?.chances == null) return next
        val old = before?.takeIf { it.known.isNotEmpty() && it.said == next.said && it.own == next.own && it.aboard == next.aboard }
        if (old != null && clock() - old.knownAt < SAME_CHANCES_MS && old.digest() == next.digest()) return next.keeping(old)
        val full = questions.withChances(asked, next)
        // (none this time: what was suggested before still holds)
        return if (full.known.isNotEmpty()) full.copy(knownAt = clock()) else old?.let(next::keeping) ?: full
    }

    private suspend fun ask() {
        val asked = _state.value ?: return
        try {
            val found = questions.follow(asked) ?: return
            val before = asked.answer
            val live = found.rides?.let { withLive(asked.trip, it) } ?: asked.trip
            val broken = brokenAt(ridesOf(live), Known(asked.said, before?.warned))
            val next = found.copy(warned = broken?.takeIf { it.why == Lost.WILL_MISS }?.ride?.index)
            // (a later answer waits for the chances: what is suggested must not come and go)
            if (before == null || before.said != asked.said) show(next)
            show(rated(asked, next, before))
        } catch (e: Exception) {
            if (e !is TransitException && e !is CancellationException) throw e
            currentCoroutineContext().ensureActive()
            // (cancelled, but not by us: another server was chosen, which doesn't know the trip)
            _state.update { it?.copy(failed = true) }
        }
    }
}
