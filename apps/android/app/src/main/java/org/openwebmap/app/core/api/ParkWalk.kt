package org.openwebmap.app.core.api

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.text.nextChange
import org.openwebmap.app.core.text.openAt
import org.openwebmap.app.core.text.placeNow
import org.openwebmap.app.core.text.simpleSchedule

/** The drive and last walk (web: parking/parkWalk.ts). Keep the chosen drive up to
 * its last 5 km, never leaving it before a stop. */
data class ParkingApproach(val from: LngLat, val beforeS: Double = 0.0, val departAt: Long? = null, val arriveBy: Long? = null)

fun parkingApproach(route: Route, stayS: Int, arriveBy: Long?): ParkingApproach {
    val cum = cumulative(route.shape)
    val stop = route.maneuvers.lastOrNull { it.stop != null }
    val at = maxOf(cum.getOrNull(stop?.beginShapeIndex ?: 0) ?: 0.0, cum.last() - 5000)
    return ParkingApproach(pointAlong(route.shape, cum, at).point, stayS + timeTo(route, cum, at), route.departAt, arriveBy)
}

data class ParkCandidate(val place: Place, val site: ParkingSite?, val height: Double?)
data class ParkWalk(val park: ParkCandidate, val driveS: Double, val walkS: Double, val at: Long, val usual: Int? = null)

private val publicAccess = setOf("yes", "public", "permissive")
private val kissRide = Regex("""kiss\W*(and|und|n|&|\+)?\W*ride""", RegexOption.IGNORE_CASE)
private val metres = Regex("""(\d+(?:[.,]\d+)?)\s*m?""")

/** Don't infer access from a name or count. The length of a visit isn't known. */
internal fun parkCandidates(places: List<Place>, sites: List<ParkingSite>, planned: Boolean): List<ParkCandidate> {
    val matches = assignSites(places.map { ParkSpot(it.id, it.name, it.lngLat) }, sites)
    val out = mutableListOf<ParkCandidate>()
    for (place in places) {
        val tags = place.tags
        val site = matches[place.id]
        if (place.category != "amenity=parking" || tags["access"] !in publicAccess ||
            listOf("vehicle", "motor_vehicle", "motorcar", "foot").any { it in tags && tags[it] !in publicAccess } ||
            listOf("access", "vehicle", "motor_vehicle", "motorcar", "foot", "maxheight", "maxstay").any { "$it:conditional" in tags } ||
            tags["maxstay"] !in listOf(null, "no", "unlimited") || "parking_space" in tags ||
            tags["park_ride"] !in listOf(null, "no") ||
            tags["parking"] !in listOf(null, "surface", "underground", "multi-storey", "rooftop") ||
            kissRide.containsMatchIn(place.name) || (site?.open == false && !(planned && "opening_hours" in tags)) ||
            (!planned && (site?.full == true || site?.free == 0))
        ) continue
        val heights = listOfNotNull(tags["maxheight"], tags["maxheight:physical"]).filter { it != "none" }.map {
            metres.matchEntire(it.trim())?.groupValues?.get(1)?.replace(',', '.')?.toDoubleOrNull() ?: 0.0
        } + listOfNotNull(site?.maxHeightM)
        val height = heights.minOrNull()
        if (height != null && height < 2) continue
        if (out.any { sameCarPark(it.place.name, place.name) && distanceM(it.place.lngLat, place.lngLat) < 120 }) continue
        out += ParkCandidate(place, site, height)
        if (out.size == 8) break
    }
    return out
}

internal fun rankParking(parks: List<ParkCandidate>, trip: ParkingApproach, drives: List<Double?>, walks: List<Double?>, now: Long) =
    parks.mapIndexedNotNull { i, park ->
        val drive = drives.getOrNull(i)?.takeIf { it >= 0 } ?: return@mapIndexedNotNull null
        val walk = walks.getOrNull(i)?.takeIf { it >= 0 && it <= 1200 } ?: return@mapIndexedNotNull null
        val driveS = trip.beforeS + drive
        val at = trip.arriveBy?.minus((walk * 1000).toLong()) ?: ((trip.departAt ?: now) + (driveS * 1000).toLong())
        park.place.tags["opening_hours"]?.let {
            val week = simpleSchedule(it) ?: return@mapIndexedNotNull null
            val zone = zoneAt(park.place.lngLat)
            val local = placeNow(zone, at)
            if (!openAt(week, local)) return@mapIndexedNotNull null
            if (park.site?.open == false && openAt(week, placeNow(zone, now))) return@mapIndexedNotNull null
            val closes = nextChange(week, local)
            if (closes != null && closes - at <= 2 * walk * 1000) return@mapIndexedNotNull null
        }
        ParkWalk(park, driveS, walk, at)
    }.sortedBy { it.driveS + it.walkS }.take(4)

suspend fun parkWalk(geocoder: Geocoder, parking: ParkingApi, router: Router, trip: ParkingApproach, to: LngLat, options: RouteOptions): List<ParkWalk> {
    val places = geocoder.nearby(to, listOf("amenity:parking"), 1.0, 50)
    if (places.isEmpty()) return emptyList()
    val parks = parkCandidates(places, parking.inBox(boxAround(to, 1300.0)), trip.departAt != null || trip.arriveBy != null)
    if (parks.isEmpty()) return emptyList()
    val points = parks.map { it.place.lngLat }
    return coroutineScope {
        val drives = async { router.travelTimes(listOf(trip.from), points, TravelMode.CAR, options, trip.departAt == null) }
        val walks = router.travelTimes(points, listOf(to), TravelMode.WALK, options, false)
        val ranked = rankParking(parks, trip, drives.await().firstOrNull().orEmpty(), walks.map { it.firstOrNull() }, System.currentTimeMillis())
        ranked.map { row ->
            async {
                val site = row.park.site ?: return@async row
                val (day, hour) = weekHour(row.at, zoneAt(site.at))
                row.copy(usual = parking.typical(site.id)?.week?.getOrNull(day)?.getOrNull(hour))
            }
        }.awaitAll()
    }
}
