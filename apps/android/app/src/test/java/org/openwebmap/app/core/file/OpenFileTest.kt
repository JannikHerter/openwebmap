package org.openwebmap.app.core.file

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.importer.Line
import org.openwebmap.app.core.importer.PickedFile
import org.openwebmap.app.core.importer.readFiles
import java.io.File

/** What an opened file is called, and what is selected in it (the web app's file/openFile.app.test.ts). */
class OpenFileTest {
    private val fixtures = File("../../web/src/importer/fixtures/drawings")
    private fun open(vararg names: String) = openFile(names.toList(), readFiles(names.map { PickedFile(it) { File(fixtures, it).inputStream() } }), emptyList())

    @Test
    fun `is called like the file, and starts with a track`() {
        val file = open("recording.gpx")!!
        assertEquals("recording", file.name)
        assertEquals(0, file.firstTrack)
        assertEquals(listOf("Hut"), file.places.map { it.name })
        assertEquals("recording + 1", open("recording.gpx", "shapes.kml")!!.name)
        // its tracks and areas are counted apart
        val shapes = open("shapes.kml")!!
        assertEquals(shapes.drawing.filter { it.isTrack }.indices.map { it + 1 }, shapes.drawing.filter { it.isTrack }.map(shapes::numberOf))
        assertEquals(shapes.drawing.filterNot { it.isTrack }.indices.map { it + 1 }, shapes.drawing.filterNot { it.isTrack }.map(shapes::numberOf))
    }

    @Test
    fun `is none without a position`() {
        assertNull(openFile(listOf("x.gpx"), readFiles(listOf(PickedFile("x.gpx") { "<gpx/>".byteInputStream() })), emptyList()))
    }

    @Test
    fun `the router knows no longitude beyond 180 degrees`() {
        val lines = listOf(Line(listOf(LngLat(179.9, 1.0), LngLat(180.1, 1.0))), Line(listOf(LngLat(-180.2, 1.0))))
        assertEquals(listOf(179.9, -179.9, 179.8), followable(lines).map { Math.round(it.lon * 10) / 10.0 })
    }
}
