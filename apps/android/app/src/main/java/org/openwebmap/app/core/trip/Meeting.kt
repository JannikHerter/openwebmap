package org.openwebmap.app.core.trip

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Place

/*
 * A fair place to meet: cafés and restaurants around the middle of everyone, ranked by the
 * longest trip of anyone to them. A port of the web app's trip/meeting.ts (the requests are
 * `AppViewModel.findMeetingPlaces`: the geocoder's nearby search, the router's matrix).
 */

/** A place to meet and how long each person needs to get there. */
data class MeetingPlace(val place: Place, val timesS: List<Double>)

val MEETING_TAGS = listOf("amenity:cafe", "amenity:restaurant", "amenity:pub")

/** Router limit for one matrix request (scripts/data/valhalla-limits.sh). */
const val MAX_MATRIX_PAIRS = 100
const val MAX_MEETING_CANDIDATES = 12

fun meetingCentre(people: List<LngLat>): LngLat = LngLat(people.sumOf { it.lon } / people.size, people.sumOf { it.lat } / people.size)

/** Wider when people are far apart, so the search still finds somewhere central. */
fun meetingRadiusKm(people: List<LngLat>, centre: LngLat): Double {
    val farthest = people.maxOf { distanceM(it, centre) }
    return minOf(12.0, maxOf(1.5, farthest / 1000 * 0.3))
}

/**
 * Fair first: the place where the person with the longest trip has the shortest one, then the
 * lowest total. Places someone can't reach are dropped. `times[person][place]` in seconds.
 */
fun rankMeetingPlaces(places: List<Place>, times: List<List<Double?>>): List<MeetingPlace> =
    places.mapIndexedNotNull { column, place ->
        val timesS = times.map { row -> row.getOrNull(column) }
        if (timesS.any { it == null }) null else MeetingPlace(place, timesS.map { it!! })
    }.sortedWith(compareBy<MeetingPlace> { it.timesS.max() }.thenBy { it.timesS.sum() })

/** The candidates to time: the nearest to the middle, as many as one matrix request allows. */
fun meetingCandidates(found: List<Place>, centre: LngLat, people: Int): List<Place> =
    found.sortedBy { distanceM(it.lngLat, centre) }.take(minOf(MAX_MEETING_CANDIDATES, MAX_MATRIX_PAIRS / people))
