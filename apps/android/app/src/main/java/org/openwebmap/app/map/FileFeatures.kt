package org.openwebmap.app.map

import com.google.gson.JsonObject
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.Geometry
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point
import org.maplibre.geojson.Polygon
import org.openwebmap.app.core.file.OpenFile
import org.openwebmap.app.core.geo.LngLat

private fun LngLat.point() = Point.fromLngLat(lon, lat)

/**
 * What an opened file has, as it has it: each segment a line of its own, with nothing across a gap
 * (web: file/FileLayer.tsx `featuresOf`). A long recording has 100,000 points: not on the main thread.
 */
fun fileFeatures(file: OpenFile): FeatureCollection {
    val features = ArrayList<Feature>()
    fun add(geometry: Geometry, kind: String, index: Int, name: String? = null, end: String? = null) {
        features += Feature.fromGeometry(geometry, JsonObject().apply {
            addProperty(kind, index)
            name?.takeIf { it.isNotEmpty() }?.let { addProperty("name", it) }
            end?.let { addProperty("end", it) }
        })
    }
    file.drawing.forEachIndexed { i, shape ->
        for (rings in shape.areas) add(Polygon.fromLngLats(rings.map { ring -> ring.map { it.point() } }), "shape", i, shape.name)
        for (line in shape.lines) {
            // (a recording that was stopped at once is a point)
            val drawn = if (line.points.size > 1) LineString.fromLngLats(line.points.map { it.point() }) else line.points.first().point()
            add(drawn, "shape", i, shape.name)
        }
        val start = shape.lines.firstOrNull()?.points?.first()
        val end = shape.lines.lastOrNull()?.points?.last()
        if (start != null && end != null && start !== end) {
            add(end.point(), "shape", i, end = "end")
            add(start.point(), "shape", i, end = "start")
        }
    }
    file.places.forEachIndexed { i, place -> add(place.lngLat.point(), "item", i, place.name) }
    return FeatureCollection.fromFeatures(features)
}
