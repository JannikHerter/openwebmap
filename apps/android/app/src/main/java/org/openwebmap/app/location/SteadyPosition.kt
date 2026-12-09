package org.openwebmap.app.location

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Fix

/** Faster than this, the device moves: every fix is shown where it is. */
const val STEADY_MOVING_MPS = 1.0

/** The circle a fix holds the dot in: its accuracy, but at least and at most this. */
const val STEADY_MIN_RADIUS_M = 3.0
const val STEADY_MAX_RADIUS_M = 50.0

/** Without an accuracy a fix holds the dot this close. */
const val STEADY_DEFAULT_RADIUS_M = 10.0

/**
 * The position dot, held still while the device stands: a phone lying on the table gets fixes
 * a few metres apart every second (more indoors), and the dot hopped about with them, the
 * following map under it. A fix whose own accuracy still takes in the position shown says
 * nothing new: the dot stays where it is, with the new fix's accuracy and age. Moving (or out
 * of that circle), the fix is shown as it is.
 *
 * Only for the map's dot and the camera following it: navigation and route starts use the
 * fixes as they come.
 */
class SteadyPosition {
    private var shown: Fix? = null

    /** The fix to draw for this one. */
    fun add(fix: Fix): Fix {
        val last = shown
        val radius = (fix.accuracyM ?: STEADY_DEFAULT_RADIUS_M).coerceIn(STEADY_MIN_RADIUS_M, STEADY_MAX_RADIUS_M)
        val next = if (
            last != null &&
            (fix.speedMps ?: 0.0) < STEADY_MOVING_MPS &&
            distanceM(last.lngLat, fix.lngLat) <= radius
        ) fix.copy(lngLat = last.lngLat) else fix
        shown = next
        return next
    }
}

/** These fixes as the dot shows them (each collector holds its own dot). */
fun Flow<Fix>.steadied(): Flow<Fix> = flow {
    val steady = SteadyPosition()
    collect { emit(steady.add(it)) }
}
