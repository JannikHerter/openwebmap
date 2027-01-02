package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.MAX_SAVED
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedPlace

/** A port of the web app's place/sharedList.test.ts, plus a link the web app made. */
class SharedListTest {
    private val dom = SavedPlace(
        Place(
            id = "w4532022",
            name = "Kölner Dom",
            lngLat = LngLat(6.9581201, 50.9412784),
            address = "Domkloster 4, 50667 Köln",
            category = "amenity=place_of_worship",
            osmType = "way",
            osmId = 4532022,
        ),
        note = "Climb the tower\nbefore 10",
        list = "Köln",
    )
    private val pin = SavedPlace(Place(id = "pin:6.9,50.9", name = "Meeting point <3", lngLat = LngLat(6.9, 50.9)))
    private val home = SavedPlace(Place(id = "n7", name = "Home", lngLat = LngLat(6.95, 50.93)), label = PlaceLabel.HOME)

    private fun value(link: String) = link.substringAfter("#list=")

    @Test
    fun `round-trips through the link`() {
        val link = sharedListLink(SharedList("Köln", shareablePlaces(listOf(dom, pin.copy(place = pin.place.copy(approximate = true))), true)), "https://owm.test")
        assertTrue(link.startsWith("https://owm.test/#list="))
        val back = readSharedList(value(link))!!
        assertEquals("Köln", back.name)
        assertEquals(
            listOf(
                SavedPlace(
                    Place(
                        id = "W4532022",
                        name = "Kölner Dom",
                        lngLat = LngLat(6.95812, 50.94128),
                        address = "Domkloster 4, 50667 Köln",
                        category = "amenity=place_of_worship",
                        osmType = "way",
                        osmId = 4532022,
                    ),
                    note = "Climb the tower\nbefore 10",
                ),
                SavedPlace(Place(id = "pin:6.900000,50.900000", name = "Meeting point <3", lngLat = LngLat(6.9, 50.9), approximate = true)),
            ),
            back.places,
        )
    }

    @Test
    fun `keeps places from Overture Maps apart, with their source and id`() {
        // two practices of one house: the same coordinates
        fun practice(id: String, name: String) = SavedPlace(
            Place(
                id = "overture:$id", name = name, lngLat = LngLat(7.0612, 50.8853),
                tags = mapOf("overture:source" to "Foursquare", "overture:id" to id),
            ),
        )
        val json = encodeList(SharedList("Ärzte", listOf(practice("a1", "Zahnarzt"), practice("b2", "Hausarzt"))))
        assertEquals(listOf(practice("a1", "Zahnarzt"), practice("b2", "Hausarzt")), decodeList(json)?.places)
        // a source whose licence the build didn't check: a pin
        val made = decodeList("""{"v":1,"n":"x","p":[["X",7,50,"","","","","constructor/1"]]}""")!!.places.single().place
        assertEquals("pin:7.000000,50.000000", made.id)
        assertEquals(emptyMap<String, String>(), made.tags)
        // home stays out, also saved again as the place there
        val atHome = SavedPlace(practice("c3", "Praxis im Haus").place.copy(lngLat = home.place.lngLat))
        assertEquals(emptyList<SavedPlace>(), shareablePlaces(listOf(atHome), false, listOf(home, atHome)))
    }

    @Test
    fun `never shares home or work, also not a copy of them saved under another id`() {
        val homeAgain = SavedPlace(home.place.copy(id = "N7"), list = "Köln")
        assertEquals(listOf("Kölner Dom"), shareablePlaces(listOf(dom, homeAgain), false, listOf(home, dom, homeAgain)).map { it.place.name })
    }

    @Test
    fun `never shares home or work, and notes only when asked`() {
        assertEquals(listOf(SavedPlace(dom.place), pin), shareablePlaces(listOf(dom, home, pin), false))
        assertEquals("Climb the tower\nbefore 10", shareablePlaces(listOf(dom), true)[0].note)
    }

    @Test
    fun `stays short enough for a QR code for 50 places`() {
        val places = (0 until 50).map { i ->
            val id = 1_000_000_000L + i * 7919
            SavedPlace(
                Place(
                    id = "n$id",
                    name = "Brauhaus Nummer $i",
                    lngLat = LngLat(6.9 + i * 0.00137, 50.9 + i * 0.00091),
                    address = "Musterstraße ${i + 1}, 50667 Köln",
                    category = "amenity=restaurant",
                    osmType = "node",
                    osmId = id,
                ),
            )
        }
        // (web: MAX_QR_LENGTH in lib/transfer.ts)
        assertTrue(sharedListLink(SharedList("Brauhäuser", places), "https://owm.test").length < 1800)
    }

    @Test
    fun `leaves out what a place doesn't have`() {
        assertEquals("""{"v":1,"n":"x","p":[["Meeting point <3",6.9,50.9]]}""", encodeList(SharedList("x", listOf(pin))))
    }

    @Test
    fun `refuses broken, cut-off and crafted links`() {
        assertNull(readSharedList("not base64!"))
        assertNull(readSharedList("AAAAAAAAAAAAAAAA"))
        val link = sharedListLink(SharedList("Köln", listOf(dom, pin)), "https://owm.test")
        assertNull(readSharedList(value(link).dropLast(10)))
        assertNull(decodeList("""{"v":2,"n":"x","p":[["a",7,51]]}"""))
        assertNull(decodeList("""{"v":1,"n":"x","p":[]}"""))
        assertNull(decodeList("[1,2,3]"))
    }

    @Test
    fun `reads coordinates as the link's own 5 decimals, so ids and place keys agree`() {
        val list = decodeList("""{"v":1,"n":"x","p":[["a",6.0000049,50],["b",6.0000051,50],["c",6.0000001,50]]}""")!!
        assertEquals(listOf("pin:6.000000,50.000000", "pin:6.000010,50.000000"), list.places.map { it.place.id })
    }

    @Test
    fun `takes only valid places from a list made elsewhere`() {
        val list = decodeList(
            """{"v":1,"n":"  ${"a".repeat(100)}  ","p":[["far away",200,10],["no coordinates"],"not a row",""" +
                """["",7,51,"x123","<b>","  Some   street  "],["same",7,51],""" +
                """["Dom",6.958,50.941,"w4532022","amenity=place_of_worship"]]}""",
        )!!
        assertEquals(60, list.name.length)
        assertEquals(
            listOf(
                SavedPlace(Place(id = "pin:7.000000,51.000000", name = "51.00000, 7.00000", lngLat = LngLat(7.0, 51.0), address = "Some street")),
                SavedPlace(Place(id = "W4532022", name = "Dom", lngLat = LngLat(6.958, 50.941), category = "amenity=place_of_worship", osmType = "way", osmId = 4532022)),
            ),
            list.places,
        )
    }

    @Test
    fun `saves a copy into the user's list of that name, keeping places already saved`() {
        val saved = listOf(dom.copy(list = "Mine", note = "my note"))
        val shared = SharedList("Köln", listOf(dom.copy(note = "their note", list = null), pin))
        val copy = withSavedCopy(saved, shared, "Shared list")
        assertEquals(1, copy.added)
        assertEquals(0, copy.skipped)
        // (saved already: only on that list too)
        assertEquals(listOf(pin.copy(list = "Köln"), saved[0].copy(moreLists = listOf("Köln"))), copy.saved)
        assertEquals("Shared list", withSavedCopy(emptyList(), SharedList("", listOf(pin)), "Shared list").saved[0].list)
    }

    @Test
    fun `knows the places already saved, whatever form their ids have`() {
        // saved from search ("W…") and from a link ("w…"), a pin to 6 decimals
        val mine = listOf(
            dom.copy(place = dom.place.copy(id = "W4532022")),
            SavedPlace(dom.place.copy(id = "n42", lngLat = LngLat(7.0, 51.0), osmType = "node", osmId = 42)),
            SavedPlace(pin.place.copy(id = "pin:6.900001,50.900002", lngLat = LngLat(6.900001, 50.900002))),
        )
        val back = readSharedList(value(sharedListLink(SharedList("Köln", shareablePlaces(mine, false)), "https://owm.test")))!!
        assertEquals(0, withSavedCopy(mine, back, "x").added)
    }

    @Test
    fun `never drops the user's own places to make room for a copy`() {
        val full = (0 until MAX_SAVED - 1).map { i -> SavedPlace(Place(id = "n$i", name = "$i", lngLat = LngLat(7.0, 51.0))) }
        val copy = withSavedCopy(full, SharedList("x", listOf(dom, pin)), "y")
        assertEquals(MAX_SAVED, copy.saved.size)
        assertEquals(1, copy.added)
        assertEquals(1, copy.skipped)
    }

    @Test
    fun `reads a link the web app made`() {
        // apps/web/src/place/sharedList.ts's encodeList + linkOfJson: "Köln" with the Dom (a note) and a pin
        val web = "Nc5BCoJAFIDhqzze-iHj6JhKrXIXncBENF455MzIOCQRXasLdLHAaPmv_u-JdyxjQoslHj7v0SLhhGVd_4o9VM4gZVGh8liSElGRxjInXFKVSCElEnaGrQ6P3TR2Z27dpV2cnwc9IWHlzG10c2APKYESWbaB_2Y_atNDGBiCW9ifbM8X5xligQ3VeGQO2l5hctoG2CYrYgU0zesL"
        val back = readSharedList(web)!!
        assertEquals("Köln", back.name)
        assertEquals(listOf("W4532022", "pin:6.900000,50.900000"), back.places.map { it.place.id })
        assertEquals("Climb the tower\nbefore 10", back.places[0].note)
        assertEquals(LngLat(6.95812, 50.94128), back.places[0].place.lngLat)
    }

    @Test
    fun `finds the list in a link or a shared text`() {
        assertEquals("abcdefgh123", sharedListIn("Unsere Liste: https://maps.example.org/#list=abcdefgh123"))
        assertEquals("abcdefgh123", sharedListIn("http://localhost:8080/#map=12/50/6&list=abcdefgh123"))
        assertNull(sharedListIn("https://maps.example.org/?list=abcdefgh123"))
        // a transfer link is no list
        assertNull(sharedListIn("https://maps.example.org/#import=abcdefgh123"))
    }
}
