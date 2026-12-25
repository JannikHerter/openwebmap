package org.openwebmap.app.core.importer

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.cleanName

/* GeoJSON files, a port of the web app's importer/geojson.ts. */

/** Collections in collections: more than any program writes. */
private const val MAX_NESTING = 10

/** A position's number: not a text that looks like one. */
private fun JsonArray.degrees(i: Int) = (getOrNull(i) as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull

private fun position(p: JsonElement?): LngLat? = (p as? JsonArray)?.let { validLngLat(it.degrees(0), it.degrees(1)) }

private fun list(value: JsonElement?): List<JsonElement> = value as? JsonArray ?: emptyList()

private class Geometry(geometry: JsonElement?) {
    /** (one that is no position is kept: its place may still have a name) */
    val points = ArrayList<LngLat?>()
    val lines = ArrayList<Line>()
    val areas = ArrayList<List<List<LngLat>>>()

    /** It has lines or areas, if only broken ones. */
    var others = false

    init {
        visit(geometry, 0)
    }

    private fun line(points: JsonElement?): Line? {
        val reader = LineReader()
        for (p in list(points)) reader.add(position(p), (p as? JsonArray)?.degrees(2))
        return reader.done()
    }

    private fun addLine(points: JsonElement?) {
        others = true
        line(points)?.let { lines += it }
    }

    private fun addArea(rings: JsonElement?) {
        others = true
        val read = list(rings).map { line(it)?.points.orEmpty() }
        // (a broken hole is left out, without an outline there is no area)
        if (read.firstOrNull().orEmpty().size > 2) areas += read.filter { it.size > 2 }
    }

    private fun visit(value: JsonElement?, depth: Int) {
        val geometry = value as? JsonObject ?: return
        val coordinates = geometry["coordinates"]
        when (geometry["type"].string()) {
            "Point" -> points += position(coordinates)
            "MultiPoint" -> list(coordinates).mapNotNullTo(points, ::position)
            "GeometryCollection" -> if (depth < MAX_NESTING) list(geometry["geometries"]).forEach { visit(it, depth + 1) }
            "LineString" -> addLine(coordinates)
            "MultiLineString" -> list(coordinates).forEach(::addLine)
            "Polygon" -> addArea(coordinates)
            "MultiPolygon" -> list(coordinates).forEach(::addArea)
        }
    }
}

/**
 * A GeoJSON file: our own (`toGeoJSON`), Google's starred places, or another app's. `labelled`:
 * Google's "My labelled places", whose names are the user's labels. Its lines and areas are the
 * drawing.
 */
internal fun readGeoJson(json: String, labelled: Boolean = false): Contents {
    val data = Json.parseToJsonElement(json) as? JsonObject ?: return Contents()
    val features = when (data["type"].string()) {
        "FeatureCollection" -> list(data["features"])
        "Feature" -> listOf(data)
        // a file that is only a geometry
        else -> listOf(JsonObject(mapOf("type" to JsonPrimitive("Feature"), "geometry" to data)))
    }
    var shapes = false
    val drawing = ArrayList<Shape>()
    val items = features.flatMap { f ->
        val feature = (f as? JsonObject)?.takeIf { it["type"].string() == "Feature" } ?: return@flatMap emptyList()
        val props = feature["properties"] as? JsonObject ?: JsonObject(emptyMap())
        fun string(key: String) = props[key].string()
        val name = string("name")?.ifEmpty { null } ?: string("title")
        val geometry = Geometry(feature["geometry"])
        if (geometry.others) shapes = true
        if (geometry.lines.isNotEmpty() || geometry.areas.isNotEmpty()) {
            drawing += Shape(cleanName(name.orEmpty(), 200), geometry.lines, geometry.areas)
        }
        // (without any geometry: a place of Google's whose position is not in the file)
        (if (geometry.points.isNotEmpty() || geometry.others) geometry.points else listOf(null)).mapNotNull { lngLat ->
            when {
                isGoogleFeature(props) -> googleFeature(props, lngLat)
                labelled -> labelledItem(string("name").orEmpty(), string("address").orEmpty(), lngLat)
                else -> makeItem(
                    name, lngLat, address = string("address"),
                    note = string("note") ?: string("description"),
                    extra = fromOwnProps((props["moreLists"] as? JsonArray).orEmpty().mapNotNull { it.string() }, ::string),
                )
            }
        }
    }
    return Contents(items, shapes, drawing)
}

/** The places of a file that we wrote ourselves; none for anything broken. */
fun parsePlaces(json: String): List<SavedPlace> = try {
    toSaved(readGeoJson(json).items)
} catch (_: Exception) {
    emptyList()
} catch (_: StackOverflowError) {
    emptyList()
}
