package org.openwebmap.app.car

import androidx.car.app.model.Distance
import androidx.car.app.navigation.model.LaneDirection
import androidx.car.app.navigation.model.Step
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.R
import org.openwebmap.app.core.nav.GpsProblem
import org.openwebmap.app.core.model.Lane
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.ManeuverSign
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.ui.laneIcon
import org.openwebmap.app.ui.maneuverIcon
import androidx.car.app.navigation.model.Maneuver as CarManeuver

class GuidanceTest : CarTest() {
    private fun maneuver(type: Int, exit: Int? = null, sign: ManeuverSign? = null, streets: List<String> = emptyList()) = Maneuver(
        type = type, instruction = "Turn right onto Pfeilstraße.", streetNames = streets, lengthM = 100.0, timeS = 10.0,
        beginShapeIndex = 0, endShapeIndex = 1, roundaboutExit = exit, sign = sign,
    )

    @Test
    fun `every maneuver type of the icons has its car maneuver`() {
        val expected = mapOf(
            1 to CarManeuver.TYPE_DEPART, 2 to CarManeuver.TYPE_DEPART, 3 to CarManeuver.TYPE_DEPART,
            4 to CarManeuver.TYPE_DESTINATION, 5 to CarManeuver.TYPE_DESTINATION_RIGHT, 6 to CarManeuver.TYPE_DESTINATION_LEFT,
            9 to CarManeuver.TYPE_TURN_SLIGHT_RIGHT, 18 to CarManeuver.TYPE_ON_RAMP_SLIGHT_RIGHT,
            20 to CarManeuver.TYPE_OFF_RAMP_SLIGHT_RIGHT, 10 to CarManeuver.TYPE_TURN_NORMAL_RIGHT,
            11 to CarManeuver.TYPE_TURN_SHARP_RIGHT, 12 to CarManeuver.TYPE_U_TURN_RIGHT, 13 to CarManeuver.TYPE_U_TURN_LEFT,
            14 to CarManeuver.TYPE_TURN_SHARP_LEFT, 15 to CarManeuver.TYPE_TURN_NORMAL_LEFT,
            16 to CarManeuver.TYPE_TURN_SLIGHT_LEFT, 19 to CarManeuver.TYPE_ON_RAMP_SLIGHT_LEFT,
            21 to CarManeuver.TYPE_OFF_RAMP_SLIGHT_LEFT, 23 to CarManeuver.TYPE_KEEP_RIGHT, 24 to CarManeuver.TYPE_KEEP_LEFT,
            25 to CarManeuver.TYPE_MERGE_SIDE_UNSPECIFIED, 37 to CarManeuver.TYPE_MERGE_RIGHT, 38 to CarManeuver.TYPE_MERGE_LEFT,
            26 to CarManeuver.TYPE_ROUNDABOUT_ENTER_CCW, 27 to CarManeuver.TYPE_ROUNDABOUT_EXIT_CCW,
            28 to CarManeuver.TYPE_FERRY_BOAT, 29 to CarManeuver.TYPE_STRAIGHT,
            // continue, becomes, stay straight, ramp straight
            8 to CarManeuver.TYPE_STRAIGHT, 7 to CarManeuver.TYPE_NAME_CHANGE, 22 to CarManeuver.TYPE_STRAIGHT,
            17 to CarManeuver.TYPE_STRAIGHT,
        )
        for ((valhalla, car) in expected) assertEquals("type $valhalla", car, carManeuverType(valhalla).type)
    }

    @Test
    fun `a roundabout names its exit when Valhalla does`() {
        assertEquals(CarManeuverType(CarManeuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CCW, 3), carManeuverType(26, 3))
        assertEquals(CarManeuverType(CarManeuver.TYPE_ROUNDABOUT_ENTER_CCW), carManeuverType(26, null))
        assertEquals(CarManeuverType(CarManeuver.TYPE_ROUNDABOUT_ENTER_CCW), carManeuverType(26, 0))
        // an exit count on anything else is not passed on: the library would refuse it
        assertNull(carManeuverType(10, 2).roundaboutExit)
    }

    @Test
    fun `where people drive on the left, roundabouts go clockwise and a lane's U-turn to the right`() {
        assertEquals(CarManeuverType(CarManeuver.TYPE_ROUNDABOUT_ENTER_CW), carManeuverType(26, null, driveOnLeft = true))
        assertEquals(CarManeuverType(CarManeuver.TYPE_ROUNDABOUT_EXIT_CW), carManeuverType(27, null, driveOnLeft = true))
        val lane = Lane(listOf("uturn"), valid = true, driveOnLeft = true)
        val step = carStep(carContext, maneuver(26, 2).copy(driveOnLeft = true), "en", listOf(lane))
        assertEquals(CarManeuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CW, step.maneuver?.type)
        assertEquals(2, step.maneuver?.roundaboutExitNumber)
        assertEquals(R.drawable.ic_roundabout_enter_clockwise, step.maneuver?.icon?.icon?.resId)
        assertEquals(LaneDirection.SHAPE_U_TURN_RIGHT, step.lanes.single().directions.single().shape)
        assertEquals(R.drawable.ic_uturn_right, laneIcon(lane))
        assertEquals(R.drawable.ic_roundabout_exit_clockwise, maneuverIcon(27, driveOnLeft = true))
    }

    @Test
    fun `every type Valhalla knows, and ones it may add, makes a valid step`() {
        for (type in 0..50) {
            for (exit in listOf(null, 0, 2)) {
                val step: Step = carStep(carContext, maneuver(type, exit), "en")
                assertEquals("Turn right onto Pfeilstraße.", step.cue?.toString())
                assertTrue(step.maneuver?.icon != null)
            }
        }
        assertEquals(2, carStep(carContext, maneuver(26, 2), "en").maneuver?.roundaboutExitNumber)
    }

    @Test
    fun `the road of a step is the sign, or else the street`() {
        val sign = ManeuverSign(exitNumber = "16", branch = listOf("A 3"), toward = listOf("Oberhausen", "Frankfurt"))
        assertEquals("Exit 16 · A 3 · Oberhausen / Frankfurt", carStep(carContext, maneuver(20, sign = sign), "en").road?.toString())
        assertEquals("Wetstraat", carStep(carContext, maneuver(10, streets = listOf("Rue de la Loi - Wetstraat")), "nl").road?.toString())
        assertNull(carStep(carContext, maneuver(10), "en").road)
    }

    @Test
    fun `a landmark at the turn follows the instruction`() {
        assertEquals("Turn right onto Pfeilstraße. · at Aral", carStep(carContext, maneuver(10), "en", landmark = "Aral").cue?.toString())
    }

    @Test
    fun `a step carries its lanes for the cluster and a picture of them for the screen`() {
        val lanes = listOf(
            Lane(listOf("left"), valid = false),
            Lane(listOf("straight", "right"), valid = true, validIndication = "right"),
            Lane(listOf("slight right"), valid = true),
        )
        val step = carStep(carContext, maneuver(10), "en", lanes)
        assertEquals(3, step.lanes.size)
        assertEquals(listOf(LaneDirection.SHAPE_NORMAL_LEFT), step.lanes[0].directions.map { it.shape })
        assertEquals(listOf(false), step.lanes[0].directions.map { it.isRecommended })
        // of a lane for straight on and right, right is the way to go
        assertEquals(listOf(LaneDirection.SHAPE_STRAIGHT to false, LaneDirection.SHAPE_NORMAL_RIGHT to true), step.lanes[1].directions.map { it.shape to it.isRecommended })
        assertEquals(listOf(true), step.lanes[2].directions.map { it.isRecommended })
        assertTrue(step.lanesImage != null)
        // none: no lanes, no picture
        assertEquals(0, carStep(carContext, maneuver(10), "en").lanes.size)
        assertNull(carStep(carContext, maneuver(10), "en", emptyList()).lanesImage)
        assertEquals(LaneDirection.SHAPE_UNKNOWN, laneShape("merge to left"))
    }

    @Test
    fun `distances are rounded as the phone rounds them`() {
        assertEquals(Distance.create(40.0, Distance.UNIT_METERS), carDistance(44.0))
        assertEquals(Distance.create(350.0, Distance.UNIT_METERS), carDistance(340.0))
        assertEquals(Distance.create(1.0, Distance.UNIT_KILOMETERS_P1), carDistance(980.0))
        assertEquals(Distance.create(2.4, Distance.UNIT_KILOMETERS_P1), carDistance(2449.0))
        assertEquals(Distance.create(31.0, Distance.UNIT_KILOMETERS), carDistance(31_400.0))
        assertEquals(Distance.create(0.0, Distance.UNIT_METERS), carDistance(-5.0))
        assertEquals(Distance.create(100.0, Distance.UNIT_FEET), carDistance(30.0, DistanceUnits.MILES))
        assertEquals(Distance.create(1.3, Distance.UNIT_MILES_P1), carDistance(2043.0, DistanceUnits.MILES))
        assertEquals(Distance.create(108.0, Distance.UNIT_MILES), carDistance(173_100.0, DistanceUnits.MILES))
    }

    @Test
    fun `texts from outside are cut to one bounded line`() {
        assertEquals("Kölner Dom", " Kölner\n Dom ".forCar())
        val long = "x".repeat(500).forCar()
        assertEquals(120, long.length)
        assertTrue(long.endsWith("…"))
    }

    @Test
    fun `the trip for the host has the next two steps and the destination`() {
        startTrip()
        // before the first fix: no steps yet, the whole route to go
        val waiting = carTrip(carContext, container.navigation.state.value!!.copy(fix = null, progress = null), "en")
        assertTrue(waiting.isLoading)
        assertTrue(waiting.steps.isEmpty())
        assertEquals("Rudolfplatz", waiting.destinations.single().name?.toString())

        driveTo(container.navigation.state.value!!.route.shape.first())
        val state = container.navigation.state.value!!
        val trip = carTrip(carContext, state, "en")
        assertFalse(trip.isLoading)
        assertEquals(2, trip.steps.size)
        assertEquals(2, trip.stepTravelEstimates.size)
        assertEquals(CarManeuver.TYPE_TURN_SLIGHT_LEFT, trip.steps[0].maneuver?.type)
        assertEquals("Bear left onto Komödienstraße.", trip.steps[0].cue?.toString())
        assertEquals(carDistance(state.progress!!.distanceToNextM), trip.stepTravelEstimates[0].remainingDistance)

        // the position is lost (a tunnel): the step and its distance are where the car was,
        // so the cluster gets the trip as loading, with the destination only
        val lost = carTrip(carContext, state.copy(gps = GpsProblem.WAITING), "en")
        assertTrue(lost.isLoading)
        assertTrue(lost.steps.isEmpty())
        assertEquals("Rudolfplatz", lost.destinations.single().name?.toString())
        assertEquals(carDistance(state.progress!!.remainingM), trip.destinationTravelEstimates.single().remainingDistance)
        assertTrue(trip.destinationTravelEstimates.single().remainingTimeSeconds in 300..420)

        // while a new route is looked for there are no steps to show
        val rerouting = carTrip(carContext, state.copy(status = RouteStatus.REROUTING), "en")
        assertTrue(rerouting.isLoading)
        assertTrue(rerouting.steps.isEmpty())

        val arrived = carTrip(carContext, state.copy(arrived = true), "en")
        assertFalse(arrived.isLoading)
        assertTrue(arrived.steps.isEmpty())
        assertEquals(0L, arrived.destinationTravelEstimates.single().remainingTimeSeconds)
    }
}
