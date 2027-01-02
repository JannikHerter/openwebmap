package org.openwebmap.app.core.importer

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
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

data class GpxTrack(
    val name: String,
    val points: List<LngLat>,
    val distanceM: Double,
    /** Original lines for display. Keep every segment, including overlaps and gaps. */
    val segments: List<List<LngLat>>,
)

/** Valhalla's limit for matching a track to the roads (service_limits.trace). */
const val MAX_TRACK_M = 195_000.0

private const val JOIN_M = 100.0

/** A shared stretch can end at a fork well before a ends. Require three identical points there. */
private fun joinAt(a: GpxTrack, b: GpxTrack): Int? {
    val line = a.points
    val start = b.points.first()
    val gap = distanceM(line.last(), start)
    val close = gap <= JOIN_M && gap < minOf(a.distanceM, b.distanceM)
    val i = line.lastIndexOf(start)
    if (i > 0) {
        val tail = lineLength(line.subList(i, line.size))
        val shared = b.points.size > 3 && (1..2).all { line.getOrNull(i + it) == b.points[it] }
        // The continuation must extend the route, and leave most of the first section intact.
        if (tail < minOf(a.distanceM / 2, b.distanceM) && (tail <= JOIN_M || shared)) return i
    }
    return line.size.takeIf { close }
}

/** Only replace the choices if every track belongs to one unambiguous chain. */
private fun joinTracks(tracks: List<GpxTrack>): List<GpxTrack> {
    // Bound the pairwise search on large collections.
    if (tracks.size !in 2..100) return tracks
    val next = IntArray(tracks.size) { -1 }
    val cut = IntArray(tracks.size) { tracks[it].points.size }
    val incoming = BooleanArray(tracks.size)
    for ((i, a) in tracks.withIndex()) {
        for ((j, b) in tracks.withIndex()) {
            if (i == j) continue
            val end = joinAt(a, b) ?: continue
            if (next[i] >= 0 || incoming[j]) return tracks
            next[i] = j
            cut[i] = end
            incoming[j] = true
        }
    }
    var i = tracks.indices.singleOrNull { !incoming[it] } ?: return tracks
    val points = ArrayList<LngLat>()
    var count = 0
    while (i >= 0) {
        points.addAll(tracks[i].points.subList(0, cut[i]))
        count++
        i = next[i]
    }
    if (count != tracks.size) return tracks
    val distanceM = lineLength(points)
    return if (distanceM <= MAX_TRACK_M) listOf(GpxTrack("", points, distanceM, tracks.flatMap { it.segments })) else tracks
}

/** Prefer tracks to duplicate routes. */
fun parseTracks(xml: String): List<GpxTrack> {
    val tracks = ArrayList<GpxTrack>()
    val routes = ArrayList<GpxTrack>()
    var title = ""
    var points = ArrayList<LngLat>()
    var segments = ArrayList<MutableList<LngLat>>()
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
                            segments = ArrayList()
                        }
                        "trkseg" -> if (active == "trk") segments.add(ArrayList())
                        "trkpt", "rtept" -> if (tag == "${active}pt") {
                            validLngLat(number(attr("lon")), number(attr("lat")))?.let {
                                points.add(it)
                                segments.lastOrNull()?.add(it)
                            }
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
                        lines.add(GpxTrack(title, points, distanceM, segments.ifEmpty { listOf(points) }))
                    }
                }
            },
        )
    } catch (_: Exception) {
        return emptyList()
    } catch (_: StackOverflowError) {
        return emptyList()
    }
    return if (tracks.isEmpty()) routes else joinTracks(tracks)
}
