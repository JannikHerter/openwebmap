package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

/**
 * Ports apps/web/src/lib/incoming.test.ts; `google.navigation:` links (what Android Auto and
 * assistants send) are new on Android.
 */
class IncomingTest {
    private fun spot(lon: Double, lat: Double, name: String? = null) = Incoming.Spot(LngLat(lon, lat), name)

    // ---- geo: ----

    @Test
    fun `reads coordinates, labels and addresses of geo links`() {
        assertEquals(spot(4.8926, 52.3731), parseGeoUri("geo:52.3731,4.8926"))
        assertEquals(spot(4.8926, 52.3731), parseGeoUri("geo:52.3731,4.8926;u=35"))
        assertEquals(spot(4.8926, 52.3731, "Dam"), parseGeoUri("geo:0,0?q=52.3731,4.8926(Dam)"))
        assertEquals(Incoming.Query("Domkloster 4, Köln"), parseGeoUri("geo:0,0?q=Domkloster%204%2C%20K%C3%B6ln"))
        assertEquals(spot(6.95, 50.94, "Kölner Dom"), parseGeoUri("geo:50.94,6.95?q=K%C3%B6lner%20Dom"))
    }

    @Test
    fun `reads geo links as other apps write them`() {
        assertEquals(spot(4.8926, 52.3731), parseGeoUri("  GEO:52.3731,4.8926?z=17 "))
        assertEquals(Incoming.Query("Damrak 1 Amsterdam"), parseGeoUri("geo:0,0?q=Damrak+1+Amsterdam"))
        assertEquals(spot(4.8926, 52.3731), parseGeoUri("geo:0,0?q=52.3731,4.8926"))
        assertEquals(spot(4.8926, 52.3731, "Dam Square"), parseGeoUri("geo:0,0?q=52.3731%2C4.8926%28Dam%20Square%29"))
        // altitude after the coordinates
        assertEquals(spot(6.95, 50.94), parseGeoUri("geo:50.94,6.95,53"))
        // seeing a place is not asking for the way there
        assertNull((parseGeoUri("geo:52.3731,4.8926") as Incoming.Spot).navigation)
        assertNull((parseGeoUri("geo:0,0?q=Dom") as Incoming.Query).navigation)
    }

    @Test
    fun `refuses what isn't a place`() {
        assertNull(parseGeoUri("geo:0,0"))
        assertNull(parseGeoUri("geo:95,4"))
        assertNull(parseGeoUri("https://example.com"))
        assertNull(parseGeoUri("geo:"))
        assertNull(parseGeoUri("geo:52.37"))
        assertNull(parseGeoUri("geo:abc,def"))
        assertNull(parseGeoUri(""))
        // numbers as Java writes them are no coordinates (the web app's Number() refuses them too)
        assertNull(parseGeoUri("geo:52.37d,4.89f"))
        assertNull(parseGeoUri("geo:0x1p5,4.89"))
        assertNull(parseGeoUri("geo:NaN,4.89"))
    }

    // ---- google.navigation: ----

    @Test
    fun `a navigation link with coordinates is a spot to navigate to`() {
        assertEquals(
            Incoming.Spot(LngLat(4.89, 52.37), navigation = NavigationMode.DRIVE),
            parseNavigationUri("google.navigation:q=52.37,4.89"),
        )
        assertEquals(
            Incoming.Spot(LngLat(4.89, 52.37), navigation = NavigationMode.DRIVE),
            parseNavigationUri("google.navigation:q=52.37%2C4.89&mode=d"),
        )
        assertEquals(
            Incoming.Spot(LngLat(-0.1276, 51.5072), navigation = NavigationMode.DRIVE),
            parseNavigationUri("GOOGLE.NAVIGATION:q=51.5072,+-0.1276"),
        )
    }

    @Test
    fun `a navigation link with an address is a search to navigate to`() {
        assertEquals(
            Incoming.Query("Damrak 1 Amsterdam", NavigationMode.DRIVE),
            parseNavigationUri("google.navigation:q=Damrak+1+Amsterdam&mode=d"),
        )
        assertEquals(
            Incoming.Query("Kölner Dom", NavigationMode.WALK),
            parseNavigationUri("google.navigation:mode=w&q=K%C3%B6lner%20Dom"),
        )
        assertEquals(
            Incoming.Query("Dom", NavigationMode.DRIVE),
            parseNavigationUri("google.navigation://?q=Dom"),
        )
        assertEquals(Incoming.Query("Dom", NavigationMode.DRIVE), parseNavigationUri("google.navigation:q=Dom&mode=unknown"))
        assertEquals(Incoming.Query("Dom", NavigationMode.TWO_WHEELER), parseNavigationUri("google.navigation:q=Dom&mode=l"))
    }

    @Test
    fun `a navigation link with labelled coordinates keeps the label as the name`() {
        assertEquals(
            Incoming.Spot(LngLat(4.89, 52.37), "Dam", NavigationMode.DRIVE),
            parseNavigationUri("google.navigation:q=52.37,4.89(Dam)"),
        )
        assertEquals(
            Incoming.Spot(LngLat(4.89, 52.37), "Dam Square", NavigationMode.BIKE),
            parseNavigationUri("google.navigation:q=52.37%2C4.89%28Dam+Square%29&mode=b"),
        )
        assertEquals(
            Incoming.Spot(LngLat(4.89, 52.37), navigation = NavigationMode.DRIVE),
            parseNavigationUri("google.navigation:q=52.37,4.89()"),
        )
    }

    @Test
    fun `a navigation link without a destination is nothing`() {
        assertNull(parseNavigationUri("google.navigation:"))
        assertNull(parseNavigationUri("google.navigation:q="))
        assertNull(parseNavigationUri("google.navigation:q=+++"))
        assertNull(parseNavigationUri("google.navigation:mode=d"))
        assertNull(parseNavigationUri("geo:52.37,4.89"))
        assertNull(parseNavigationUri("https://www.google.com/maps/dir/?api=1&destination=52.37,4.89"))
        assertNull(parseNavigationUri(""))
    }

    @Test
    fun `a malformed navigation link is searched for as it is, not a crash`() {
        // a broken escape: the words as they came
        assertEquals(Incoming.Query("100%zz", NavigationMode.DRIVE), parseNavigationUri("google.navigation:q=100%zz"))
        // coordinates that are none are words
        assertEquals(Incoming.Query("95,200", NavigationMode.DRIVE), parseNavigationUri("google.navigation:q=95,200"))
        assertEquals(Incoming.Query("0,0", NavigationMode.DRIVE), parseNavigationUri("google.navigation:q=0,0"))
        // no novel in the search box
        assertEquals(200, (parseNavigationUri("google.navigation:q=" + "a".repeat(500)) as Incoming.Query).query.length)
    }

    // ---- links of other map apps ----

    @Test
    fun `finds the spot in other apps' links`() {
        assertEquals(
            LngLat(6.9582814, 50.9412784),
            coordinatesInLink("https://www.google.com/maps/place/K%C3%B6lner+Dom/@50.9412784,6.9582814,17z"),
        )
        // the place, not the middle of the view
        assertEquals(
            LngLat(6.9582814, 50.9412784),
            coordinatesInLink("https://www.google.com/maps/place/X/@50.1,6.1,17z/data=!3m1!4b1!4m6!3m5!3d50.9412784!4d6.9582814"),
        )
        assertEquals(LngLat(4.89, 52.37), coordinatesInLink("https://maps.google.com/?q=52.37,4.89"))
        assertEquals(LngLat(4.35, 50.85), coordinatesInLink("https://maps.apple.com/?ll=50.85,4.35&q=Grand-Place"))
        assertEquals(LngLat(2.1770239, 41.3826807), coordinatesInLink("https://maps.apple.com/place?q=Barcelona&ll=41.3826807%2C2.1770239"))
        assertEquals(LngLat(6.13, 49.61), coordinatesInLink("https://www.openstreetmap.org/?mlat=49.61&mlon=6.13#map=17/49.61/6.13"))
        assertEquals(LngLat(4.4025, 51.2194), coordinatesInLink("https://www.openstreetmap.org/#map=15/51.2194/4.4025"))
        assertEquals(LngLat(4.89, 52.37), coordinatesInLink("https://www.google.com/maps/dir/?api=1&destination=52.37%2C4.89"))
        assertEquals(LngLat(4.89, 52.37), coordinatesInLink("https://osmand.net/map?pin=52.37,4.89#15/52.37/4.89"))
    }

    @Test
    fun `opens an Apple Maps place at its explicit coordinate`() {
        val pin = "https://maps.apple.com/place?coordinate=50.884838,11.619764&name=Markierter%20Standort&map=explore"
        assertEquals(spot(11.619764, 50.884838), parseShared("", pin))
        val place = "https://maps.apple.com/place?map=hybrid&coordinate=54.671992%2C-1.881722&name=Hamsterley%20Forest"
        assertEquals(spot(-1.881722, 54.671992, "Trail ride"), parseShared("Trail ride", place))
    }

    @Test
    fun `doesn't mistake a view or another site's coordinate for an Apple Maps pin`() {
        for (link in listOf(
            "https://maps.apple.com/place?coordinate=91.0,4.0&center=50.0,4.0",
            "https://maps.apple.com/search?query=pizza&center=51.507984,-0.128015",
            "https://maps.apple.com/look-around?coordinate=51.507984,-0.128015",
            "https://example.org/place?coordinate=51.507984,-0.128015",
        )) {
            assertNull(link, coordinatesInLink(link))
        }
    }

    @Test
    fun `can't read short links or what is no link`() {
        assertNull(coordinatesInLink("https://maps.app.goo.gl/AbCdEf123"))
        assertNull(coordinatesInLink("not a link"))
        assertNull(coordinatesInLink("https://maps.google.com/?q=Kölner+Dom"))
        assertNull(coordinatesInLink("https://www.openstreetmap.org/?mlat=95&mlon=6.13"))
    }

    // ---- shared texts ----

    @Test
    fun `takes a full plus code from shared text, and searches for a short one`() {
        val museum = parseShared("", "Rijksmuseum\n9F469V5P+X3") as Incoming.Spot
        assertEquals("Rijksmuseum", museum.name)
        assertEquals(52.36, museum.lngLat.lat, 0.0005)
        assertEquals(4.8852, museum.lngLat.lon, 0.0005)
        assertEquals(null, (parseShared("", "9F4MG9WG+") as Incoming.Spot).name)
        assertEquals(Incoming.Query("F9VQ+93 Berlin, Germany"), parseShared("", "Curry 36\nF9VQ+93 Berlin, Germany"))
    }

    @Test
    fun `uses the link's coordinates and the shared name`() {
        assertEquals(
            spot(6.9583, 50.9413, "Kölner Dom"),
            parseShared("", "Kölner Dom\nDomkloster 4, 50667 Köln\nhttps://www.google.com/maps/@50.9413,6.9583,17z", ""),
        )
        // the title, when the sharing app gives one
        assertEquals(
            spot(6.9583, 50.9413, "Cathedral"),
            parseShared(" Cathedral ", "Kölner Dom\nhttps://www.google.com/maps/@50.9413,6.9583,17z"),
        )
        assertEquals(spot(4.89, 52.37), parseShared("", "", "https://maps.google.com/?q=52.37,4.89"))
    }

    @Test
    fun `searches for the name when the link is a short link`() {
        assertEquals(Incoming.Query("Kölner Dom"), parseShared("", "Kölner Dom\nhttps://maps.app.goo.gl/AbCdEf123", ""))
    }

    @Test
    fun `reads typed coordinates and geo links`() {
        assertEquals(spot(13.3777, 52.5163), parseShared("", "52.5163, 13.3777", ""))
        assertEquals(spot(13.25, 52.5), parseShared("", "Berlin\n52°30′N 13°15′E"))
        assertEquals(spot(13.3777, 52.5163, "Brandenburger Tor"), parseShared("Brandenburger Tor", "52.5163, 13.3777", ""))
        assertEquals(spot(6.13, 49.61), parseShared("", "geo:49.61,6.13", ""))
        assertEquals(spot(6.13, 49.61), parseShared("", "", "geo:49.61,6.13"))
        assertNull(parseShared("", "", ""))
        assertNull(parseShared("  ", " \n ", ""))
    }

    @Test
    fun `searches words but never sends an unreadable link to search`() {
        val short = "https://maps.app.goo.gl/AbC"
        assertEquals(Incoming.UnsupportedLink, parseShared("", "", short))
        assertEquals(Incoming.UnsupportedLink, parseShared(short, short))
        assertEquals(Incoming.Query("Dom Köln"), parseShared("", "Dom Köln", ""))
        assertEquals(Incoming.Query("Reiseziel"), parseShared("Reiseziel", "", ""))
    }

    private val directions = "https://www.google.com/maps/dir/?api=1"

    @Test
    fun `the shared Berlin walk keeps all three names in trip order`() {
        val link = "$directions&origin=Alexanderplatz%2C%20Berlin&destination=Berlin%20Zoo" +
            "&waypoints=Brandenburg%20Gate%2C%20Berlin&travelmode=walking"
        val trip = parseShared("Walk", "Berlin\n$link") as Incoming.SharedDirections
        assertEquals("pedestrian", trip.mode)
        assertEquals(mapOf(0 to "Alexanderplatz, Berlin", 1 to "Brandenburg Gate, Berlin", 2 to "Berlin Zoo"), trip.names)
    }

    @Test
    fun `the current location and coordinate stops need no search even with a coordinate destination`() {
        val trip = parseShared("", "$directions&waypoints=Zoo+Berlin%7C52.51%2C13.37&destination=52.52,13.41&travelmode=bicycling#private") as Incoming.SharedDirections
        assertEquals("bicycle", trip.mode)
        assertEquals(mapOf(1 to "Zoo Berlin"), trip.names)
        assertEquals(listOf(null, null, LngLat(13.37, 52.51), LngLat(13.41, 52.52)), trip.stops.map { it?.lngLat })
        for ((mode, expected) in listOf("transit" to "transit", "driving" to "auto")) {
            assertEquals(expected, (parseShared("", "$directions&destination=Berlin&travelmode=$mode") as Incoming.SharedDirections).mode)
        }
    }

    @Test
    fun `unusable directions do not search the URL or silently lose stops`() {
        for (fields in listOf(
            "origin=Berlin", "destination=Berlin&waypoints=A%7C%7CB", "destination=52.52,13.41&waypoints=91,10",
            "destination=Berlin&waypoints=A&travelmode=transit", "destination=Berlin&travelmode=unknown",
            "destination=Berlin&waypoints=" + (1..9).joinToString("|"), "destination=https%3A%2F%2Fexample.org",
        )) {
            assertEquals(fields, Incoming.UnsupportedLink, parseShared("", "$directions&$fields"))
        }
        // the browser's address of a trip: not a pin at the centre of its map
        val path = "https://www.google.de/maps/dir/Bonn/Berlin+Zoo/@52.51,13.37,14z/data=!3e2"
        assertEquals(Incoming.UnsupportedLink, parseShared("", path))
    }

    @Test
    fun `reads the web app's place links`() {
        val dom = placeLinkIn("Kölner Dom\nhttps://maps.example.org/?place=6.958000,50.941000&name=K%C3%B6lner%20Dom&osm=w4532022&cat=amenity=place_of_worship")!!.place
        assertEquals("w4532022", dom.id)
        assertEquals("Kölner Dom", dom.name)
        assertEquals(LngLat(6.958, 50.941), dom.lngLat)
        assertEquals("way", dom.osmType)
        assertEquals(4532022L, dom.osmId)
        assertEquals("amenity=place_of_worship", dom.category)
        assertEquals(false, dom.isPin)
        // a dropped pin: no name, no OSM object
        val pin = placeLinkIn("http://localhost:8080/?place=6.9,50.9")!!.place
        assertEquals("pin:6.9,50.9", pin.id)
        assertEquals(true, pin.isPin)
        assertEquals("50.90000, 6.90000", pin.name)
        // a category that isn't one is left out
        assertNull(placeLinkIn("https://x.org/?place=6.9,50.9&cat=%3Cb%3E")!!.place.category)
        // a place from Overture Maps keeps its source and id (words only)
        val praxis = placeLinkIn("https://x.org/?place=7.05,50.88&name=Praxis&ov=BrightQuery&ovid=1b7f0a4e-5c3d")!!.place
        assertEquals("overture:1b7f0a4e-5c3d", praxis.id)
        assertEquals(mapOf("overture:source" to "BrightQuery", "overture:id" to "1b7f0a4e-5c3d"), praxis.tags)
        assertEquals(emptyMap<String, String>(), placeLinkIn("https://x.org/?place=7.05,50.88&name=X&ov=%3Cb%3E")!!.place.tags)
        assertEquals("pin:7.05,50.88", placeLinkIn("https://x.org/?place=7.05,50.88&name=X&ov=meta&ovid=a%20b")!!.place.id)
        assertNull(placeLinkIn("https://x.org/?place=6.9,"))
        assertNull(placeLinkIn("https://x.org/?place=200,50"))
        assertNull(placeLinkIn("https://x.org/?dir=6.9,50.9;7,51"))
    }
}
