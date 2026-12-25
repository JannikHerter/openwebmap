package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedPlace

/** A port of the web app's lib/exchange.test.ts, plus what the user adds (note, list, label). */
class ExchangeTest {
    private val places = listOf(
        SavedPlace(
            Place(
                id = "w123",
                name = "Brauhaus Früh am Dom",
                lngLat = LngLat(6.9578, 50.9405),
                address = "Am Hof 12-18, 50667 Köln",
                category = "amenity=restaurant",
                osmType = "way",
                osmId = 123,
            ),
        ),
        SavedPlace(Place(id = "pin:4.900300,52.379100", name = "Bar \"<Tom & Jerry>\"", lngLat = LngLat(4.9003, 52.3791))),
    )

    @Test
    fun `round-trips through GeoJSON, keeping OSM ids`() {
        assertEquals(places, parsePlaces(toGeoJSON(places)))
    }

    @Test
    fun `round-trips a place from Overture Maps through GeoJSON, with its source and id`() {
        val practice = listOf(
            SavedPlace(
                Place(
                    id = "overture:a1", name = "Zahnarzt", lngLat = LngLat(7.0612, 50.8853),
                    tags = mapOf("overture:source" to "Foursquare", "overture:id" to "a1"),
                ),
            ),
        )
        assertTrue(toGeoJSON(practice).contains("\"overture\": \"Foursquare/a1\""))
        assertEquals(practice, parsePlaces(toGeoJSON(practice)))
    }

    @Test
    fun `keeps the note, the list and home or work in GeoJSON`() {
        val mine = listOf(places[0].copy(note = "Tower", list = "Trip 2027", label = PlaceLabel.HOME))
        assertEquals(mine, parsePlaces(toGeoJSON(mine)))
        assertTrue(toGeoJSON(mine).contains("\"label\": \"home\""))
    }

    @Test
    fun `round-trips names and coordinates through GPX (escaping markup)`() {
        val gpx = toGPX(places)
        assertTrue(gpx.contains("&lt;Tom &amp; Jerry&gt;"))
        val back = parsePlaces(gpx)
        assertEquals(places.map { it.place.name }, back.map { it.place.name })
        assertEquals(6.9578, back[0].place.lngLat.lon, 1e-6)
        assertEquals("Am Hof 12-18, 50667 Köln", back[0].place.address)
    }

    @Test
    fun `reads KML placemarks from other apps and skips non-points`() {
        val kml = """<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>
      <Placemark><name><![CDATA[Café Reichard]]></name><Point><coordinates>6.9567,50.9409,0</coordinates></Point></Placemark>
      <Placemark><name>Track</name><LineString><coordinates>1,2 3,4</coordinates></LineString></Placemark>
    </Document></kml>"""
        val result = parsePlaces(kml)
        assertEquals(1, result.size)
        assertEquals("Café Reichard", result[0].place.name)
        assertEquals(LngLat(6.9567, 50.9409), result[0].place.lngLat)
    }

    @Test
    fun `ignores invalid coordinates and garbage`() {
        assertEquals(emptyList<SavedPlace>(), parsePlaces("<gpx><wpt lat=\"999\" lon=\"1\"><name>x</name></wpt></gpx>"))
        assertEquals(emptyList<SavedPlace>(), parsePlaces("not a file"))
        assertEquals(emptyList<SavedPlace>(), parsePlaces("{broken"))
    }

    @Test
    fun `merges without duplicates`() {
        assertEquals(listOf("w123", "pin:4.900300,52.379100"), mergePlaces(listOf(places[0]), places).saved.map { it.place.id })
        // saved from the search, whose ids are in capitals
        val found = places[0].copy(place = places[0].place.copy(id = "W123"))
        assertEquals(listOf(found, places[1]), mergePlaces(listOf(found), places).saved)
    }

    @Test
    fun `offers only the places an import would change something of`() {
        val listed = places[0].copy(list = "Trip")
        assertEquals(listOf(places[1]), newPlaces(listOf(places[0]), places))
        assertEquals(listOf(listed), newPlaces(places, listOf(listed, places[1])))
        assertEquals(emptyList<SavedPlace>(), newPlaces(listOf(listed), listOf(listed, places[0])))
    }

    @Test
    fun `an imported home does not replace the saved one`() {
        val home = places[0].copy(label = PlaceLabel.HOME)
        val other = places[1].copy(label = PlaceLabel.HOME)
        assertEquals(listOf(home, places[1]), mergePlaces(listOf(home), listOf(other)).saved)
    }

    @Test
    fun `writes the track and the stops of a route`() {
        val gpx = toGPXRoute("Köln → Bonn", listOf(LngLat(6.96, 50.94), LngLat(7.1, 50.74)), listOf("Köln" to LngLat(6.96, 50.94)))
        assertTrue(gpx.contains("<trkpt lat=\"50.740000\" lon=\"7.100000\"/>"))
        assertTrue(gpx.contains("<name>Köln → Bonn</name>"))
        assertEquals(listOf("Köln"), parsePlaces(gpx).map { it.place.name })
        assertEquals(listOf(LngLat(6.96, 50.94), LngLat(7.1, 50.74)), parseTrack(gpx))
    }

    @Test
    fun `reads a route when the file has no track`() {
        val gpx = """<gpx><rte><rtept lat="50.1" lon="6.1"/><rtept lat='50.2' lon='6.2'></rtept></rte></gpx>"""
        assertEquals(listOf(LngLat(6.1, 50.1), LngLat(6.2, 50.2)), parseTrack(gpx))
    }

    @Test
    fun `reads plain decimals only, not Kotlin's suffixes or hex`() {
        // Kotlin reads "50.1d" and "0x1p5" as numbers; a file's coordinates are decimals
        val gpx = """<gpx><trk><trkseg><trkpt lat="50.1d" lon="6.1"/><trkpt lat="0x1p5" lon="6.2"/>""" +
            """<trkpt lat=" 50.3 " lon="6.3"/><trkpt lat="5.04e1" lon="6.4"/></trkseg></trk></gpx>"""
        assertEquals(listOf(LngLat(6.3, 50.3), LngLat(6.4, 50.4)), parseTrack(gpx))
        assertEquals(emptyList<String>(), parsePlaces("""<gpx><wpt lat="50.1f" lon="6.1"><name>A</name></wpt></gpx>""").map { it.place.name })
    }
}
