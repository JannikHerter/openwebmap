package org.openwebmap.app.map

import org.junit.Assert.assertEquals
import org.junit.Test
import org.maplibre.geojson.Feature
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point
import org.maplibre.geojson.Polygon
import org.openwebmap.app.core.file.openFile
import org.openwebmap.app.core.importer.PickedFile
import org.openwebmap.app.core.importer.readFiles
import java.io.File

/** What the map gets of an opened file (the web app's file/FileLayer.tsx). */
class FileFeaturesTest {
    private fun featuresOf(name: String, bytes: ByteArray): List<Feature> =
        fileFeatures(openFile(listOf(name), readFiles(listOf(PickedFile(name) { bytes.inputStream() })), emptyList())!!).features()!!

    private fun fixture(name: String) = featuresOf(name, File("../../web/src/importer/fixtures/drawings/$name").readBytes())

    @Test
    fun `each part is a line of its own, and nothing is drawn across a gap`() {
        val features = fixture("recording.gpx")
        assertEquals(listOf(3, 2), features.mapNotNull { (it.geometry() as? LineString)?.coordinates()?.size })
        // one start and one end for the whole track, and the recording of one point
        assertEquals(listOf("end", "start"), features.filter { it.hasProperty("end") }.map { it.getStringProperty("end") })
        assertEquals(1, features.count { it.geometry() is Point && it.hasProperty("shape") && !it.hasProperty("end") })
        assertEquals(listOf("Hut"), features.filter { it.hasProperty("item") }.map { it.getStringProperty("name") })
    }

    @Test
    fun `an area has its holes, and a track across the 180 degree line goes on beyond it`() {
        assertEquals(true, fixture("shapes.kml").any { (it.geometry() as? Polygon)?.coordinates().orEmpty().size > 1 })
        val lons = fixture("date-line.gpx").mapNotNull { it.geometry() as? LineString }.flatMap { it.coordinates() }.map { it.longitude() }
        assertEquals(true, lons.zipWithNext().all { (a, b) -> Math.abs(a - b) < 180 })
    }

    @Test
    fun `a long recording is one line, with each point once`() {
        val n = 100_000
        val points = (0 until n).joinToString("") { "<trkpt lat=\"${50 + it / 1e6}\" lon=\"7\"/>" }
        val features = featuresOf("long.gpx", "<gpx><trk><trkseg>$points</trkseg></trk></gpx>".toByteArray())
        assertEquals(3, features.size)
        assertEquals(listOf(n), features.mapNotNull { (it.geometry() as? LineString)?.coordinates()?.size })
    }
}
