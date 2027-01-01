package org.openwebmap.app.core.model

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

/** A port of the web app's map/indoor.test.ts, plus the stored layer choice. */
class MapLayersTest {
    @Test
    fun `splits level lists and sorts them, lowest first`() {
        assertEquals(listOf("-1", "0", "1", "2", "3"), levelsOf(listOf("0", "-1;0", "1", "", "2;3", "1")))
    }

    @Test
    fun `expands signed ranges in lists and keeps only explicit fractional levels`() {
        assertEquals(listOf("-2", "-1", "0", "1"), levelsOf(listOf("-2-1", "0")))
        assertEquals(listOf("-2", "-1"), levelsOf(listOf("-2--1")))
        assertEquals(listOf("-1", "0", "0.5", "1", "2", "3"), levelsOf(listOf("-1;0;0.5;1-3")))
        assertEquals(listOf("-1", "-0.5", "0", "1", "1.5"), levelsOf(listOf("-1--0.5; -0.5-1.5")))
        for (tag in listOf("B-1", "3-1", "0-999", "0-9999999999")) assertEquals(listOf(tag), levelsOf(listOf(tag)))
    }

    @Test
    fun `filters the original tile tags for the selected floor`() {
        val tags = setOf("-2-1", "-2--1", "-1;0;0.5;1-8", "10", "0")
        assertJson("""["in",["to-string",["get","level"]],["literal",["0","-1;0;0.5;1-8","-2-1"]]]""", onLevel("0", tags))
        assertTrue(isOnLevel("-2--1", "-1"))
        assertFalse(isOnLevel("-2-1", "0.5"))
        assertTrue(isOnLevel("-1;0;0.5;1-8", "7"))
    }

    @Test
    fun `shows the chosen level if it is here, else the one nearest the ground`() {
        assertEquals("2", shownLevel(listOf("0", "1", "2"), "2"))
        assertEquals("0", shownLevel(listOf("-1", "0", "1"), "5"))
        assertEquals("1", shownLevel(listOf("1", "2"), "5"))
        assertNull(shownLevel(emptyList(), "0"))
    }

    @Test
    fun `takes the ground floor, else the one nearest it`() {
        assertEquals("0", nearestGround(listOf("-1", "0", "1")))
        assertEquals("-1", nearestGround(listOf("-3", "-2", "-1")))
        assertEquals("1", nearestGround(listOf("-2", "1", "2")))
        assertNull(nearestGround(emptyList()))
        assertEquals("0", nearestGround(listOf("UG", "0", "1")))
        assertEquals("UG", nearestGround(listOf("UG")))
    }

    @Test
    fun `finds a level in a list, not in a longer one`() {
        assertTrue(isOnLevel("-1;0", "0"))
        assertFalse(isOnLevel("-1", "1"))
        assertFalse(isOnLevel("10", "1"))
    }

    private fun square(x: Double, y: Double = 0.0, size: Double = 1.0): List<List<LngLat>> =
        listOf(listOf(LngLat(x, y), LngLat(x + size, y), LngLat(x + size, y + size), LngLat(x, y + size), LngLat(x, y)))

    private fun room(name: String, level: String, x: Double = 0.0, indoor: String = "room") =
        IndoorFeature(level, indoor, name, listOf(square(x)))

    private fun within(x: Double) =
        """["within",{"type":"Polygon","coordinates":[[[$x,0.0],[${x + 1},0.0],[${x + 1},1.0],[$x,1.0],[$x,0.0]]]}]"""

    private fun assertJson(expected: String, actual: Any?) =
        assertEquals(Json.parseToJsonElement(expected), actual)

    @Test
    fun `hides a shop in its own room on another floor - name and room together`() {
        assertJson(
            """["all",["match",["get","name"],"Bakery",${within(0.0)},"Books",${within(4.0)},false],""" +
                """["!",["match",["get","name"],"Shoes",${within(2.0)},false]]]""",
            otherFloorPois(listOf(room("Bakery", "-1"), room("Books", "-1", 4.0), room("Shoes", "0", 2.0)), "0"),
        )
    }

    @Test
    fun `keeps a shop in a room of its name on the shown floor, or one spanning it`() {
        assertJson(
            """["all",["match",["get","name"],"Café",${within(0.0)},false],["!",["match",["get","name"],"Café",${within(2.0)},false]]]""",
            otherFloorPois(listOf(room("Café", "-1"), room("Café", "0", 2.0)), "0"),
        )
        assertNull(otherFloorPois(listOf(room("Store", "-1;0")), "0"))
        assertNull(otherFloorPois(listOf(room("Store", "-2-1")), "0"))
        // two rooms of a name: in either
        assertJson(
            """["match",["get","name"],"Café",["any",${within(0.0)},${within(2.0)}],false]""",
            otherFloorPois(listOf(room("Café", "-1"), room("Café", "1", 2.0)), "0"),
        )
    }

    @Test
    fun `ignores rooms without a floor, corridors and areas`() {
        assertNull(otherFloorPois(listOf(room("Pandora", "")), "0"))
        // a station's area has the name of the stops above it
        assertNull(otherFloorPois(listOf(room("Hauptbahnhof", "-2", indoor = "area")), "0"))
    }

    @Test
    fun `the whole directory distinguishes adjacent IDs of the same name on different floors`() {
        val bar = Place("bar", "Café", LngLat(16.376, 48.186), osmType = "node", osmId = 11833268403, tags = mapOf("level" to "0;1"))
        val other = bar.copy(osmId = 11833268404, tags = mapOf("level" to "-2"))
        val unknown = bar.copy(osmId = 11833268405, tags = emptyMap())
        val places = listOf(bar, bar.copy(category = "shop=bookmaker"), other, unknown)
        val id = """["number",["id"],0]"""
        val key = """["concat",["floor",["/",$id,1000000000]],":",["%",$id,1000000000]]"""
        val rooms = otherFloorPois(listOf(room("Café", "1")), "-2")
        assertJson(
            """["match",$key,"17604:19312819",true,"17604:19312820",false,$rooms]""",
            directoryPois(places, "-2", false, rooms),
        )
        for (level in listOf("0", "1")) {
            assertJson(
                """["match",$key,"118:332684031",false,"118:332684041",true,false]""",
                directoryPois(places, level, true, null),
            )
        }
    }

    @Test
    fun `a room more than a couple of kilometres away is far`() {
        val at = LngLat(11.565, 48.139)
        assertFalse(farFrom(listOf(square(11.566, 48.1395, 0.001)), at))
        assertTrue(farFrom(listOf(square(11.61, 48.139, 0.001)), at))
        assertTrue(farFrom(listOf(square(11.565, 48.17, 0.001)), at))
        assertFalse(farFrom(emptyList(), at))
    }

    @Test
    fun `a year the archive does not have is the current imagery`() {
        assertEquals(0, MapLayers(imageryYear = 2017).checked().imageryYear)
        assertEquals(2020, MapLayers(imageryYear = 2020).checked().imageryYear)
    }

    @Test
    fun `names the style groups that are on`() {
        assertEquals(setOf("terrain", "indoor"), MapLayers(terrain = true, indoor = true, contours = true).styleGroups)
    }
}
