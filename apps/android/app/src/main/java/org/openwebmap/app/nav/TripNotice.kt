package org.openwebmap.app.nav

import android.content.Context
import org.openwebmap.app.R
import org.openwebmap.app.core.api.FollowedTrip
import org.openwebmap.app.core.api.Lost
import org.openwebmap.app.core.api.News
import org.openwebmap.app.core.api.Ride
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.TransitLeg
import org.openwebmap.app.core.api.TransitStop
import org.openwebmap.app.core.api.TripMoment
import org.openwebmap.app.core.api.TripStep
import org.openwebmap.app.core.api.ridesOf
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.ui.clockSpan
import org.openwebmap.app.ui.clockTime
import org.openwebmap.app.ui.forDisplay
import org.openwebmap.app.ui.platformName

/** A notification about a followed trip. `at`: what the clock in it counts down to. */
internal data class TripNotice(val title: String, val text: String, val at: Long? = null)

/** What a followed trip's notification says at `now`: the next step, then when they are there. */
internal fun tripNotice(context: Context, trip: FollowedTrip, now: Long): TripNotice {
    val moment = trip.at(now)
    val there = there(context, trip.shown, trip.answer?.ownChances?.sure)
    // (with another way they aren't told to go on with the one that doesn't work any more)
    if (moment.stuck || (moment.lost != null && moment.way != null)) return TripNotice(lostText(context, moment), moment.way?.let { wayText(context, it, moment.aboard, now) }.orEmpty())
    return when (val step = moment.step) {
        TripStep.Walk -> TripNotice(context.getString(R.string.followWalk), there, trip.shown.end)
        is TripStep.Board -> TripNotice(boardText(context, step.ride), lines(step.ride.on.from.name.forDisplay(60), there), step.ride.on.start)
        is TripStep.Alight -> TripNotice(
            offText(context, step.ride),
            // (a train that they will miss isn't what comes then)
            lines(step.next?.takeIf { it != moment.lost }?.let { "${context.getString(R.string.followThen)} ${rideText(context, it)}" }, there),
            step.ride.off.end,
        )
    }
}

/** What is said with a sound about `what`. */
internal fun tripAlert(context: Context, trip: FollowedTrip, now: Long, what: News): TripNotice {
    val moment = trip.at(now)
    val way = moment.way?.let { wayText(context, it, moment.aboard, now) }.orEmpty()
    val step = moment.step
    return when {
        what == News.LOST -> TripNotice(lostText(context, moment), way)
        what == News.BETTER_WAY -> TripNotice(context.getString(R.string.followBetter), way)
        else -> tripNotice(context, trip, now).let { if (step is TripStep.Board) it.copy(title = rideText(context, step.ride)) else it }
    }
}

private fun lines(vararg parts: String?) = parts.filterNot { it.isNullOrEmpty() }.joinToString("\n")

private fun lostText(context: Context, moment: TripMoment): String {
    val line = moment.lost?.name.orEmpty().forDisplay(40)
    return when (moment.why) {
        Lost.MISSED -> context.getString(R.string.followMissed, line)
        Lost.CANCELLED -> context.getString(R.string.followCancelled, line)
        Lost.SKIPS -> context.getString(R.string.followSkips, line, moment.lost?.off?.to?.name.orEmpty().forDisplay(60))
        else -> context.getString(R.string.followMissing, line, moment.lost?.on?.from?.name.orEmpty().forDisplay(60))
    }
}

private fun there(context: Context, trip: TransitItinerary, sure: Long?): String {
    val zone = zoneAt(trip.legs.last().to.lngLat)
    return listOfNotNull(
        context.getString(R.string.followThere, clockTime(context, trip.end, zone)),
        sure?.let { context.getString(R.string.chancesSure, clockSpan(context, it, zone, now = trip.end)) },
    ).joinToString(" · ")
}

/** What to do on another way: where to get off, for who sits in its first vehicle, or what to take. */
private fun wayText(context: Context, way: TransitItinerary, aboard: Boolean, now: Long): String {
    val rides = ridesOf(way)
    val take = rides.getOrNull(if (aboard) 1 else 0)
    return lines(
        rides.firstOrNull()?.takeIf { aboard && it.off.end > now - 60_000 }?.let { offText(context, it) },
        take?.let { "${rideText(context, it)} · ${it.on.from.name.forDisplay(40)}" } ?: context.getString(R.string.followWalk),
        there(context, way, way.chances?.sure),
    )
}

private fun time(context: Context, at: Long, stop: TransitStop) = clockTime(context, at, zoneAt(stop.lngLat))

private fun platform(context: Context, leg: TransitLeg, stop: TransitStop) = stop.track?.let { platformName(context, leg.vehicle, it, stop.trackChanged) }

/** "ICE 104 10:31 · Platform 7" */
private fun rideText(context: Context, ride: Ride): String =
    listOfNotNull("${ride.name.forDisplay(24)} ${time(context, ride.on.start, ride.on.from)}", platform(context, ride.on, ride.on.from)).joinToString(" · ")

private fun boardText(context: Context, ride: Ride) = "${context.getString(R.string.followTake)} ${rideText(context, ride)}"

/** "Get off at Hannover Hbf · 10:20" */
private fun offText(context: Context, ride: Ride) =
    "${context.getString(R.string.followGetOff)} ${ride.off.to.name.forDisplay(40)} · ${time(context, ride.off.end, ride.off.to)}"
