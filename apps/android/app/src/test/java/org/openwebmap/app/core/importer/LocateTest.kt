package org.openwebmap.app.core.importer

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Geocoder
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceAddr
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.Request

/** A port of the web app's importer/locate.test.ts. */
class LocateTest {
    private val hint = LngLat(6.5, 50.5)

    /** A place so many metres north of the hint. */
    private fun at(
        metres: Int,
        name: String,
        category: String? = "amenity=cafe",
        tags: Map<String, String> = emptyMap(),
        address: String? = null,
        localName: String? = null,
        bbox: List<Double>? = null,
        addr: PlaceAddr? = null,
    ) = Place(
        id = "$name$metres$category", name = name, lngLat = LngLat(6.5, 50.5 + metres / 111_195.0), category = category, tags = tags,
        address = address, localName = localName, bbox = bbox, addr = addr,
    )

    private fun named(name: String, vararg found: Place) = placeNamed(name, hint, found.toList())
    private val famous = mapOf("wikidata" to "Q1")

    @Test
    fun `is found by name whatever the order, the accents and the town in it`() {
        val cafe = at(200, "Café Beispiel")
        assertEquals(cafe, named("Cafe Beispiel", at(10, "Beispielhaus"), cafe))
        assertEquals(cafe, named("Beispiel Café", cafe))
        assertNull(named("Beispiel", cafe))
        assertNull(named("Café Beispiel Zwei", cafe))
        val inTown = at(100, "Volksgarten", address = "50001 Beispielstadt, Germany")
        assertEquals(inTown, named("Volksgarten Beispielstadt", inTown))
        val translated = at(100, "Example Castle", localName = "Schloss Muster")
        assertEquals(translated, named("Schloss Muster", translated))
    }

    @Test
    fun `is far away only if it is a well-known one, or a town around the hint`() {
        assertNull(named("Tower", at(3400, "Tower")))
        val tower = at(3400, "Tower", tags = famous)
        assertEquals(tower, named("Tower", tower))
        assertNull(named("Tower", at(6000, "Tower", tags = famous)))
        val town = at(9000, "Beispielstadt", bbox = listOf(6.0, 50.0, 7.0, 51.0))
        assertEquals(town, named("Beispielstadt", town))
        assertNull(named("Muster", at(500, "Muster", tags = mapOf("brand" to "Muster"))))
    }

    @Test
    fun `isn't guessed among several branches`() {
        val baker = "Bäcker Muster"
        val near = at(50, baker)
        assertEquals(near, named(baker, at(700, baker), near))
        assertNull(named(baker, at(250, baker), at(700, baker)))
        // the hint can be kilometres off, so one further away may just as well be meant
        val branch = at(800, baker)
        val further = at(2500, baker)
        assertNull(named(baker, branch, further))
        assertEquals(branch, named(baker, branch))
        val known = at(900, baker, tags = famous)
        assertEquals(known, named(baker, known, further))
        assertNull(named("Central", at(600, "Central"), at(-700, "Central", "tourism=hotel")))
    }

    @Test
    fun `is the sight itself, not the stop, street or kiosk called after it`() {
        val park = at(500, "Volksgarten", "leisure=park")
        val stop = at(100, "Volksgarten", "highway=bus_stop")
        assertEquals(park, named("Volksgarten", at(90, "Volksgarten", "highway=residential"), stop, park, at(400, "Volksgarten", "shop=kiosk")))
        assertEquals(stop, named("Volksgarten", stop))
    }

    @Test
    fun `keeps a short title uncertain when a landmark outranks an exact namesake`() {
        val basilica = at(1200, "Basilica of the Holy Family", "amenity=place_of_worship", famous, localName = "Basílica de la Sagrada Família")
        val name = "Sagrada Família"
        val stop = at(1150, name, "railway=station", mapOf("wikidata" to "Q2"))
        val device = at(1151, name, "emergency=defibrillator", stop.tags)
        assertNull(named(name, basilica, stop, device))

        val museum = at(200, "Louvre Museum", "tourism=museum", famous)
        val taxi = at(50, "Louvre", "amenity=taxi")
        assertNull(named("Louvre", museum, taxi))
        assertEquals(taxi, named("Louvre", taxi, museum))
        assertEquals(taxi, named("Louvre", basilica, taxi))
    }

    @Test
    fun `isn't guessed between a quarter and what it is called after`() {
        val quarter = at(100, "Volksgarten", "place=quarter", famous)
        val stop = at(100, "Volksgarten", "highway=bus_stop")
        assertNull(named("Volksgarten", quarter))
        assertNull(named("Volksgarten", at(100, "Volksgarten", "boundary=statistical")))
        assertNull(named("Volksgarten", quarter, stop))
        val park = at(500, "Volksgarten", "leisure=park", famous)
        assertNull(named("Volksgarten", quarter, park))
    }

    @Test
    fun `finds a house only with its street, number and town`() {
        val addr = PlaceAddr("Musterstraße", "4", "50001", "Beispielstadt")
        val house = at(0, "Musterstraße 4", addr = addr)
        val elsewhere = at(9, "Musterstraße 4", addr = addr.copy(postcode = "9", city = "Wiener Ort"))
        val address = "Musterstraße 4, 50001 Beispielstadt, Germany"
        assertEquals(house, houseAt(address, listOf(elsewhere, house)))
        assertNull(houseAt("Musterstraße 40, 50001 Beispielstadt", listOf(house)))
        assertNull(houseAt("Musterstraße 4", listOf(house)))
        // two towns of one name: the postcode says which, and without one it isn't guessed
        val namesake = at(9000, "Musterstraße 4", addr = addr.copy(postcode = "60001"))
        assertNull(houseAt(address, listOf(namesake)))
        assertEquals(house, houseAt(address, listOf(namesake, house)))
        assertEquals(house, houseAt("Musterstraße 4, Beispielstadt", listOf(house)))
        assertNull(houseAt("Musterstraße 4, Beispielstadt", listOf(house, namesake)))
        val year = at(0, "8", addr = addr.copy(street = "Avenue du 8 Mai 1945"))
        assertEquals(year, houseAt("4 Avenue du 8 Mai 1945, Beispielstadt", listOf(year)))
    }

    // ---- looking up ----

    private fun rough(name: String, extra: Extra = Extra()) = ImportItem(name, hint, approximate = true, extra = extra)

    private fun answer(name: String, at: LngLat = hint, more: String = "") = HttpResponse(
        200,
        """{"features":[{"geometry":{"coordinates":[${at.lon},${at.lat}]},"properties":{"name":"$name","osm_type":"N","osm_id":1$more}}]}""",
    )

    private fun Request.asks() = query.first { it.first == "q" }.second

    private class Lookup(val asked: List<Request>, val result: List<ImportItem>, val error: Exception?)

    private suspend fun lookUp(items: List<ImportItem>, reply: (Request) -> HttpResponse): Lookup {
        val http = FakeHttp()
        http.on("/api/search/api") { reply(it) }
        val result = items.toMutableList()
        val error = try {
            Geocoder(http) { "en" }.locate(items) { i, item -> result[i] = item }
            null
        } catch (e: ApiException) {
            e
        }
        return Lookup(http.requests, result, error)
    }

    @Test
    fun `sends names, addresses and hints of places without a position, and nothing else`() = runTest {
        val items = listOf(
            ImportItem("Exact", hint),
            ImportItem("Only a name"),
            rough("Café Beispiel", Extra(note = "secret", lists = listOf("Private"))),
            rough("Café Beispiel", Extra(lists = listOf("Other"))),
        )
        assertEquals(listOf(false, false, true, true), items.map(::canLocate))
        val done = lookUp(items) { answer("Café Beispiel", LngLat(6.501, 50.5)) }
        assertEquals(listOf("Café Beispiel"), done.asked.map { it.asks() })
        assertFalse(done.asked[0].query.toString().contains(Regex("secret|Private")))
        assertEquals(listOf(null, null, "N1", "N1"), done.result.map { it.found?.id })
        assertEquals(listOf("Private", "Other"), done.result.drop(2).map { it.extra.lists.single() })
        assertFalse(done.result[2].approximate)
    }

    @Test
    fun `goes to the address when the index doesn't know the name`() = runTest {
        val address = "Musterstraße 4, 50001 Beispielstadt"
        val there = LngLat(6.6, 50.6)
        val shop = ImportItem("New shop", extra = Extra(address = address))
        val done = lookUp(listOf(shop)) {
            if (it.asks() == address) answer("", there, ""","street":"Musterstraße","housenumber":"4","postcode":"50001"""") else answer("Old shop", there)
        }
        assertEquals(listOf(shop.copy(lngLat = there)), done.result)
    }

    @Test
    fun `gives up when the search can't be reached, and keeps what it found`() = runTest {
        val items = List(40) { rough("Place $it") }
        val done = lookUp(items) { if (it.asks() == "Place 0") answer("Place 0") else HttpResponse(503, "") }
        assertNotNull(done.error)
        assertTrue(done.asked.size < 10)
        assertNotNull(done.result[0].found)
        assertEquals(items.drop(1), done.result.drop(1))
    }

    @Test
    fun `an imported place with a position is matched only with one at its spot`() = runTest {
        val http = FakeHttp()
        http.on("/api/search/api") { answer("Café Beispiel", LngLat(6.5001, 50.5)) }
        val geocoder = Geocoder(http) { "en" }
        val pin = Place(id = "pin:6.500000,50.500000", name = "Café Beispiel", lngLat = hint)
        assertTrue(isBareImport(pin))
        assertFalse(isBareImport(pin.copy(isPin = true)))
        assertEquals("N1", geocoder.indexed(pin)?.id)
        assertNull(geocoder.indexed(pin.copy(lngLat = LngLat(6.502, 50.5))))
    }
}
