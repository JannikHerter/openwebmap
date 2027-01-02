package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test
import org.openwebmap.app.testing.fixtureJson
import org.openwebmap.app.testing.text
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

/** Ports packages/shared/src/polyline.test.ts and the polyline test of routeDetails.test.ts. */
class PolylineTest {
    @Test
    fun `round-trips coordinates at the given precision`() {
        val line = listOf(LngLat(4.9044, 52.3785), LngLat(4.9042, 52.3786), LngLat(-0.1276, 51.5072))
        assertEquals(line, decodePolyline(encodePolyline(line, 4), 4))
    }

    @Test
    fun `encodes Google's example`() {
        assertEquals("_p~iF~ps|U", encodePolyline(listOf(LngLat(-120.2, 38.5)), 5))
        assertEquals(
            "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
            encodePolyline(listOf(LngLat(-120.2, 38.5), LngLat(-120.95, 40.7), LngLat(-126.453, 43.252)), 5),
        )
    }

    @Test
    fun `round-trips Valhalla's six decimals, also west of Greenwich`() {
        val line = listOf(LngLat(6.958312, 50.941278), LngLat(6.794321, 51.219912), LngLat(-0.127758, 51.507351))
        // what the web app's encodePolyline gives with precision 6
        assertEquals("{ted`BomugLse_Plh_I}kpP|tneL", encodePolyline(line, 6))
        assertEquals(line, decodePolyline(encodePolyline(line, 6), 6))
    }

    @Test
    fun `decodes a route shape as Valhalla sent it`() {
        val shape = fixtureJson("route/koeln-car.json")["trip"]!!.jsonObject["legs"]!!.jsonArray[0].jsonObject["shape"].text!!
        val line = decodePolyline(shape, 6)
        assertEquals(273, line.size)
        assertEquals(line.take(2), decodePolyline(shape, 6, limit = 2))
        assertEquals(line, decodePolyline(shape, 6, limit = 300))
        assertEquals(emptyList<LngLat>(), decodePolyline(shape, 6, limit = 0))
        // Köln-Ehrenfeld to the trade fair in Deutz
        assertEquals(LngLat(6.918302, 50.951226), line.first())
        assertEquals(LngLat(6.980496, 50.942301), line.last())
        assertEquals(shape, encodePolyline(line, 6))
    }

    @Test
    fun `decodes nothing from an empty string`() {
        assertEquals(emptyList<LngLat>(), decodePolyline("", 6))
        assertEquals("", encodePolyline(emptyList(), 6))
    }

    @Test
    fun `drops the half pair of a string cut off between latitude and longitude`() {
        val whole = encodePolyline(listOf(LngLat(6.95, 50.94), LngLat(6.96, 50.95)), 5)
        // the second latitude is there, its longitude (three characters for 0.01°) is not
        val cut = whole.dropLast(3)
        assertEquals(listOf(LngLat(6.95, 50.94)), decodePolyline(cut, 5))
    }

    @Test
    fun `drops points on a straight line and keeps corners`() {
        val line = List(50) { LngLat(6 + it * 0.001, 51.0) } + List(50) { LngLat(6.049, 51 + (it + 1) * 0.001) }
        assertEquals(
            listOf(LngLat(6.0, 51.0), LngLat(6.049, 51.0), LngLat(6.049, 51.05)),
            simplifyLine(line, 5.0),
        )
    }

    @Test
    fun `keeps a bend that is further out than the tolerance`() {
        // 0.0003° of latitude is 33 m
        val line = listOf(LngLat(6.0, 51.0), LngLat(6.005, 51.0003), LngLat(6.01, 51.0))
        assertEquals(line, simplifyLine(line, 20.0))
        assertEquals(listOf(line.first(), line.last()), simplifyLine(line, 50.0))
    }

    @Test
    fun `leaves a line of two points as it is`() {
        val line = listOf(LngLat(6.0, 51.0), LngLat(6.1, 51.0))
        assertSame(line, simplifyLine(line, 20.0))
    }
}
