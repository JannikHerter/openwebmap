package org.openwebmap.app.core.timeline

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.openwebmap.app.core.geo.LngLat
import java.time.Instant
import java.util.Locale

/*
 * The timeline as files, the user's own copy of it (docs/research/2026-12-timeline.md
 * "Export"): GPX, which every map and tracking app reads (OsmAnd, Organic Maps, Dawarich,
 * Reitti, GPSLogger's viewers), and GeoJSON for anything else. Written only when the user asks,
 * to a file the user picks.
 */

private fun iso(ms: Long): String = Instant.ofEpochMilli(ms).toString()

private fun fixed(d: Double, digits: Int) = "%.${digits}f".format(Locale.ROOT, d)

private fun xmlEscape(text: String) = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

private fun trkpt(p: TimelinePoint): String =
    "      <trkpt lat=\"${fixed(p.at.lat, 7)}\" lon=\"${fixed(p.at.lon, 7)}\"><time>${iso(p.timeMs)}</time>" +
        (p.accuracyM?.let { "<hdop>${fixed(it / 5.0, 1)}</hdop>" } ?: "") + "</trkpt>"

private const val GPX_HEAD = """<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="OpenWebMap" xmlns="http://www.topografix.com/GPX/1/1">"""

/**
 * A day's visits (as waypoints, with their names where known) and trips (one track each, with
 * the times of the positions). `name`: a visit's name, null where none is known.
 */
fun timelineToGPX(segments: List<Segment>, name: (Visit) -> String?): String {
    val wpts = segments.filterIsInstance<Visit>().joinToString("") { v ->
        val label = name(v)?.let { "\n    <name>${xmlEscape(it)}</name>" }.orEmpty()
        "\n  <wpt lat=\"${fixed(v.center.lat, 7)}\" lon=\"${fixed(v.center.lon, 7)}\">\n    <time>${iso(v.startMs)}</time>$label" +
            "\n    <desc>${iso(v.startMs)} – ${iso(v.endMs)}</desc>\n    <type>visit</type>\n  </wpt>"
    }
    val trks = segments.filterIsInstance<Trip>().joinToString("") { t ->
        "\n  <trk>\n    <type>${t.mode.name.lowercase(Locale.ROOT)}</type>\n    <trkseg>\n" +
            t.points.joinToString("\n", transform = ::trkpt) + "\n    </trkseg>\n  </trk>"
    }
    return "$GPX_HEAD$wpts$trks\n</gpx>\n"
}

/** Every recorded position as one track per day given (the raw history, to move it elsewhere). */
fun writePointsGPX(days: Sequence<List<TimelinePoint>>, out: Appendable) {
    // a day at a time: a year of positions is too much to hold as one text
    out.append(GPX_HEAD)
    for (day in days) {
        if (day.isEmpty()) continue
        out.append("\n  <trk>\n    <trkseg>\n")
        day.forEachIndexed { i, p -> out.append(if (i == 0) "" else "\n").append(trkpt(p)) }
        out.append("\n    </trkseg>\n  </trk>")
    }
    out.append("\n</gpx>\n")
}

private val pretty = Json { prettyPrint = true }

/**
 * A day as GeoJSON: visits as points, trips as lines, with times (ISO 8601) and the guessed
 * mode in their properties; each line's `coordTimes` as the GPX converters write it.
 */
fun timelineToGeoJSON(segments: List<Segment>, name: (Visit) -> String?): String = pretty.encodeToString(
    JsonObject.serializer(),
    buildJsonObject {
        put("type", "FeatureCollection")
        putJsonArray("features") {
            for (s in segments) {
                when (s) {
                    is Visit -> add(
                        buildJsonObject {
                            put("type", "Feature")
                            putJsonObject("geometry") {
                                put("type", "Point")
                                putJsonArray("coordinates") { coord(s.center) }
                            }
                            putJsonObject("properties") {
                                put("kind", "visit")
                                name(s)?.let { put("name", it) }
                                put("start", iso(s.startMs))
                                put("end", iso(s.endMs))
                                put("radius_m", Math.round(s.radiusM))
                            }
                        },
                    )
                    is Trip -> add(
                        buildJsonObject {
                            put("type", "Feature")
                            putJsonObject("geometry") {
                                put("type", "LineString")
                                putJsonArray("coordinates") { for (p in s.points) addJsonArray { coord(p.at) } }
                            }
                            putJsonObject("properties") {
                                put("kind", "trip")
                                put("mode", s.mode.name.lowercase(Locale.ROOT))
                                put("start", iso(s.startMs))
                                put("end", iso(s.endMs))
                                put("distance_m", Math.round(s.distanceM))
                                putJsonArray("coordTimes") { for (p in s.points) add(iso(p.timeMs)) }
                            }
                        },
                    )
                    is Gap -> Unit
                }
            }
        }
    },
)

private fun kotlinx.serialization.json.JsonArrayBuilder.coord(at: LngLat) {
    add(fixed(at.lon, 6).toDouble())
    add(fixed(at.lat, 6).toDouble())
}
