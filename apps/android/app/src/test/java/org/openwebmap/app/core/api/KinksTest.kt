package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.TravelMode

/** The web app's directions/kinks.test.ts. */
class KinksTest {
    private val stay = "Links abbiegen um auf L 275 zu bleiben."
    private val toRight = "In Richtung Tübingen nach Rechts abbiegen."

    // The router's answer where the L 275 meets the B 32 in Gammertingen: 6 m before the turn
    // right, where another street begins, the road bends left.
    private val road = VManeuver(
        1, "Auf L 275 Richtung Westen fahren.", "Auf L 275 Richtung Westen fahren.", street_names = listOf("L 275"),
        length = 2.637, time = 204.0, begin_shape_index = 0, end_shape_index = 1, bearing_after = 272,
    )
    private val bend = VManeuver(
        15, stay, "$stay Dann $toRight", stay, listOf("L 275"), length = 0.006, time = 1.0,
        begin_shape_index = 1, end_shape_index = 2, verbal_multi_cue = true, bearing_before = 295, bearing_after = 244,
    )
    private val turn = VManeuver(
        10, toRight, toRight, toRight, listOf("Sigmaringer Straße", "B 32"), length = 0.219, time = 16.0,
        begin_shape_index = 2, end_shape_index = 3, bearing_before = 244, bearing_after = 325,
    )
    private val arrive = VManeuver(4, "Ziel", begin_shape_index = 3, end_shape_index = 3)

    private fun types(vararg turns: VManeuver) = withoutKinks(turns.toList()).map { it.type }

    @Test
    fun `only the turn right is said where the road bends left just before the junction`() {
        val line = listOf(
            LngLat(9.249324, 48.240797), LngLat(9.224691, 48.24478), LngLat(9.224614, 48.244755), LngLat(9.222795, 48.246299),
        )
        val trip = VTrip(listOf(VLeg(encodePolyline(line, 6), listOf(road, bend, turn, arrive))))
        val drive = toRoute(trip, "r", TravelMode.CAR) { "" }.maneuvers
        assertEquals(listOf(1, 10, 4), drive.map { it.type })
        // the bend belongs to the road before it, so nothing is missing in between
        assertEquals(2, drive[0].endShapeIndex)
        assertEquals(205.0, drive[0].timeS, 1e-6)
        assertEquals(2643.0, drive[0].lengthM, 1e-6)
        assertEquals(2, drive[1].beginShapeIndex)
        assertEquals(toRight, drive[1].instruction)
        // somebody on foot sees the bend
        assertEquals(listOf(1, 15, 10, 4), toRoute(trip, "r", TravelMode.WALK) { "" }.maneuvers.map { it.type })
    }

    @Test
    fun `the real turn is named when the one before already speaks of the next`() {
        val before = road.copy(verbal_multi_cue = true, verbal_pre_transition_instruction = "Rechts abbiegen. Dann, in 50 Meter, $stay")
        assertEquals(
            "Rechts abbiegen. Dann, in 50 Meter, $toRight",
            withoutKinks(listOf(before, bend, turn))[0].verbal_pre_transition_instruction,
        )
        // a sentence that can't be corrected would still send people left
        assertEquals(listOf(1, 15, 10), types(before.copy(verbal_pre_transition_instruction = "Rechts, dann links."), bend, turn))
    }

    @Test
    fun `it works the same to the other side, across north and without street names`() {
        val right = bend.copy(type = 9, bearing_before = 10, bearing_after = 60)
        assertEquals(listOf(1, 14), types(road, right, turn.copy(type = 14, bearing_after = 320)))
        assertEquals(listOf(1, 10), types(road.copy(street_names = null), bend.copy(street_names = null), turn))
    }

    @Test
    fun `both turns stay where a driver makes both`() {
        fun kept(b: VManeuver = bend, t: VManeuver = turn) = assertEquals(3, types(road, b, t).size)
        kept(bend.copy(length = 0.011))
        // left onto the main road and right off it again
        kept(bend.copy(street_names = listOf("B 32")))
        kept(bend.copy(street_names = listOf("L 275", "B 32")))
        kept(bend.copy(street_names = null))
        // straight on across it
        kept(t = turn.copy(bearing_after = 314))
        kept(t = turn.copy(type = 15, bearing_after = 200))
        kept(t = turn.copy(type = 26))
        kept(bend.copy(bearing_before = null))
    }
}
