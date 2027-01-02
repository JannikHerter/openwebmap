package org.openwebmap.app.core.importer

/* KML files, a port of the web app's importer/kml.ts. */

private val CONTAINERS = setOf("Document", "Folder")
private val SHAPES = setOf("LineString", "LinearRing", "Polygon", "Track", "MultiTrack")
private val SPACE = Regex("\\s")

private class Container(var name: String = "")

private class Placemark(val folder: Container?) {
    val fields = HashMap<String, String>()
    var shape = false
}

/**
 * A KML file (Google My Maps, Google Earth, Organic Maps): its placemarks that are points, on a
 * list called like the folder they are in, or the document if they are in none.
 */
internal fun readKml(xml: String): Contents {
    val marks = ArrayList<Placemark>()
    val containers = ArrayList<Container>()
    // nameless folders, each with what it lies in; the inner ones first
    val unnamed = ArrayList<Pair<Container, Container>>()
    var mark: Placemark? = null
    var shapes = false
    readXml(
        xml,
        object : XmlReader {
            override fun open(name: String, attr: (String) -> String?, parent: String) {
                when (localName(name)) {
                    in CONTAINERS -> containers += Container()
                    "Placemark" -> mark = Placemark(containers.lastOrNull()).also { marks += it }
                    in SHAPES -> {
                        shapes = true
                        mark?.shape = true
                    }
                }
            }

            override fun close(name: String, text: String, parent: String) {
                val tag = localName(name)
                val within = localName(parent)
                val folder = containers.lastOrNull()
                when {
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
    return Contents(items, shapes)
}
