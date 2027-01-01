package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode

class DriveTest {
    /** The camera stays close for a while after a turn (Drive3d.kt). */
    @Test
    fun `both rules know how far the last turn is behind`() {
        // north, and from the tenth point on east
        val shape = List(20) { i -> LngLat(9.0 + maxOf(0, i - 9) * 0.001, 48.0 + minOf(i, 9) * 0.001) }
        fun turn(type: Int, at: Int, stop: Int? = null) =
            Maneuver(type = type, instruction = "", lengthM = 0.0, timeS = 0.0, beginShapeIndex = at, endShapeIndex = at, stop = stop)
        val route = Route(
            id = "r", mode = TravelMode.CAR, lengthM = 1700.0, timeS = 200.0, shape = shape,
            maneuvers = listOf(turn(1, 0), turn(10, 9), turn(4, 14, stop = 1), turn(4, 19)),
        )
        val waypoints = listOf(0, 14, 19).map { Place("$it", "$it", shape[it]) }
        val rules = listOf(OldDrive(route, waypoints), CoreDrive(route, waypoints))
        val since = rules.map { rule ->
            (0..18).map { i ->
                val at = LngLat((shape[i].lon + shape[i + 1].lon) / 2, (shape[i].lat + shape[i + 1].lat) / 2)
                val fix = Fix(at, speedMps = 14.0, accuracyM = 5.0)
                rule.moved(fix, asking = false, Speech(VoiceMode.MUTED, false, nowMs = 0)).progress!!.sinceTurnM
            }.also { rule.close() }
        }
        since[0].zip(since[1]).forEach { (old, shared) -> assertEquals(old, shared, 1e-6) }
        // none before the first turn, and none counted from a stop
        assertEquals(List(9) { Double.POSITIVE_INFINITY }, since[1].take(9))
        assertEquals(37.0, since[1][9], 1.0)
        assertEquals(37.0 + 4 * 74.4, since[1][13], 1.0)
        assertEquals(Double.POSITIVE_INFINITY, since[1][14], 0.0)
    }
}
