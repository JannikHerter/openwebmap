package org.openwebmap.app.core.api

import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.simplifyLine
import java.time.Instant

/*
 * A connection to keep (Connections.kt), in the words of the transit service's answers, and back.
 * Not kept: the ways on after a missed change and how full a train is, which are of that hour. A
 * port of the web app's transit/keep.ts.
 */

private val MODES = mapOf(LegKind.WALK to "WALK", LegKind.BIKE to "BIKE", LegKind.CAR to "CAR", LegKind.RENTAL to "RENTAL")

/** Good enough to see where it goes; a ride across Germany is then some 100 points. */
private const val LINE_M = 50.0

private fun iso(ms: Long) = Instant.ofEpochMilli(ms).toString()

private fun noticesOf(notices: List<TransitNotice>) =
    notices.map { MotisNotice(it.title, it.text, it.from?.let(::iso), it.until?.let(::iso), it.general) }.ifEmpty { null }

private fun yes(on: Boolean) = true.takeIf { on }

private fun placeOf(s: TransitStop) = MotisPlace(
    name = s.name, lon = s.lngLat.lon, lat = s.lngLat.lat, stopId = s.stopId, parentId = s.parentId,
    departure = s.time?.let(::iso),
    track = s.track,
    // (which one it was planned for isn't known any more)
    scheduledTrack = if (s.track != null && s.trackChanged) "–" else null,
    cancelled = yes(s.cancelled),
    notices = noticesOf(s.notices),
)

private fun legOf(l: TransitLeg) = MotisLeg(
    mode = l.mode ?: MODES[l.kind] ?: "OTHER",
    from = placeOf(l.from),
    to = placeOf(l.to),
    duration = l.durationS,
    startTime = iso(l.start),
    endTime = iso(l.end),
    scheduledStartTime = iso(l.run?.start ?: l.start),
    scheduledEndTime = iso(l.run?.end ?: l.end),
    realTime = l.realTime,
    legGeometry = MotisGeometry(encodePolyline(simplifyLine(l.shape, LINE_M), 5), 5),
    notices = noticesOf(l.notices).orEmpty(),
    distance = l.distanceM,
    interlineWithPreviousLeg = yes(l.stayOn),
    tripId = l.run?.id,
    tripShortName = l.run?.number,
    displayName = l.line,
    headsign = l.headsign,
    agencyName = l.agency,
    routeColor = l.color,
    routeTextColor = l.textColor,
    cancelled = yes(l.cancelled),
    gone = yes(l.gone),
    steps = yes(l.steps),
    stepsUnchecked = yes(l.stepsUnchecked),
    nearbyExit = l.nearbyExit,
    intermediateStops = l.intermediateStops.map(::placeOf).ifEmpty { null },
    rental = if (l.kind != LegKind.RENTAL) null else MotisRental(
        systemName = l.rentalSystem.orEmpty(),
        formFactor = l.rentalFormFactor,
        fromStationName = l.rentalStation,
        propulsionType = if (l.rentalElectric) "ELECTRIC" else null,
        url = l.rentalUrl,
    ),
)

fun kept(trip: TransitItinerary) =
    MotisItinerary(duration = trip.durationS, startTime = iso(trip.start), endTime = iso(trip.end), transfers = trip.transfers, legs = trip.legs.map(::legOf))

/** Its trains have the ids of the timetable of then: whether they are still theirs is to be checked. */
fun unkept(it: MotisItinerary): TransitItinerary {
    val trip = parseItinerary(it)
    val gone = it.legs.filter { l -> l.gone == true }.mapNotNull { l -> l.tripId }
    return trip.copy(legs = trip.legs.map { l -> l.run?.let { run -> l.copy(run = run.copy(old = true), gone = run.id in gone) } ?: l })
}

/** [SavedConnection.key] of a connection on the screen. */
fun keyOf(trip: TransitItinerary): String = connectionKey(trip.start, trip.legs.map { it.run?.id })
