package org.openwebmap.app.nav

import android.content.Context
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.COUNTDOWN_MS
import org.openwebmap.app.core.api.Chances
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
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.ui.clockSpan
import org.openwebmap.app.ui.dayTime
import org.openwebmap.app.ui.forDisplay
import org.openwebmap.app.ui.platformName
import org.openwebmap.app.ui.staleText

/** A notification about a followed trip. `at`: what the clock in it counts down to; none: no clock. */
internal data class TripNotice(val title: String, val text: String, val at: Long? = null)

/** What a followed trip's notification says at `now`: the next step, then when they are there. */
internal fun tripNotice(context: Context, trip: FollowedTrip, now: Long): TripNotice {
    val moment = trip.at(now)
    // (with another way they aren't told to go on with the one that doesn't work any more)
    val notice = if (moment.stuck || (moment.lost != null && moment.way != null)) TripNotice(lostText(context, moment), instead(context, moment, now))
    else stepNotice(context, trip, moment, now)
    return notice.copy(text = lines(notice.text, staleText(context, trip, now)))
}

/** The next step of their own trip. */
private fun stepNotice(context: Context, trip: FollowedTrip, moment: TripMoment, now: Long): TripNotice {
    // (when it doesn't work any more, that is when they would have been there)
    val there = if (moment.lost == null) there(context, trip.shown, trip.answer?.ownChances, now) else null
    return when (val step = moment.step) {
        TripStep.Walk -> TripNotice(context.getString(R.string.followWalk), there.orEmpty(), counted(trip.shown.end, now))
        is TripStep.Board -> TripNotice(boardText(context, step.ride, now), lines(step.ride.on.from.name.forDisplay(60), there), counted(step.ride.on.start, now))
        is TripStep.Alight -> TripNotice(
            offText(context, step.ride, now),
            // (a train that they will miss isn't what comes then)
            lines(step.next?.takeIf { it != moment.lost }?.let { "${context.getString(R.string.followThen)} ${rideText(context, it, now)}" }, there),
            counted(step.ride.off.end, now),
        )
    }
}

/** (Android's countdown goes on below zero.) */
private fun counted(at: Long, now: Long) = at.takeIf { it - now in 1..COUNTDOWN_MS }

/** What is said with a sound about `what`. */
internal fun tripAlert(context: Context, trip: FollowedTrip, now: Long, what: News): TripNotice {
    val moment = trip.at(now)
    val way = moment.way
    val wayOn = instead(context, moment, now)
    return when (what) {
        News.LOST -> TripNotice(lostText(context, moment), wayOn)
        News.BETTER_WAY -> TripNotice(context.getString(R.string.followBetter), wayOn)
        News.GET_OFF -> {
            val step = stepNotice(context, trip, moment, now)
            val off = moment.offNext
            if (moment.lost == null || way == null || off == null) step
            else TripNotice(offText(context, off, now), wayText(context, way, moment.aboard, now, off = false), counted(off.off.end, now))
        }
        News.PLATFORM -> {
            val step = stepNotice(context, trip, moment, now)
            (moment.step as? TripStep.Board)?.let { step.copy(title = rideText(context, it.ride, now)) } ?: step
        }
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

private fun there(context: Context, trip: TransitItinerary, chances: Chances?, now: Long): String {
    val zone = zoneAt(trip.legs.last().to.lngLat)
    return listOfNotNull(
        context.getString(R.string.followThere, dayTime(context, trip.end, zone, now)),
        chances?.sure?.let { context.getString(if (chances.guessed) R.string.chancesGuess else R.string.chancesSure, clockSpan(context, it, zone, now = trip.end)) },
    ).joinToString(" · ")
}

/** What to do instead: the way to take, and the walk there. (Without the time, which moves with each minute that one waits.) */
private fun instead(context: Context, moment: TripMoment, now: Long): String {
    val way = moment.way?.let { wayText(context, it, moment.aboard, now) }
    val walk = moment.walk?.let { context.getString(R.string.walkFor, formatDuration(it.durationS, (context.applicationContext as OwmApp).container.strings)) }
    return if (moment.walkFirst) lines(walk, way) else lines(way, walk)
}

/** What to do on another way: where to get off (`off`), for who sits in its first vehicle, or what to take. */
private fun wayText(context: Context, way: TransitItinerary, aboard: Boolean, now: Long, off: Boolean = true): String {
    val rides = ridesOf(way)
    val take = rides.getOrNull(if (aboard) 1 else 0)
    return lines(
        rides.firstOrNull()?.takeIf { off && aboard && it.off.end > now - 60_000 }?.let { offText(context, it, now) },
        take?.let { "${rideText(context, it, now)} · ${it.on.from.name.forDisplay(40)}" } ?: context.getString(R.string.followWalk),
        there(context, way, way.chances, now),
        context.getString(R.string.walkStepsUnchecked).takeIf { way.legs.any { it.stepsUnchecked } },
    )
}

private fun time(context: Context, at: Long, stop: TransitStop, now: Long) = dayTime(context, at, zoneAt(stop.lngLat), now)

private fun platform(context: Context, leg: TransitLeg, stop: TransitStop) = stop.track?.let { platformName(context, leg.vehicle, it, stop.trackChanged) }

/** "ICE 104 10:31 · Platform 7" */
private fun rideText(context: Context, ride: Ride, now: Long): String =
    listOfNotNull("${ride.name.forDisplay(24)} ${time(context, ride.on.start, ride.on.from, now)}", platform(context, ride.on, ride.on.from)).joinToString(" · ")

private fun boardText(context: Context, ride: Ride, now: Long) = "${context.getString(R.string.followTake)} ${rideText(context, ride, now)}"

/** "Get off at Hannover Hbf · 10:20" */
private fun offText(context: Context, ride: Ride, now: Long) =
    "${context.getString(R.string.followGetOff)} ${ride.off.to.name.forDisplay(40)} · ${time(context, ride.off.end, ride.off.to, now)}"
