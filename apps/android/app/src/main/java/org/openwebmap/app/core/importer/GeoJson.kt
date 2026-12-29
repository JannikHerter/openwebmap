package org.openwebmap.app.core.importer

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import org.openwebmap.app.core.model.SavedPlace

/* GeoJSON files, a port of the web app's importer/geojson.ts. */

/**
 * A GeoJSON file: our own (`toGeoJSON`), Google's starred places, or another app's. `labelled`:
 * Google's "My labelled places", whose names are the user's labels.
 */
internal fun readGeoJson(json: String, labelled: Boolean = false): Contents {
    val data = Json.parseToJsonElement(json) as? JsonObject ?: return Contents()
    val features = if (data["type"].string() == "FeatureCollection") (data["features"] as? JsonArray).orEmpty() else listOf(data)
    var shapes = false
    val items = features.mapNotNull { f ->
        val feature = (f as? JsonObject)?.takeIf { it["type"].string() == "Feature" } ?: return@mapNotNull null
        val geometry = feature["geometry"]
        val props = feature["properties"] as? JsonObject ?: JsonObject(emptyMap())
        val point = (geometry as? JsonObject)?.takeIf { it["type"].string() == "Point" }?.get("coordinates") as? JsonArray
        if (point == null && geometry != null && geometry !is JsonNull) {
            shapes = true
            return@mapNotNull null
        }
        fun degrees(i: Int) = (point?.getOrNull(i) as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull
        val lngLat = validLngLat(degrees(0), degrees(1))
        fun string(key: String) = props[key].string()
        when {
            isGoogleFeature(props) -> googleFeature(props, lngLat)
            labelled -> labelledItem(string("name").orEmpty(), string("address").orEmpty(), lngLat)
            else -> makeItem(
                string("name") ?: string("title"), lngLat, address = string("address"),
                note = string("note") ?: string("description"),
                extra = fromOwnProps((props["moreLists"] as? JsonArray).orEmpty().mapNotNull { it.string() }, ::string),
            )
        }
    }
    return Contents(items, shapes)
}

/** The places of a file that we wrote ourselves; none for anything broken. */
fun parsePlaces(json: String): List<SavedPlace> = try {
    toSaved(readGeoJson(json).items)
} catch (_: Exception) {
    emptyList()
} catch (_: StackOverflowError) {
    emptyList()
}
