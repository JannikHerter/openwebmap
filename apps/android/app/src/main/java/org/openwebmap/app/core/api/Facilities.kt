package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Place

/** A public register's own details, separate from OSM tags (web place/facilities.ts). */
@Serializable
data class Facility(
    val id: String,
    val kind: String,
    val lngLat: List<Double>,
    val location: String,
    val access: String,
    val credit: String,
    val report: Report? = null,
    val duplicateM: Int = 45,
) {
    @Serializable
    data class Report(val date: String, val working: Boolean)

    val at: LngLat get() = LngLat(lngLat[0], lngLat[1])
}

internal fun facilityTag(tag: String) = tag == "amenity:toilets" || tag == "amenity:drinking_water"

internal suspend fun Http.facilities(center: LngLat, km: Double): List<Facility> = try {
    val reply = get("/api/places/v1/facilities", listOf("lon" to center.lon.toString(), "lat" to center.lat.toString(), "km" to km.toString()))
    if (reply.ok) lenientJson.decodeFromString<List<Facility>>(reply.body) else emptyList()
} catch (e: CancellationException) {
    throw e
} catch (_: Exception) {
    emptyList()
}

/** Keep the OSM identity. Suppress near duplicates even when we can't match confidently. */
internal fun withFacilities(places: List<Place>, rows: List<Facility>, tags: List<String>, center: LngLat, km: Double): List<Place> {
    val candidates = mutableMapOf<String, MutableList<Facility>>()
    val extra = mutableListOf<Place>()
    for (f in rows) {
        if ("amenity:${f.kind}" !in tags || f.lngLat.size != 2 || !f.at.isValid || distanceM(center, f.at) > km * 1000) continue
        val category = "amenity=${f.kind}"
        val matches = places.filter { it.category == category && distanceM(it.lngLat, f.at) <= f.duplicateM }
        if (matches.isNotEmpty()) {
            val p = matches.singleOrNull() ?: continue
            if (distanceM(p.lngLat, f.at) <= 12) candidates.getOrPut(p.id) { mutableListOf() }.add(f)
            continue
        }
        if (f.report?.working == false || extra.any { it.category == category && distanceM(it.lngLat, f.at) < 15 }) continue
        extra += Place(id = f.id, name = f.location, lngLat = f.at, category = category, facility = f)
    }
    return places.map { p ->
        val f = candidates[p.id]?.singleOrNull()
        if (f != null && p.tags["access"] in listOf(null, "yes", "public", "permissive")) p.copy(facility = f) else p
    } + extra
}
