package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

// Web: sharing/Sharing.tsx and SharingLayer.tsx. View data only, never on a saved Place.
@Serializable
data class SharingCredit(val name: String, val licence: String, val url: String? = null)

@Serializable
data class SharingProvider(val id: String, val name: String, val credit: SharingCredit, val operator: String? = null)

@Serializable
data class SharingPoint(
    val provider: String,
    val lat: Double,
    val lon: Double,
    val kind: String,
    val station: String? = null,
    val available: Int? = null,
    val docks: Int? = null,
    val at: Long? = null,
)

data class SharingZone(val west: Double, val south: Double, val east: Double, val north: Double, val rule: String)
data class SharingMap(val providers: List<SharingProvider>, val points: List<SharingPoint>, val zones: List<SharingZone>)

@Serializable
private data class Answer(val providers: List<SharingProvider>, val points: List<SharingPoint>, val zones: List<List<JsonPrimitive>>? = null)

private fun query(at: LngLat) = listOf("credits" to "1", "lat" to at.lat.toString(), "lon" to at.lon.toString())

fun sharingStation(place: Place): List<Pair<String, String>>? {
    val kind = when (place.category) {
        "amenity=bicycle_rental" -> "bike"
        "amenity=car_sharing" -> "car"
        else -> return null
    }
    return query(place.lngLat) + listOf("card" to kind, "name" to (place.localName ?: place.name)) +
        listOf("brand", "network", "operator", "ref").mapNotNull { key -> place.tags[key]?.let { key to it } }
}

fun sharingView(center: LngLat, zoom: Double, provider: String): List<Pair<String, String>>? {
    val radius = when {
        zoom >= 17 -> 200
        zoom >= 16 -> 400
        zoom >= 15 -> 800
        zoom >= 14 -> 1500
        else -> return null
    }
    return query(center) + listOf("radius" to radius.toString(), "provider" to provider)
}

suspend fun sharingMap(http: Http, query: List<Pair<String, String>>): SharingMap {
    val res = http.get("/api/transit/v1/sharing", query)
    if (!res.ok) throw ApiException("sharing: ${res.status}")
    val answer = lenientJson.decodeFromString<Answer>(res.body)
    val zones = answer.zones.orEmpty().mapNotNull { row ->
        if (row.size != 5 || row[4].content !in setOf("ride", "park", "both")) return@mapNotNull null
        val coords = row.take(4).map { it.doubleOrNull?.takeIf(Double::isFinite) ?: return@mapNotNull null }
        SharingZone(coords[0], coords[1], coords[2], coords[3], row[4].content)
    }
    return SharingMap(answer.providers, answer.points, zones)
}
