package org.openwebmap.app.core.trip

import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode

/*
 * A fair place to meet: cafés and restaurants around the middle of everyone, ranked by the
 * longest trip of anyone to them. A port of the web app's trip/meeting.ts.
 */

/** A place to meet and how long each person needs to get there. */
data class MeetingPlace(val place: Place, val timesS: List<Double>)

val MEETING_TAGS = listOf("amenity:cafe", "amenity:restaurant", "amenity:pub")

/** Router limit for one matrix request (scripts/data/valhalla-limits.sh). */
const val MAX_MATRIX_PAIRS = 100
const val MAX_MEETING_CANDIDATES = 12
private const val MAX_DIRECT_ROUTES = 3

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

/** Empty if the search found no venues, null if no venue has a route for everyone. */
suspend fun meetingPlaces(
    router: Router, people: List<LngLat>, candidates: List<Place>, mode: TravelMode, options: RouteOptions,
): List<MeetingPlace>? {
    if (candidates.isEmpty()) return emptyList()
    val targets = candidates.map { it.lngLat }
    val times = router.travelTimes(people, targets, mode, options, meeting = true).map { it.toMutableList() }
    val ranked = rankMeetingPlaces(candidates, times)
    if (ranked.isNotEmpty()) return ranked.take(3)
    if (mode != TravelMode.CAR) return null

    // The driving matrix can miss every way out of a street with restricted access. Try a few
    // direct routes, starting with the places needing the fewest checks, then the best known times.
    val missing = targets.indices.map { column -> people.indices.filter { times[it][column] == null } }
    val order = targets.indices.sortedWith(compareBy<Int> { missing[it].size }.thenBy { column -> times.maxOf { it[column] ?: 0.0 } })
    val checks = mutableListOf<Pair<Int, Int>>()
    for (column in order) {
        if (checks.size + missing[column].size > MAX_DIRECT_ROUTES) break
        for (person in missing[column]) checks += person to column
    }
    // As for detours, time all drives at the matrix's usual motorway speed.
    val usual = options.copy(speeds = emptyMap())
    coroutineScope {
        for ((person, column) in checks) {
            launch {
                times[person][column] = router.placeDuration(people[person], targets[column], mode, usual, meeting = true)
            }
        }
    }
    return rankMeetingPlaces(candidates, times).take(3).ifEmpty { null }
}
