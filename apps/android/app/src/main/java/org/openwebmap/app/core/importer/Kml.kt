package org.openwebmap.app.core.importer

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.cleanName

/* KML files, a port of the web app's importer/kml.ts. */

private val CONTAINERS = setOf("Document", "Folder")
private val SHAPES = setOf("LineString", "LinearRing", "Polygon", "Track", "MultiTrack")
private val SPACE = Regex("\\s")

/** What stands between white space. */
private fun words(text: String) = text.splitToSequence(' ', '\n', '\t', '\r').filter { it.isNotEmpty() }

private class Container(var name: String = "")

private class Placemark(val folder: Container?) {
    val fields = HashMap<String, String>()
    var shape = false
    val lines = ArrayList<Line>()
    val areas = ArrayList<List<List<LngLat>>>()
}

/** "6.9,50.9,120" or "6.9 50.9 120": added to the line, with its height if it has one. */
private fun LineReader.add(point: List<String>) =
    add(validLngLat(number(point.getOrNull(0)), number(point.getOrNull(1))), number(point.getOrNull(2)))

/** The coordinates of a line or an outline: "6.9,50.9,120 6.91,50.91,125 …". */
private fun readLine(coordinates: String): Line? {
    val line = LineReader()
    for (point in words(coordinates)) line.add(point.split(','))
    return line.done()
}

/**
 * A KML file (Google My Maps, Google Earth, Organic Maps): its placemarks that are points, on a
 * list called like the folder they are in, or the document if they are in none. The other placemarks
 * are the drawing.
 */
internal fun readKml(xml: String): Contents {
    val marks = ArrayList<Placemark>()
    val containers = ArrayList<Container>()
    // nameless folders, each with what it lies in; the inner ones first
    val unnamed = ArrayList<Pair<Container, Container>>()
    var mark: Placemark? = null
    var shapes = false
    // the outline and the holes of the area being read
    var rings: ArrayList<List<LngLat>>? = null
    var hole = false
    var track = LineReader()
    val whole = readXml(
        xml,
        object : XmlReader {
            override fun open(name: String, attr: (String) -> String?, parent: String) {
                when (val tag = localName(name)) {
                    in CONTAINERS -> containers += Container()
                    "Placemark" -> mark = Placemark(containers.lastOrNull()).also { marks += it }
                    in SHAPES -> {
                        shapes = true
                        mark?.shape = true
                        if (tag == "Polygon") rings = ArrayList()
                        if (tag == "Track") track = LineReader()
                    }
                    "innerBoundaryIs" -> hole = true
                    "outerBoundaryIs" -> hole = false
                }
            }

            override fun close(name: String, text: String, parent: String) {
                val tag = localName(name)
                val within = localName(parent)
                val folder = containers.lastOrNull()
                val area = rings
                when {
                    tag == "coordinates" && within != "Point" && mark != null -> {
                        val line = readLine(text)
                        if (within != "LinearRing" || area == null) {
                            if (line != null) mark?.lines?.add(line)
                        } else if (line != null && line.points.size > 2) {
                            if (hole) area.add(line.points) else area.add(0, line.points)
                        }
                    }
                    tag == "coord" -> track.add(words(text).toList())
                    tag == "Track" -> track.done()?.let { mark?.lines?.add(it) }
                    tag == "Polygon" -> {
                        if (!area.isNullOrEmpty()) mark?.areas?.add(area)
                        rings = null
                    }
                    tag == "Placemark" -> mark = null
                    tag in CONTAINERS -> {
                        val around = containers.getOrNull(containers.size - 2)
                        if (folder != null && folder.name.isEmpty() && around != null) unnamed += folder to around
                        containers.removeAt(containers.lastIndex)
                    }
                    tag == "name" && within in CONTAINERS && folder != null -> folder.name = text
                    text.isNotEmpty() && (within == "Placemark" || within == "Point") -> mark?.fields?.putIfAbsent(tag, text)
                }
            }
        },
    )
    for ((folder, around) in unnamed.asReversed()) folder.name = around.name
    val items = marks.mapNotNull { m ->
        val at = m.fields["coordinates"].orEmpty().split(SPACE, 2).first().split(",")
        val lngLat = validLngLat(number(at.getOrNull(0)), number(at.getOrNull(1)))
        // a line or an area is no place that lacks its position
        if (m.shape && lngLat == null) return@mapNotNull null
        makeItem(
            m.fields["name"], lngLat, address = m.fields["address"],
            note = plainText(m.fields["description"].orEmpty()), lists = listOf(m.folder?.name),
        )
    }
    val drawing = marks.filter { it.lines.isNotEmpty() || it.areas.isNotEmpty() }
        .map { Shape(cleanName(it.fields["name"].orEmpty(), 200), it.lines, it.areas) }
    return Contents(items, shapes, drawing, damaged = !whole)
}
