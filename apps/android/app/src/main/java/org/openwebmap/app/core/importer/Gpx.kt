package org.openwebmap.app.core.importer

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.lineLength

/* GPX files, a port of the web app's importer/gpx.ts. */

/** What some devices write as every waypoint's type: no group of the user's. */
private val NO_GROUP = Regex("^(?:user|wpt|waypoint)$", RegexOption.IGNORE_CASE)

private class Waypoint(val lngLat: LngLat?) {
    val fields = HashMap<String, MutableList<String>>()
    operator fun get(key: String): String? = fields[key]?.first()
}

/**
 * A GPX file: its waypoints as places, with the group (`<type>`) that OsmAnd and others put them
 * into, else the file's own name (Organic Maps writes a list a file), as their list.
 */
internal fun readGpx(xml: String): Contents {
    val items = ArrayList<ImportItem>()
    var shapes = false
    var own = false
    var title = ""
    var point: Waypoint? = null
    readXml(
        xml,
        object : XmlReader {
            override fun open(name: String, attr: (String) -> String?, parent: String) {
                when (localName(name)) {
                    "gpx" -> own = attr("creator") == "OpenWebMap"
                    "trk", "rte" -> shapes = true
                    "wpt" -> point = Waypoint(validLngLat(number(attr("lon")), number(attr("lat"))))
                }
            }

            override fun close(name: String, text: String, parent: String) {
                val tag = localName(name)
                if (tag == "name" && localName(parent) == "metadata") title = text
                val at = point ?: return
                if (tag != "wpt") {
                    // (a link in it has a type of its own)
                    val key = when (localName(parent)) {
                        "wpt" -> tag
                        "link" -> return
                        else -> name
                    }
                    if (text.isNotEmpty()) at.fields.getOrPut(key) { mutableListOf() } += text
                    return
                }
                point = null
                val item = if (own) {
                    makeItem(
                        at["name"], at.lngLat, address = at["desc"], note = at["cmt"],
                        extra = fromOwnProps(at.fields["owm:moreLists"].orEmpty()) { if (it == "list") at["type"] else at["owm:$it"] },
                    )
                } else {
                    val group = at["type"]?.takeUnless(NO_GROUP::matches)
                    makeItem(
                        at["name"], at.lngLat, address = at["osmand:address"],
                        note = noteFrom(at["desc"], at["cmt"]), lists = listOf(group ?: title),
                    )
                }
                if (item != null) items += item
            }
        },
    )
    return Contents(items, shapes)
}

const val MAX_TRACK_FILE_BYTES = 10_000_000

data class GpxTrack(val name: String, val points: List<LngLat>, val distanceM: Double)

/** Keep separate tracks apart, even when their ends are close. Prefer tracks to duplicate routes. */
fun parseTracks(xml: String): List<GpxTrack> {
    val tracks = ArrayList<GpxTrack>()
    val routes = ArrayList<GpxTrack>()
    var title = ""
    var points = ArrayList<LngLat>()
    var active: String? = null
    try {
        readXml(
            xml,
            object : XmlReader {
                override fun open(name: String, attr: (String) -> String?, parent: String) {
                    when (val tag = localName(name)) {
                        "trk", "rte" -> {
                            active = tag
                            title = ""
                            points = ArrayList()
                        }
                        "trkpt", "rtept" -> if (tag == "${active}pt") {
                            validLngLat(number(attr("lon")), number(attr("lat")))?.let(points::add)
                        }
                    }
                }

                override fun close(name: String, text: String, parent: String) {
                    val tag = localName(name)
                    if (tag == "name" && localName(parent) == active) title = text.take(200)
                    if (tag != active) return
                    active = null
                    val distanceM = lineLength(points)
                    if (distanceM > 0) {
                        val lines = if (tag == "trk") tracks else routes
                        lines.add(GpxTrack(title, points, distanceM))
                    }
                }
            },
        )
    } catch (_: Exception) {
        return emptyList()
    } catch (_: StackOverflowError) {
        return emptyList()
    }
    return tracks.ifEmpty { routes }
}
