package org.openwebmap.app.core.nav

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.core.model.Route

/** Written this often, so that a trip's age is counted from its end and not from its last stop. */
private const val ALIVE_MS = 60_000L

/** "Continue to X?", on the phone and the car screen alike. */
data class TripQuestion(val trip: KeptTrip, val status: Status = Status.ASKING) {
    enum class Status { ASKING, ROUTING, FAILED }
}

/**
 * Stores the trip under way until it ends, and asks about one that never did: Android killed the
 * app, or the phone restarted. (The app doesn't go on by itself: it may be opened for something else, long after.)
 */
class TripKeeper(
    /** Main-thread scope that outlives the screens (the application's). */
    private val scope: CoroutineScope,
    /** One thread, so that nothing written later is overtaken. */
    private val io: CoroutineDispatcher,
    private val trips: StateFlow<NavState?>,
    private val store: TripStore,
    private val now: () -> Long,
    /** Whether this route is a track the trip follows. */
    private val followsTrack: (Route) -> Boolean,
    private val wayOn: suspend (KeptTrip) -> WayOn?,
    private val start: (KeptTrip, WayOn) -> Unit,
) {
    private val writer = TripWriter(store, now)
    private val _question = MutableStateFlow<TripQuestion?>(null)
    val question: StateFlow<TripQuestion?> = _question.asStateFlow()
    private var going: Job? = null

    /** The one that goes on. */
    private var continued: KeptTrip? = null

    /** What was written last. */
    private var kept: KeptTrip? = null
    private var alive: Job? = null

    init {
        scope.launch { trips.collect(::onTrip) }
    }

    private fun onTrip(s: NavState?) {
        // a simulated drive is no trip; an arrival is its end
        if (s == null || s.arrived || s.simulated) {
            if (kept == null) return
            kept = null
            alive?.cancel()
            scope.launch(io) { writer.forget() }
            return
        }
        val last = kept
        // While a new route is asked for the waypoints are already the new one's: the stored ones hold.
        val waypoints = if (last != null && s.status != RouteStatus.READY) last.waypoints else s.waypoints
        val reached = (waypoints.size - 2 - s.stopsAhead).coerceAtLeast(0)
        if (last != null && last.route === s.route && last.waypoints === waypoints && last.reached == reached && last.options === s.options) return
        // another trip than the one that is asked about
        if (last == null) answered()
        // (of a trip that goes on the phone doesn't know the track any more)
        val same = (last ?: continued)?.takeIf { it.route?.shape === s.route.shape }
        val trip = KeptTrip(s.route.mode, s.options, waypoints, reached, same?.track ?: followsTrack(s.route), s.route)
        kept = trip
        scope.launch(io) { writer.keep(trip) }
        if (alive?.isActive != true) alive = scope.launch {
            while (true) {
                delay(ALIVE_MS)
                withContext(io) { writer.stillGoing() }
            }
        }
    }

    private fun answered() {
        going?.cancel()
        going = null
        _question.value = null
    }

    /**
     * The app was opened, on the phone or in the car: is there a trip to go on with? Opened for something else,
     * or only shown again, it doesn't [ask], and only a trip that is over its time goes.
     */
    fun look(ask: Boolean = true) {
        fun busy() = trips.value != null || _question.value?.status == TripQuestion.Status.ROUTING
        if (busy()) return
        // (one that is answered while this reads the trip isn't asked again)
        val asked = _question.value != null
        scope.launch {
            val trip = withContext(io) { store.read(now()) }
            when {
                busy() -> Unit
                // (also one that was asked about hours ago, and left without an answer)
                trip == null -> answered()
                ask && !asked && _question.value == null -> _question.value = TripQuestion(trip)
            }
        }
    }

    /** Yes: navigation goes on, with a new route from here if there is one to be had. */
    fun goOn() {
        val asked = _question.value?.takeIf { it.status != TripQuestion.Status.ROUTING } ?: return
        val routing = asked.copy(status = TripQuestion.Status.ROUTING)
        _question.value = routing
        going = scope.launch {
            val way = wayOn(asked.trip)
            // answered otherwise meanwhile (on the other screen, or by starting another trip)
            if (_question.value !== routing) return@launch
            if (way == null) _question.value = asked.copy(status = TripQuestion.Status.FAILED)
            else {
                going = null
                _question.value = null
                continued = asked.trip
                start(asked.trip, way)
            }
        }
    }

    /** No: the trip is over. */
    fun end() {
        if (_question.value == null) return
        answered()
        scope.launch(io) { writer.forget() }
    }
}
