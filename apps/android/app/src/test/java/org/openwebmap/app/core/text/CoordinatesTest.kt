package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

/** Ports apps/web/src/search/coords.test.ts. */
class CoordinatesTest {
    @Test
    fun `reads decimal coordinates, latitude first`() {
        // copied from another app without a space after the comma
        assertEquals(LngLat(13.3777, 52.5163), parseCoordinates("52.5163,13.3777"))
        assertEquals(LngLat(151.2153, -33.8568), parseCoordinates("-33.8568,151.2153"))
        assertEquals(LngLat(13.3777, 52.5163), parseCoordinates("52.5163, 13.3777"))
        assertEquals(LngLat(13.3777, 52.5163), parseCoordinates("52,5163 13,3777"))
        assertEquals(LngLat(151.21, -33.86), parseCoordinates(" -33.86;151.21 "))
        assertEquals(LngLat(13.3777, 52.5163), parseCoordinates("52,5163, 13,3777"))
        assertEquals(LngLat(-0.1276, 51.5072), parseCoordinates("51.5072 -0.1276"))
    }

    @Test
    fun `reads the whole decimal degree before a compass letter`() {
        assertEquals(LngLat(6.958, 50.941), parseCoordinates("50.941000°N 6.958000°E"))
        assertEquals(LngLat(4.897, 52.378), parseCoordinates("Amsterdam: 52.378000°\u00a0N, 4.897000° E"))
        assertEquals(LngLat(-43.1722, -22.9083), parseCoordinates("43,1722°w; 22,9083°s"))
    }

    @Test
    fun `does not mistake the tail of an invalid degree for a coordinate`() {
        assertNull(parseCoordinates("91.000°N 6.000°E"))
        assertNull(parseCoordinates("50.000°N 181.000°E"))
        assertNull(parseCoordinates("1050.000°N 6°E"))
        assertNull(parseCoordinates("50.5°30′N 6°E"))
        assertNull(parseCoordinates("50.1°N 6.2°S"))
    }

    @Test
    fun `reads degrees, minutes and seconds`() {
        assertEquals(LngLat(13.25, 52.5), parseCoordinates("52°30′ North, 13°15′ East"))
        val p = parseCoordinates("""52°30'59"N 13°22'40"E""")!!
        assertEquals(13.3778, p.lon, 0.0005)
        assertEquals(52.5164, p.lat, 0.0005)
        // typographic marks, longitude first, west and south
        val rio = parseCoordinates("43°10′20″W, 22°54′30″S")!!
        assertEquals(-43.1722, rio.lon, 0.0005)
        assertEquals(-22.9083, rio.lat, 0.0005)
        // "O" for Ost / oost, in lower case, degrees and minutes only
        val koeln = parseCoordinates("50°56'n 6°57'o")!!
        assertEquals(6.95, koeln.lon, 0.0005)
        assertEquals(50.9333, koeln.lat, 0.0005)
    }

    @Test
    fun `leaves other searches alone`() {
        assertNull(parseCoordinates("Hauptstraße 12"))
        // both need decimals: more likely a house number search
        assertNull(parseCoordinates("12 34"))
        assertNull(parseCoordinates("12.5 34"))
        assertNull(parseCoordinates("95.0, 13.0"))
        assertNull(parseCoordinates("52.5, 190.0"))
        assertNull(parseCoordinates("52.5163, 13.3777 Berlin"))
        assertNull(parseCoordinates(""))
        // two latitudes
        assertNull(parseCoordinates("""52°30'59"N 13°22'40"N"""))
    }

    @Test
    fun `reads hemisphere-first coordinates with decimal minutes`() {
        val p = parseCoordinates("N 50° 56.4 E 6° 57.5")!!
        assertEquals(50.94, p.lat, 0.0005)
        assertEquals(6.9583, p.lon, 0.0005)
        val geocache = parseCoordinates("N50 56.400 E006 57.500")
        assertNotNull(geocache)
        assertEquals(50.94, geocache!!.lat, 0.0005)
        assertEquals(6.9583, geocache.lon, 0.0005)
        val south = parseCoordinates("S 33° 51.6' W 70° 30.0'")!!
        assertEquals(-33.86, south.lat, 0.0005)
        assertEquals(-70.5, south.lon, 0.0005)
        assertNull(parseCoordinates("N 50 Straße"))
        // 60 minutes and more are no minutes
        assertNull(parseCoordinates("N 50° 60.0 E 6° 57.5"))
    }
}
