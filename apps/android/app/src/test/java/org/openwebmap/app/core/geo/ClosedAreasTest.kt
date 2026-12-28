package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

/** Port of packages/shared/src/closed-areas.test.ts. */
class ClosedAreasTest {
    private class Town(val at: LngLat, val closed: Boolean, val name: String)

    private val towns = File("../../../packages/shared/src/fixtures/closed-areas.tsv").readLines().filter { it.isNotEmpty() }
        .map { it.split("\t") }.map { (lon, lat, state, name) -> Town(LngLat(lon.toDouble(), lat.toDouble()), state == "closed", name) }

    @Test
    fun `knows the towns in closed areas from those beside them`() {
        assertEquals(emptyList<String>(), towns.filter { inClosedArea(it.at, setOf("ge", "am")) != it.closed }.map { it.name })
        assertEquals(emptyList<String>(), towns.filter { inClosedArea(it.at, setOf("de", "tr")) }.map { it.name })
    }

    @Test
    fun `a stop in a closed area is outside the area with routes, once its country is served`() {
        val (closed, open) = towns.partition { it.closed }.let { (a, b) -> a.first().at to b.first { it.name == "Tbilisi" }.at }
        val served = BUILT_IN_REGION.copy(countries = setOf("ge"), bounds = BBox(39.9, 41.0, 46.8, 43.6))
        assertEquals(OutsideRegion(null), outsideRegion(listOf(open, closed), served))
        assertNull(outsideRegion(listOf(open), served))
        assertEquals(OutsideRegion("ge"), outsideRegion(listOf(open, closed), served.copy(countries = setOf("tr"))))
    }
}
