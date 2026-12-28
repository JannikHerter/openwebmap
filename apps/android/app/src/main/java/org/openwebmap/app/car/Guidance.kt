package org.openwebmap.app.car

import android.graphics.Canvas
import android.graphics.Color
import androidx.car.app.CarContext
import androidx.car.app.model.CarColor
import androidx.car.app.model.CarIcon
import androidx.car.app.model.CarText
import androidx.car.app.model.DateTimeWithZone
import androidx.car.app.navigation.model.Destination
import androidx.car.app.navigation.model.LaneDirection
import androidx.car.app.navigation.model.Step
import androidx.car.app.navigation.model.TravelEstimate
import androidx.car.app.navigation.model.Trip
import androidx.core.content.ContextCompat
import androidx.core.graphics.createBitmap
import androidx.core.graphics.drawable.IconCompat
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Lane
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.ManeuverSign
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.Progress
import org.openwebmap.app.core.nav.TurnShown
import org.openwebmap.app.core.text.oneLanguage
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.core.text.spokenNames
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.core.text.withOneLanguage
import org.openwebmap.app.ui.laneIcon
import org.openwebmap.app.ui.maneuverIcon
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.math.max
import kotlin.math.roundToLong
import androidx.car.app.navigation.model.Lane as CarLane
import androidx.car.app.navigation.model.Maneuver as CarManeuver

/*
 * A trip in the car library's terms: what the navigation screen shows and what the host gets
 * for the instrument cluster and head-up display.
 */

/** The car library's maneuver type and, for roundabouts, the number of the exit to take. */
data class CarManeuverType(val type: Int, val roundaboutExit: Int? = null)

/**
 * Valhalla's maneuver type (TripLeg.Maneuver.Type, as in `ui/Icons.kt`) as the car library's.
 * Displays that draw their own arrows (clusters, head-up displays) go by this, not by our icon.
 * Roundabouts are driven counter-clockwise, and clockwise where people drive on the left.
 */
fun carManeuverType(type: Int, roundaboutExit: Int? = null, driveOnLeft: Boolean = false): CarManeuverType = when (type) {
    1, 2, 3 -> CarManeuverType(CarManeuver.TYPE_DEPART)
    4 -> CarManeuverType(CarManeuver.TYPE_DESTINATION)
    5 -> CarManeuverType(CarManeuver.TYPE_DESTINATION_RIGHT)
    6 -> CarManeuverType(CarManeuver.TYPE_DESTINATION_LEFT)
    7 -> CarManeuverType(CarManeuver.TYPE_NAME_CHANGE)
    9 -> CarManeuverType(CarManeuver.TYPE_TURN_SLIGHT_RIGHT)
    10 -> CarManeuverType(CarManeuver.TYPE_TURN_NORMAL_RIGHT)
    11 -> CarManeuverType(CarManeuver.TYPE_TURN_SHARP_RIGHT)
    12 -> CarManeuverType(CarManeuver.TYPE_U_TURN_RIGHT)
    13 -> CarManeuverType(CarManeuver.TYPE_U_TURN_LEFT)
    14 -> CarManeuverType(CarManeuver.TYPE_TURN_SHARP_LEFT)
    15 -> CarManeuverType(CarManeuver.TYPE_TURN_NORMAL_LEFT)
    16 -> CarManeuverType(CarManeuver.TYPE_TURN_SLIGHT_LEFT)
    18 -> CarManeuverType(CarManeuver.TYPE_ON_RAMP_SLIGHT_RIGHT)
    19 -> CarManeuverType(CarManeuver.TYPE_ON_RAMP_SLIGHT_LEFT)
    20 -> CarManeuverType(CarManeuver.TYPE_OFF_RAMP_SLIGHT_RIGHT)
    21 -> CarManeuverType(CarManeuver.TYPE_OFF_RAMP_SLIGHT_LEFT)
    23 -> CarManeuverType(CarManeuver.TYPE_KEEP_RIGHT)
    24 -> CarManeuverType(CarManeuver.TYPE_KEEP_LEFT)
    25 -> CarManeuverType(CarManeuver.TYPE_MERGE_SIDE_UNSPECIFIED)
    37 -> CarManeuverType(CarManeuver.TYPE_MERGE_RIGHT)
    38 -> CarManeuverType(CarManeuver.TYPE_MERGE_LEFT)
    // the library's "enter and exit" must name the exit; Valhalla leaves it out now and then
    26 -> if (roundaboutExit != null && roundaboutExit >= 1) {
        CarManeuverType(
            if (driveOnLeft) CarManeuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CW else CarManeuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CCW,
            roundaboutExit,
        )
    } else {
        CarManeuverType(if (driveOnLeft) CarManeuver.TYPE_ROUNDABOUT_ENTER_CW else CarManeuver.TYPE_ROUNDABOUT_ENTER_CCW)
    }
    27 -> CarManeuverType(if (driveOnLeft) CarManeuver.TYPE_ROUNDABOUT_EXIT_CW else CarManeuver.TYPE_ROUNDABOUT_EXIT_CCW)
    28 -> CarManeuverType(CarManeuver.TYPE_FERRY_BOAT)
    // continue, stay straight, ramp straight, leaving a ferry, and whatever Valhalla adds
    else -> CarManeuverType(CarManeuver.TYPE_STRAIGHT)
}

/** White on the dark banner of the navigation screen, and on clusters, which are dark too. */
private val MANEUVER_TINT = CarColor.createCustom(Color.WHITE, Color.WHITE)

fun maneuverCarIcon(carContext: CarContext, type: Int, driveOnLeft: Boolean = false): CarIcon =
    carContext.icon(maneuverIcon(type, driveOnLeft), MANEUVER_TINT)

/** "Exit 16 · A 3 A 4 · Oberhausen / Frankfurt", as under the instruction on the phone. */
fun signLine(carContext: CarContext, sign: ManeuverSign): String? {
    val parts = buildList {
        sign.exitNumber?.let { add(carContext.getString(R.string.exitNumber, it)) }
        if (sign.branch.isNotEmpty()) add(sign.branch.joinToString(" "))
        if (sign.toward.isNotEmpty()) add(sign.toward.joinToString(" / "))
    }
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
}

/** A lane's indication ("slight left") as the car library's shape, for displays that draw lanes themselves. */
fun laneShape(indication: String, driveOnLeft: Boolean = false): Int = when (indication) {
    "left" -> LaneDirection.SHAPE_NORMAL_LEFT
    "right" -> LaneDirection.SHAPE_NORMAL_RIGHT
    "slight left" -> LaneDirection.SHAPE_SLIGHT_LEFT
    "slight right" -> LaneDirection.SHAPE_SLIGHT_RIGHT
    "sharp left" -> LaneDirection.SHAPE_SHARP_LEFT
    "sharp right" -> LaneDirection.SHAPE_SHARP_RIGHT
    "uturn" -> if (driveOnLeft) LaneDirection.SHAPE_U_TURN_RIGHT else LaneDirection.SHAPE_U_TURN_LEFT
    "straight" -> LaneDirection.SHAPE_STRAIGHT
    else -> LaneDirection.SHAPE_UNKNOWN
}

/** A lane with its directions; the one to take (of a lane to take) is recommended. */
fun carLane(lane: Lane): CarLane {
    val builder = CarLane.Builder()
    for (indication in lane.indications.ifEmpty { listOf("straight") }) {
        val recommended = lane.valid && (lane.validIndication == null || lane.validIndication == indication)
        builder.addDirection(LaneDirection.create(laneShape(indication, lane.driveOnLeft), recommended))
    }
    return builder.build()
}

/** Pixels of one lane's square in the lanes image (the host scales it to its banner). */
private const val LANE_PX = 96

/**
 * The lanes as the car's banner shows them: one picture of all lanes, the arrows of those to
 * take white, the others faint (as on the phone). The host has no way to draw `Lane`s itself.
 */
fun lanesImage(carContext: CarContext, lanes: List<Lane>): CarIcon {
    val gap = LANE_PX / 8
    val bitmap = createBitmap(lanes.size * LANE_PX + (lanes.size - 1) * gap, LANE_PX)
    val canvas = Canvas(bitmap)
    lanes.forEachIndexed { i, lane ->
        val drawable = ContextCompat.getDrawable(carContext, laneIcon(lane))?.mutate() ?: return@forEachIndexed
        val left = i * (LANE_PX + gap)
        val inset = LANE_PX / 8
        drawable.setBounds(left + inset, inset, left + LANE_PX - inset, LANE_PX - inset)
        drawable.setTint(Color.WHITE)
        drawable.alpha = if (lane.valid) 255 else 90
        drawable.draw(canvas)
    }
    return CarIcon.Builder(IconCompat.createWithBitmap(bitmap)).build()
}

/** A maneuver as the car shows it: its arrow, our instruction (with a landmark: "· at Aral"), and the sign or road to follow. */
fun carStep(carContext: CarContext, maneuver: Maneuver, language: String, lanes: List<Lane>? = null, landmark: String? = null): Step {
    val kind = carManeuverType(maneuver.type, maneuver.roundaboutExit, maneuver.driveOnLeft)
    val carManeuver = CarManeuver.Builder(kind.type).setIcon(maneuverCarIcon(carContext, maneuver.type, maneuver.driveOnLeft))
    kind.roundaboutExit?.let { carManeuver.setRoundaboutExitNumber(it) }
    val instruction = tidyInstruction(withOneLanguage(maneuver.instruction, maneuver.streetNames, language), language)
    val cue = listOfNotNull(instruction.ifEmpty { null }, landmark?.let { carContext.getString(R.string.landmarkAt, it) }).joinToString(" · ").forCar(200)
    val step = if (cue.isEmpty()) Step.Builder() else Step.Builder(cue)
    step.setManeuver(carManeuver.build())
    val road = maneuver.sign?.let { signLine(carContext, it) }
        ?: maneuver.streetNames.firstOrNull()?.let { oneLanguage(it, language) }
    road?.forCar()?.takeIf { it.isNotEmpty() }?.let { step.setRoad(it) }
    if (!lanes.isNullOrEmpty()) {
        lanes.forEach { step.addLane(carLane(it)) }
        step.setLanesImage(lanesImage(carContext, lanes))
    }
    return step.build()
}

/** How far and how long to somewhere, with the time of arrival: on the clock there (`at`), else on the car's; `arrivesAt`: later than the driving alone, with stays at stops. */
fun travelEstimate(meters: Double, seconds: Double, units: DistanceUnits, tripText: String? = null, tripIcon: CarIcon? = null, at: LngLat? = null, arrivesAt: Long? = null): TravelEstimate {
    val s = max(0.0, seconds).roundToLong()
    val zone = at?.let(::zoneAt) ?: ZoneId.systemDefault()
    val arrival = if (arrivesAt == null) ZonedDateTime.now(zone).plusSeconds(s) else Instant.ofEpochMilli(arrivesAt).atZone(zone)
    val estimate = TravelEstimate.Builder(carDistance(meters, units), DateTimeWithZone.create(arrival))
        .setRemainingTimeSeconds(s)
    tripText?.let { estimate.setTripText(CarText.create(it)) }
    tripIcon?.let { estimate.setTripIcon(it) }
    return estimate.build()
}

/** Seconds to the next maneuver: the share of the stretch before it that is still to drive. */
fun secondsToNext(state: NavState, progress: Progress): Double {
    val before = state.route.maneuvers.getOrNull(progress.nextIndex - 1) ?: return 0.0
    if (before.lengthM <= 0) return 0.0
    return before.timeS * (progress.distanceToNextM / before.lengthM).coerceIn(0.0, 1.0)
}

/** The second maneuver is worth showing when the first is close: "turn right, then left". */
fun showsNextStep(progress: Progress): Boolean {
    val next = progress.next ?: return false
    return progress.after != null && !next.isArrival && progress.distanceToNextM < 600
}

/**
 * The trip for the host (cluster, head-up display): the maneuver coming up, the one after it,
 * and the destination with what is left to drive. Without a position, or while a new route is
 * looked for, it is "loading": the library allows no steps then.
 */
fun carTrip(carContext: CarContext, state: NavState, language: String, units: DistanceUnits = DistanceUnits.KILOMETRES): Trip {
    val trip = Trip.Builder()
    val progress = state.progress
    // without a position the last step and its distance are where the car was, not where it
    // is: the cluster shows the trip as loading instead (as while a new route is looked up).
    // The same rule as on the screens.
    val settled = progress != null && state.turnShown == TurnShown.LIVE
    val destination = state.destination
    if (destination != null) {
        val place = Destination.Builder().setName(destination.name.forCar().ifEmpty { "?" })
        destination.address?.let { spokenNames(it, emptyList(), destination.country) }?.forCar()?.takeIf { it.isNotEmpty() }?.let { place.setAddress(it) }
        val estimate = when {
            state.arrived -> travelEstimate(0.0, 0.0, units)
            else -> travelEstimate(progress?.remainingM ?: state.route.lengthM, state.remainingS, units, at = destination.lngLat, arrivesAt = state.arrivesAt(System.currentTimeMillis()))
        }
        trip.addDestination(place.build(), estimate)
    }
    if (settled && !state.arrived) {
        val next = progress.next
        if (next != null) {
            val toNext = secondsToNext(state, progress)
            trip.addStep(carStep(carContext, next, language, state.lanes), travelEstimate(progress.distanceToNextM, toNext, units))
            val after = progress.after
            if (after != null && !next.isArrival) {
                trip.addStep(
                    carStep(carContext, after, language),
                    travelEstimate(progress.distanceToNextM + next.lengthM, toNext + next.timeS, units),
                )
            }
        }
    }
    trip.setLoading(!settled && !state.arrived)
    return trip.build()
}
