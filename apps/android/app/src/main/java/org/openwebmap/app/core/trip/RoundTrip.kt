package org.openwebmap.app.core.trip

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.TravelMode
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/*
 * Round trips: a port of the web app's trip/roundTrip.ts.
 */

/** Roads wind: a route through points on a circle is about this much longer than the circle. */
private const val ROAD_FACTOR = 1.3
private const val EARTH_M_PER_DEG = 111_320.0

/** The loop lengths offered per mode, in km (web: TripTools' `LOOP_KM`); the second is the first choice. */
fun loopLengthsKm(mode: TravelMode): List<Int> = when (mode) {
    TravelMode.CAR -> listOf(25, 50, 100, 200)
    TravelMode.BIKE -> listOf(10, 25, 50, 100)
    TravelMode.WALK -> listOf(3, 5, 10, 20)
}

/**
 * Three stops on a circle that passes through the start, for a loop of about `distanceM`.
 * `bearing` is the direction the loop leans towards; a different one gives another loop.
 */
fun roundTripPoints(start: LngLat, distanceM: Double, bearing: Double): List<LngLat> {
    val radius = distanceM / (2 * PI * ROAD_FACTOR)
    val lonScale = EARTH_M_PER_DEG * cos(start.lat * PI / 180)
    fun offset(metres: Double, degrees: Double, from: LngLat): LngLat {
        val a = degrees * PI / 180
        return LngLat(from.lon + sin(a) * metres / lonScale, from.lat + cos(a) * metres / EARTH_M_PER_DEG)
    }
    val centre = offset(radius, bearing, start)
    // seen from the centre the start lies at bearing + 180: go round in quarter steps from there
    return listOf(90.0, 180.0, 270.0).map { step -> offset(radius, bearing + 180 + step, centre) }
}

/** True for a round trip: back at the start, with stops in between (web: state.tsx `isLoop`). */
fun isLoop(stops: List<LngLat?>): Boolean {
    val first = stops.firstOrNull()
    val last = stops.lastOrNull()
    return stops.size >= 4 && first != null && last != null && first.lon == last.lon && first.lat == last.lat
}
