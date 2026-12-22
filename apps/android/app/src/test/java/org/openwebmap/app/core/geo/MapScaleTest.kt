package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.text.DistanceUnits.KILOMETRES
import org.openwebmap.app.core.text.DistanceUnits.MILES

class MapScaleTest {
    // At a fixed zoom, a horizontal Web Mercator span covers the same longitude at every
    // latitude. Zooming in one level halves that longitude.
    private fun span(latitude: Double, zoom: Int) =
        distanceM(LngLat(0.0, latitude), LngLat(360.0 * 96 / (512 shl zoom), latitude))

    @Test
    fun `a pan north and a closer zoom both shorten the represented distance`() {
        assertEquals("100 m", mapScale(span(0.0, 16), KILOMETRES)!!.label)
        val munich = mapScale(span(48.137, 16), KILOMETRES)!!
        assertEquals("50 m", munich.label)
        // About 76.4 m across the full span in Munich.
        assertEquals(50 / 76.4, munich.fraction.toDouble(), 0.002)
        assertEquals("20 m", mapScale(span(48.137, 17), KILOMETRES)!!.label)
    }

    @Test
    fun `miles start with feet and draw their own round distance`() {
        val munich = mapScale(span(48.137, 16), MILES)!!
        assertEquals("200 ft", munich.label)
        assertEquals(60.96 / 76.4, munich.fraction.toDouble(), 0.002)
        assertEquals("100 ft", mapScale(span(48.137, 17), MILES)!!.label)
    }

    @Test
    fun `each choice of units switches to its long unit at its own distance`() {
        val city = span(48.137, 12)
        assertEquals("1 km", mapScale(city, KILOMETRES)!!.label)
        assertEquals("2000 ft", mapScale(city, MILES)!!.label)
        assertEquals("1 mi", mapScale(span(48.137, 11), MILES)!!.label)
    }
}
