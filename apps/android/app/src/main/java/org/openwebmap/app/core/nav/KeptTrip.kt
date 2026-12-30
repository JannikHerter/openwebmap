package org.openwebmap.app.core.nav

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.staysS
import org.openwebmap.app.core.api.visitsOf
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.model.Charger
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.ManeuverSign
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Visit
import kotlin.math.abs

/*
 * The trip under way as it is stored on the phone, so that navigation can go on after Android
 * killed the app or the phone restarted (`TripKeeper` writes and offers it). The web app's
 * nav/keptTrip.ts is the same.
 */

/** So long after its last sign of life a trip is still offered: a long break, not yesterday's trip. */
const val TRIP_LASTS_MS = 4 * 3_600_000L

/** Another format: another version, and a trip of the old one is forgotten. */
private const val VERSION = 1

/** On a bad connection the stored route is better than a longer wait. */
private const val ROUTE_WAIT_MS = 10_000L

data class KeptTrip(
    val mode: TravelMode,
    val options: RouteOptions,
    /** Of the route: where it starts, the stops, the destination. */
    val waypoints: List<Place>,
    /** How many of the stops are behind, as navigation counted them. */
    val reached: Int,
    /** The route is a track to follow: another way to its end is not the same trip. */
    val track: Boolean = false,
    /** For when there is no connection to ask for a new one. */
    val route: Route? = null,
) {
    val destination: Place get() = waypoints.last()
}

/** Where the trip's texts are kept: the route apart, since it can be some 100 kB and the rest is written every minute. */
interface TripStore {
    fun trip(): String?
    fun route(): String?
    fun saveTrip(text: String?)
    fun saveRoute(text: String?)
}

@Serializable
private data class StoredTrip(
    val v: Int,
    /** When the trip was last alive (epoch ms). */
    val at: Long,
    /** Which stored route belongs to it: the two are written one after the other. */
    val routeOf: Long,
    val mode: TravelMode,
    val options: RouteOptions,
    /** Left out of the options where the settings store them. */
    val wheelchair: Boolean,
    val waypoints: List<StoredStop>,
    val reached: Int,
    val track: Boolean = false,
)

/** What the question and the way there need of a place, not its address or its tags. */
@Serializable
private data class StoredStop(
    val id: String,
    val name: String,
    val at: LngLat,
    val category: String? = null,
    val osmType: String? = null,
    val osmId: Long? = null,
    val isPin: Boolean = false,
    val isMyLocation: Boolean = false,
    val chargingMin: Int = 0,
    val chargerSource: String? = null,
    val chargerKw: Double? = null,
    val stayMin: Int? = null,
    val leaveAfter: Long? = null,
    val arriveBy: Long? = null,
)

@Serializable
private data class StoredRoute(
    val routeOf: Long,
    val id: String,
    val costing: String,
    val shape: String,
    val steps: List<StoredStep>,
    val lengthM: Double,
    val timeS: Double,
    val legTimesS: List<Double?> = emptyList(),
    /** First and last segment of each stretch. */
    val mph: List<List<Int>> = emptyList(),
    val timeRestricted: Boolean = false,
    val passesClosure: Boolean = false,
    val onPhone: Boolean = false,
)

@Serializable
private data class StoredStep(
    val type: Int,
    val instruction: String,
    val stop: Int? = null,
    val verbalPre: String? = null,
    val verbalAlert: String? = null,
    val streetNames: List<String> = emptyList(),
    val lengthM: Double,
    val timeS: Double,
    val begin: Int,
    val end: Int,
    val roundaboutExit: Int? = null,
    val driveOnLeft: Boolean = false,
    val exitNumber: String? = null,
    val branch: List<String>? = null,
    val toward: List<String> = emptyList(),
    val exitName: String? = null,
    val highway: Boolean = false,
)

private val json = Json { ignoreUnknownKeys = true }

/** Writes the trip, at its start and whenever it changes. The route only when it is another one. */
class TripWriter(private val store: TripStore, private val now: () -> Long) {
    private var last: StoredTrip? = null
    private var shape: List<LngLat>? = null

    fun keep(trip: KeptTrip) {
        val at = now()
        val other = trip.route?.takeIf { it.shape !== shape }
        // (one more than the last: two routes within a millisecond)
        val routeOf = if (other != null) maxOf(at, (last?.routeOf ?: 0) + 1) else last?.routeOf ?: at
        last = StoredTrip(
            VERSION, at, routeOf, trip.mode, trip.options, trip.options.wheelchair, trip.waypoints.map(Place::stored), trip.reached, trip.track,
        )
        // the trip before its route (`TripStore.forget`)
        stillGoing()
        if (other != null) {
            shape = other.shape
            store.saveRoute(json.encodeToString(other.stored(routeOf)))
        }
    }

    /** The trip is still under way. */
    fun stillGoing() {
        last?.let { store.saveTrip(json.encodeToString(it.copy(at = now()))) }
    }

    fun forget() {
        last = null
        shape = null
        store.forget()
    }
}

/** The route first: it never stays without its trip, which is what a start looks for. */
fun TripStore.forget() {
    saveRoute(null)
    saveTrip(null)
}

/** The stored trip, if there is one that can still be used. A broken or old one is forgotten. */
fun TripStore.read(now: Long): KeptTrip? {
    val text = trip() ?: return null
    val trip = runCatching {
        val stored = json.decodeFromString<StoredTrip>(text)
        // (a little into the future: the clock was corrected meanwhile)
        val good = stored.v == VERSION && abs(now - stored.at) <= TRIP_LASTS_MS && stored.waypoints.size >= 2 &&
            stored.waypoints.all { it.at.isValid } && stored.reached in 0..stored.waypoints.size - 2
        if (!good) null
        else KeptTrip(
            stored.mode, stored.options.copy(wheelchair = stored.wheelchair), stored.waypoints.map(StoredStop::place), stored.reached, stored.track,
            // without it the trip can go on with a new one
            runCatching { route()?.let { json.decodeFromString<StoredRoute>(it) }?.takeIf { it.routeOf == stored.routeOf }?.route(stored.mode) }.getOrNull(),
        )
    }.getOrNull()
    if (trip == null) forget()
    return trip
}

private fun Place.stored() = StoredStop(
    id, name, lngLat, category, osmType, osmId, isPin, isMyLocation, plannedChargingMinutes, charger?.source, charger?.powerKw,
    visit?.stayMin, visit?.leaveAfter, visit?.arriveBy,
)

private fun StoredStop.place() = Place(
    id = id, name = name, lngLat = at, category = category, osmType = osmType, osmId = osmId, isPin = isPin, isMyLocation = isMyLocation,
    plannedChargingMinutes = chargingMin,
    charger = if (chargerSource != null && chargerKw != null) Charger(chargerSource, chargerKw) else null,
    visit = Visit(stayMin, leaveAfter, arriveBy).takeIf { it != Visit() },
)

private fun Route.stored(routeOf: Long) = StoredRoute(
    routeOf, id, costing, encodePolyline(shape, 6),
    maneuvers.map {
        StoredStep(
            it.type, it.instruction, it.stop, it.verbalPre, it.verbalAlert, it.streetNames, it.lengthM, it.timeS, it.beginShapeIndex, it.endShapeIndex,
            it.roundaboutExit, it.driveOnLeft, it.sign?.exitNumber, it.sign?.branch, it.sign?.toward.orEmpty(), it.sign?.name, it.highway,
        )
    },
    lengthM, timeS, legTimesS, mph.map { listOf(it.first, it.last) }, timeRestricted, passesClosure, onPhone,
)

/** Null if its steps are not on its line. */
private fun StoredRoute.route(mode: TravelMode): Route? {
    val line = decodePolyline(shape, 6)
    if (line.size < 2 || !line.all(LngLat::isValid) || steps.isEmpty()) return null
    if (steps.any { it.begin !in line.indices || it.end !in line.indices }) return null
    return Route(
        id = id, mode = mode, costing = costing, shape = line,
        maneuvers = steps.map {
            Maneuver(
                it.type, it.instruction, it.stop, it.verbalPre, it.verbalAlert, it.streetNames, it.lengthM, it.timeS, it.begin, it.end,
                it.roundaboutExit, it.driveOnLeft, it.branch?.let { branch -> ManeuverSign(it.exitNumber, branch, it.toward, it.exitName) }, it.highway,
            )
        },
        lengthM = lengthM, timeS = timeS, mph = mph.map { it[0]..it[1] }, timeRestricted = timeRestricted, passesClosure = passesClosure,
        onPhone = onPhone, legTimesS = legTimesS,
    )
}

/** What navigation goes on with: a route, its waypoints, and how many of its stops are behind already. */
class WayOn(val route: Route, val waypoints: List<Place>, val reached: Int)

/**
 * The trip from where the phone is ([position]) with the traffic of now, as a reroute would ask for it: past the
 * stops that were reached, and only those. Without an answer or a position the route as it was.
 */
suspend fun KeptTrip.wayOn(router: Router, myLocation: String, position: suspend () -> Fix?): WayOn? {
    val asBefore = route?.let { WayOn(it, waypoints, reached) }
    if (track && asBefore != null) return asBefore
    val at = position()?.lngLat ?: return asBefore
    val rest = tripFrom(Place(id = "my-location", name = myLocation, lngLat = at, isMyLocation = true), waypoints, reached)
    val visits = visitsOf(rest, mode.motorised && options.electric)
    return try {
        withTimeoutOrNull(ROUTE_WAIT_MS) {
            router.liveRoute(rest.map { it.lngLat }, mode, options, "continued", reroute = true, waitsS = staysS(visits))
        }?.let { WayOn(it, rest, 0) }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null // no connection, or no way from here
    } ?: asBefore
}
