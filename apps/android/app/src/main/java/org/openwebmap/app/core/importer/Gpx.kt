package org.openwebmap.app.core.importer

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.cleanName

/* GPX files, a port of the web app's importer/gpx.ts. */

/** What some devices write as every waypoint's type: no group of the user's. */
private val NO_GROUP = Regex("^(?:user|wpt|waypoint)$", RegexOption.IGNORE_CASE)

/** A track or route while it is read. */
private class Track {
    var name = ""
    val lines = ArrayList<Line>()
}

/** A point of a track, which waits for its height. */
private class TrackPoint(val at: LngLat?) {
    var height: Double? = null
}

private class Waypoint(val lngLat: LngLat?) {
    val fields = HashMap<String, MutableList<String>>()
    operator fun get(key: String): String? = fields[key]?.first()
}

/**
 * A GPX file: its waypoints as places, with the group (`<type>`) that OsmAnd and others put them
 * into, else the file's own name (Organic Maps writes a list a file), as their list. Its tracks and
 * routes are the drawing.
 */
internal fun readGpx(xml: String): Contents {
    val items = ArrayList<ImportItem>()
    var shapes = false
    var own = false
    var title = ""
    var point: Waypoint? = null
    val drawing = ArrayList<Shape>()
    var track: Track? = null
    var line = LineReader()
    var next: TrackPoint? = null
    fun endLine() {
        line.done()?.let { track?.lines?.add(it) }
        line = LineReader()
    }
    fun endTrack() {
        endLine()
        track?.takeIf { it.lines.isNotEmpty() }?.let { drawing += Shape(it.name, it.lines) }
        track = null
    }
    val whole = readXml(
        xml,
        object : XmlReader {
            override fun open(name: String, attr: (String) -> String?, parent: String) {
                when (localName(name)) {
                    "gpx" -> own = attr("creator") == "OpenWebMap"
                    "trkpt", "rtept" -> next = TrackPoint(validLngLat(number(attr("lon")), number(attr("lat"))))
                    "trk", "rte" -> {
                        shapes = true
                        track = Track()
                    }
                    "wpt" -> point = Waypoint(validLngLat(number(attr("lon")), number(attr("lat"))))
                }
            }

            override fun close(name: String, text: String, parent: String) {
                val tag = localName(name)
                if (tag == "name") {
                    when (localName(parent)) {
                        "metadata" -> title = text
                        "trk", "rte" -> track?.name = cleanName(text, 200)
                    }
                }
                val passed = next
                if (passed != null) {
                    if (tag == "ele") {
                        passed.height = number(text)
                    } else if (tag == "trkpt" || tag == "rtept") {
                        line.add(passed.at, passed.height)
                        next = null
                    }
                } else if (tag == "trkseg") {
                    endLine()
                } else if (tag == "trk" || tag == "rte") {
                    endTrack()
                }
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
    // (a recording that was cut off: what there is of it)
    if (!whole) endTrack()
    return Contents(items, shapes, drawing, damaged = !whole)
}

/**
 * Points of the track in a GPX file, in order; a route (`rtept`) only if there is no track,
 * since files often carry both for the same way. None for what is no GPX.
 */
fun parseTrack(xml: String): List<LngLat> {
    val track = ArrayList<LngLat>()
    val route = ArrayList<LngLat>()
    try {
        readXml(
            xml,
            object : XmlReader {
                override fun open(name: String, attr: (String) -> String?, parent: String) {
                    val line = when (localName(name)) {
                        "trkpt" -> track
                        "rtept" -> route
                        else -> return
                    }
                    validLngLat(number(attr("lon")), number(attr("lat")))?.let(line::add)
                }
            },
        )
    } catch (_: Exception) {
        return emptyList()
    } catch (_: StackOverflowError) {
        return emptyList()
    }
    return if (track.size >= 2) track else route
}
