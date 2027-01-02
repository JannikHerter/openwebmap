package org.openwebmap.app.nav

import android.util.Log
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

    fun start(trip: TransitItinerary, query: String, server: String) = follow(FollowedTrip(trip, query, server, heardAt = clock()))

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
                if (now > current.over(now)) break
                val wait = current.nextAskMs(now)
                _nextAsk.value = now + wait
                delay(wait)
                _nextAsk.value = null
            }
            _state.value = null
        }
    }

    private fun show(answer: FollowAnswer) = _state.update {
        // (what they said may have been settled meanwhile, below)
        val now = it?.copy(answer = answer.copy(said = it.said), failed = false)
        if (now?.waitsForLate(clock()) == true) now.copy(said = null, answer = answer.copy(said = null)) else now
    }

    /**
     * The new times at once, then with the chances: worked out again when the answer says something else than
     * `before`, or after a while. What was known of a way holds until then, also when that fails.
     */
    private suspend fun showRated(asked: FollowedTrip, next: FollowAnswer, before: FollowAnswer?) {
        val kept = next.keeping(before)
        val fresh = kept.knownAt != null && clock() - kept.knownAt < SAME_CHANCES_MS && before?.digest() == next.digest()
        if (next.plan?.chances == null || fresh) return show(kept)
        show(kept.copy(pending = before == null || before.pending || before.problem != next.problem))
        val full = questions.withChances(asked, next)
        // (none: asked for again the next time)
        show(if (full.known.isEmpty()) kept.copy(knownAt = null) else full.copy(knownAt = clock()))
    }

    private suspend fun ask() {
        val asked = _state.value ?: return
        try {
            val before = asked.answer
            val found = questions.follow(asked)?.withTimesOf(before)?.holding(asked) ?: return
            val live = found.rides?.let { withLive(asked.trip, it) } ?: asked.trip
            val broken = brokenAt(ridesOf(live), Known(asked.said, before?.warned))
            val warned = broken?.takeIf { it.why == Lost.WILL_MISS }?.ride?.index
            val problem = "${broken?.why} ${broken?.ride?.index} ${found.own} ${found.aboard}"
            showRated(asked, found.copy(warned = warned, problem = problem, broken = broken != null || asked.said?.aboard == false), before)
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            // (whatever it is, the trip goes on: nobody else tells them that it stopped)
            if (e !is TransitException && e !is CancellationException) Log.e("OpenWebMap", "unexpected error of a followed trip", e)
            // (cancelled, but not by us: another server was chosen, which doesn't know the trip)
            _state.update { it?.copy(failed = true) }
        }
    }
}
