package org.openwebmap.app.core.timeline

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import javax.xml.parsers.DocumentBuilderFactory

class TimelineExportTest {
    private val day = Day(HOME).stay(30).move(0.0, 1.4, 10).stay(30)
    private val segments = segment(day.points)
    private val names: (Visit) -> String? = { v -> if (v.startMs == segments.first().startMs) "Home <&> \"sweet\"" else null }

    @Test
    fun `GPX - visits as named waypoints, trips as timed tracks, well-formed`() {
        val gpx = timelineToGPX(segments, names)
        val doc = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }.newDocumentBuilder()
            .parse(gpx.byteInputStream())
        val wpts = doc.getElementsByTagName("wpt")
        assertEquals(2, wpts.length)
        assertEquals("Home <&> \"sweet\"", doc.getElementsByTagName("name").item(0).textContent)
        val trip = segments[1] as Trip
        assertEquals(trip.points.size, doc.getElementsByTagName("trkpt").length)
        assertEquals("walk", doc.getElementsByTagName("type").let { list -> (0 until list.length).map { list.item(it).textContent } }.last())
        assertTrue(gpx.contains("<time>2026-12-07T00:"))
    }

    @Test
    fun `GeoJSON - points and lines with times and the mode`() {
        val json = Json.parseToJsonElement(timelineToGeoJSON(segments, names)).jsonObject
        val features = json["features"]!!.jsonArray.map { it.jsonObject }
        assertEquals(listOf("visit", "trip", "visit"), features.map { it["properties"]!!.jsonObject["kind"]!!.jsonPrimitive.content })
        val trip = features[1]
        assertEquals("LineString", trip["geometry"]!!.jsonObject["type"]!!.jsonPrimitive.content)
        val coords = trip["geometry"]!!.jsonObject["coordinates"] as JsonArray
        val times = trip["properties"]!!.jsonObject["coordTimes"] as JsonArray
        assertEquals(coords.size, times.size)
        assertEquals("walk", trip["properties"]!!.jsonObject["mode"]!!.jsonPrimitive.content)
        assertEquals("Home <&> \"sweet\"", (features[0]["properties"] as JsonObject)["name"]!!.jsonPrimitive.content)
        assertFalse((features[2]["properties"] as JsonObject).containsKey("name"))
    }

    @Test
    fun `the whole history as one track per day`() {
        val gpx = buildString { writePointsGPX(sequenceOf(day.points, emptyList(), day.points.take(3)), this) }
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(gpx.byteInputStream())
        assertEquals(2, doc.getElementsByTagName("trk").length)
        assertEquals(day.points.size + 3, doc.getElementsByTagName("trkpt").length)
    }
}
