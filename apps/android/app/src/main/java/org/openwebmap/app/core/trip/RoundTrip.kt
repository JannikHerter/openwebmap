package org.openwebmap.app.core.trip

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.TravelMode
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/*
 * Round trips: a port of the web app's trip/roundTrip.ts.
 */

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
fun roundTripPoints(start: LngLat, distanceM: Double, bearing: Double, mode: TravelMode): List<LngLat> {
    // Allow for detours between stops. With the walking and cycling factor, drives from
    // city centres ran about 20% long at 25–50 km and 10% long at 100–200 km.
    val roadFactor = when {
        mode != TravelMode.CAR -> 1.3
        distanceM <= 50_000 -> 1.6
        else -> 1.4
    }
    val radius = distanceM / (2 * PI * roadFactor)
    val lonScale = EARTH_M_PER_DEG * cos(start.lat * PI / 180)
    fun offset(metres: Double, degrees: Double, from: LngLat): LngLat {
        val a = degrees * PI / 180
        return LngLat(from.lon + sin(a) * metres / lonScale, from.lat + cos(a) * metres / EARTH_M_PER_DEG)
    }
    val centre = offset(radius, bearing, start)
    // seen from the centre the start lies at bearing + 180: go round in quarter steps from there
    return listOf(90.0, 180.0, 270.0).map { step -> offset(radius, bearing + 180 + step, centre) }
}

/** True for a round trip: back at the start, with stops in between (web: trip/roundTrip.ts `isLoop`). */
fun isLoop(stops: List<LngLat?>): Boolean {
    val first = stops.firstOrNull()
    val last = stops.lastOrNull()
    return stops.size >= 4 && first != null && last != null && first.lon == last.lon && first.lat == last.lat
}

/** A big detour on the generated drive, never on a loop the user has since edited. */
fun longDriveLoop(stops: List<LngLat?>, km: Int, bearing: Double, lengthM: Double): Boolean {
    if (lengthM < 1.5 * km * 1000 || !isLoop(stops)) return false
    val start = stops.first() ?: return false
    return stops == listOf(start) + roundTripPoints(start, km * 1000.0, bearing, TravelMode.CAR) + start
}
