package org.openwebmap.app.core.nav

import kotlin.math.max
import kotlin.math.roundToInt

/**
 * The whole trip as a bar, in metres: how long it is, how much of it is behind, and where the
 * stops still to come are. By distance, not by time: at a stop with a stay the bar waits there.
 */
data class TripBar(val lengthM: Int, val doneM: Int, val stopsM: List<Int>)

/** What was driven before a reroute stays behind: the bar doesn't begin again with each route. */
val NavState.tripBar: TripBar
    get() {
        val alongM = progress?.snap?.alongM ?: 0.0
        val lengthM = progress?.let { alongM + it.remainingM } ?: route.lengthM
        return TripBar(
            lengthM = max(1, (drivenM + lengthM).roundToInt()),
            doneM = (drivenM + alongM).roundToInt(),
            stopsM = stopsAlongM.takeLast(stopsAhead).filterNotNull().map { (drivenM + it).roundToInt() },
        )
    }
