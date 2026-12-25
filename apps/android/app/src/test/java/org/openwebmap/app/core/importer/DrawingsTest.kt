package org.openwebmap.app.core.importer

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream

/** The lines and areas of a file: a port of the web app's importer/drawings.test.ts, with the same files. */
class DrawingsTest {
    private val fixtures = File("../../web/src/importer/fixtures/drawings")
    private fun read(vararg files: Pair<String, ByteArray>) = readFiles(files.map { (name, bytes) -> PickedFile(name) { ByteArrayInputStream(bytes) } })
    private fun read(text: String, name: String = "x.gpx") = read(name to text.toByteArray())

    private fun number(d: Double) = JsonPrimitive(Math.round(d * 1e6) / 1e6)
    private fun json(points: List<LngLat>) = JsonArray(points.map { JsonArray(listOf(number(it.lon), number(it.lat))) })
    private fun list(items: List<JsonElement>) = JsonArray(items)

    /** What was read, as `expected.json` writes it. */
    private fun asExpected(read: Imported) = JsonObject(
        mapOf(
            "drawing" to list(
                read.drawing.map { shape ->
                    JsonObject(
                        mapOf(
                            "name" to JsonPrimitive(shape.name),
                            "lines" to list(
                                shape.lines.map { line ->
                                    val heights = line.heights?.map { if (it.isNaN()) JsonNull else number(it) }
                                    JsonObject(listOfNotNull("points" to json(line.points), heights?.let { "heights" to list(it) }).toMap())
                                },
                            ),
                            "areas" to list(shape.areas.map { rings -> list(rings.map(::json)) }),
                        ),
                    )
                },
            ),
            "places" to list(read.items.map { JsonPrimitive(it.name) }),
            "damaged" to JsonPrimitive(read.damaged),
        ),
    )

    /** (170 and 170.0 are the same number) */
    private fun JsonElement.plain(): Any? = when (this) {
        is JsonObject -> mapValues { it.value.plain() }
        is JsonArray -> map { it.plain() }
        is JsonNull -> null
        is JsonPrimitive -> if (isString) content else content.toDoubleOrNull() ?: content
    }

    @Test
    fun `reads them like the web app`() {
        val expected = Json.parseToJsonElement(File(fixtures, "expected.json").readText()).jsonObject
        assertEquals(fixtures.list().orEmpty().toSet() - "expected.json", expected.keys)
        for ((name, content) in expected) {
            assertEquals(name, content.plain(), asExpected(read(name to File(fixtures, name).readBytes())).plain())
        }
    }

    @Test
    fun `knows a file by its content, many apps send one without a name or type`() {
        assertEquals(2, read("document" to File(fixtures, "recording.gpx").readBytes()).drawing.size)
        assertEquals(4, read("attachment.bin" to File(fixtures, "shapes.kml").readBytes()).drawing.size)
    }

    @Test
    fun `a file that is none, or means no good`() {
        val deep = "{\"type\":\"GeometryCollection\",\"geometries\":[".repeat(5000) + "]}".repeat(5000)
        val files = listOf(
            "" to false,
            "%PDF-1.7 …" to false,
            "<!doctype html><html><body><p>404</p></body></html>" to false,
            "{\"type\":\"FeatureCollection\",\"features\":[" to true,
            "<gpx>" + "<trk>".repeat(100_000) to true,
            "<gpx></gpx>" to false,
        )
        for ((text, damaged) in files) {
            val read = read(text)
            assertEquals(text.take(40), Triple(0, 0, damaged), Triple(read.drawing.size, read.items.size, read.damaged))
        }
        assertEquals(0, read(deep, "x.geojson").drawing.size)
    }

    @Test
    fun `numbers and attributes as programs write them`() {
        fun lon(attributes: String) = read("<gpx><rte><rtept $attributes/></rte></gpx>").drawing.singleOrNull()?.lines?.single()?.points?.single()?.lon
        for (written in listOf("lat='1' lon='7.5'", "LAT = \"1\"\n\tLON\n=\n\"7.5\"", "xlon=\"3\" lon=\"+7.50\" lat=\"1.\"", "lat=\".5\" lon=\" 75e-1 \"", "a=\">\" lat=\"1\" lon=\"&#55;.5\"")) {
            assertEquals(written, 7.5, lon(written)!!, 0.0)
        }
        for (written in listOf("lat=\"1\"", "lat=\"1\" lon=\"\"", "lat=\"1\" lon=\"7,5\"", "lat=\"1\" lon=\"NaN\"", "lat=\"1\" lon=\"0x7\"", "lat=\"1\" lon=\"7d\"", "lat=\"1\" lon=\"-\"", "lat=\"1\" lon=\"1e\"", "lat=\"1\" lon=7.5")) {
            assertEquals(written, null, lon(written))
        }
    }

    @Test
    fun `a huge file is not read to its end`() {
        var given = 0
        val endless = object : InputStream() {
            private val start = "<gpx>".toByteArray()
            override fun read() = (if (given < start.size) start[given].toInt() else ' '.code).also { given++ }
        }
        val read = readFiles(listOf(PickedFile("x.gpx") { endless }))
        assertEquals(true to 0, read.tooBig to read.drawing.size)
        assertTrue("$given", given < MAX_FILE_BYTES + 200_000)
    }

    @Test
    fun `more points and shapes than the app can show are left out, and it says so`() {
        // two in one place: the limit is for all files together
        val count = MAX_POINTS * 6 / 10
        val half = "<gpx><trk><trkseg>${"<trkpt lat=\"1\" lon=\"1\"/>".repeat(count)}</trkseg></trk></gpx>".toByteArray()
        val read = read("a.gpx" to half, "b.gpx" to half)
        assertEquals(listOf(count, MAX_POINTS - count), read.drawing.map { it.lines.single().points.size })
        assertTrue(read.tooBig)

        val room = Room()
        val line = Shape("", listOf(Line(listOf(LngLat(1.0, 1.0)))))
        assertEquals(MAX_SHAPES, fitting(List(MAX_SHAPES + 1) { line }, room).size)
        assertTrue(room.cut)
        // half an outline is another area
        val area = Shape("", emptyList(), listOf(listOf(List(5) { LngLat(1.0, 1.0) })))
        assertTrue(fitting(listOf(area), Room(points = 4, shapes = 9)).isEmpty())
    }
}
