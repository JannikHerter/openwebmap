package org.openwebmap.app.core.text

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import java.util.Locale

/** Links the web app opens (`?place=lon,lat&name=…&osm=n123`, apps/web/src/lib/url.ts). */
class ShareTest {
    private val dom = Place(
        id = "W4532022",
        name = "Kölner Dom",
        lngLat = LngLat(6.958138, 50.9413035),
        address = "Domkloster 4, 50667 Köln",
        osmType = "way",
        osmId = 4532022,
    )
    private val pin = Place(id = "pin", name = "50.94130, 6.95814", lngLat = LngLat(6.958138, 50.9413035), isPin = true)
    private val systemLocale = Locale.getDefault()

    /** A German phone writes "6,958138": links must not. */
    @Before
    fun germanPhone() = Locale.setDefault(Locale.GERMANY)

    @After
    fun restore() = Locale.setDefault(systemLocale)

    @Test
    fun `links to a place with its position, name and OSM object`() {
        assertEquals(
            "https://maps.example.org/?place=6.958138,50.941304&name=K%C3%B6lner%20Dom&osm=w4532022",
            placeLink("https://maps.example.org", dom),
        )
        assertEquals(
            "https://maps.example.org/?place=6.958138,50.941304&name=K%C3%B6lner%20Dom&osm=n1",
            placeLink("https://maps.example.org", dom.copy(osmType = "node", osmId = 1)),
        )
        assertEquals(
            "https://maps.example.org/?place=6.958138,50.941304&name=K%C3%B6lner%20Dom&osm=r62578",
            placeLink("https://maps.example.org", dom.copy(osmType = "relation", osmId = 62578)),
        )
    }

    @Test
    fun `a rough saved pin stays approximate when the recipient opens its link`() {
        val cafe = Place(id = "pin:-8.485000,39.012000", name = "Café", lngLat = LngLat(-8.485, 39.012), address = "Approximate position")
        val text = placeShareText("https://maps.example.org", cafe)
        val link = "https://maps.example.org/?place=-8.485000,39.012000&name=Caf%C3%A9&approx=1"
        assertEquals(link, text.substringAfterLast('\n'))
        val received = placeLinkIn(text)!!.place
        assertEquals(cafe.copy(address = null, approximate = true), received)
        assertEquals(link, placeLink("https://maps.example.org", received))
    }

    @Test
    fun `links to a place from Overture Maps with its source and id`() {
        val praxis = pin.copy(
            id = "overture:1b7f0a4e-5c3d", name = "Praxis", isPin = false,
            tags = mapOf("overture:source" to "BrightQuery", "overture:id" to "1b7f0a4e-5c3d"),
        )
        assertEquals(
            "https://maps.example.org/?place=6.958138,50.941304&name=Praxis&ov=BrightQuery&ovid=1b7f0a4e-5c3d",
            placeLink("https://maps.example.org", praxis),
        )
    }

    @Test
    fun `links to a server with a path prefix or a trailing slash`() {
        assertEquals("http://localhost:8080/owm/?place=6.958138,50.941304", placeLink("http://localhost:8080/owm/", pin))
        assertEquals("https://maps.example.org/?place=6.958138,50.941304", placeLink("https://maps.example.org/", pin))
    }

    @Test
    fun `links to a dropped pin by its position only`() {
        assertEquals("https://maps.example.org/?place=6.958138,50.941304", placeLink("https://maps.example.org", pin))
    }

    @Test
    fun `escapes what a name can hold`() {
        val cafe = dom.copy(name = "Café & Bar \"Zum Dom\" #1 50%+", osmType = null, osmId = null)
        assertEquals(
            "https://maps.example.org/?place=6.958138,50.941304&name=Caf%C3%A9%20%26%20Bar%20%22Zum%20Dom%22%20%231%2050%25%2B",
            placeLink("https://maps.example.org", cafe),
        )
    }

    @Test
    fun `writes a western longitude and a southern latitude with their sign`() {
        val rio = Place(id = "x", name = "Rio", lngLat = LngLat(-43.1729, -22.9068))
        assertEquals("https://maps.example.org/?place=-43.172900,-22.906800&name=Rio", placeLink("https://maps.example.org", rio))
    }

    @Test
    fun `shares the name, the address and the link`() {
        assertEquals(
            "Kölner Dom\nDomkloster 4, 50667 Köln\nhttps://maps.example.org/?place=6.958138,50.941304&name=K%C3%B6lner%20Dom&osm=w4532022",
            placeShareText("https://maps.example.org", dom),
        )
        assertEquals(
            "Kölner Dom\nhttps://maps.example.org/?place=6.958138,50.941304&name=K%C3%B6lner%20Dom&osm=w4532022",
            placeShareText("https://maps.example.org", dom.copy(address = null)),
        )
    }

    @Test
    fun `shares a pin without the coordinates as its name`() {
        assertEquals("https://maps.example.org/?place=6.958138,50.941304", placeShareText("https://maps.example.org", pin))
        assertEquals(
            "Domkloster 4, 50667 Köln\nhttps://maps.example.org/?place=6.958138,50.941304",
            placeShareText("https://maps.example.org", pin.copy(address = "Domkloster 4, 50667 Köln")),
        )
    }

    @Test
    fun `shares a geo link when no server is set, latitude first`() {
        assertEquals("Kölner Dom\nDomkloster 4, 50667 Köln\ngeo:50.941304,6.958138", placeShareText("", dom))
        assertEquals("geo:50.941304,6.958138", placeShareText("", pin))
    }

    @Test
    fun `a pin shared without a server is read back as the same spot`() {
        val back = parseShared("", placeShareText("", pin)) as Incoming.Spot
        assertEquals(6.958138, back.lngLat.lon, 1e-6)
        assertEquals(50.941304, back.lngLat.lat, 1e-6)
    }
}
