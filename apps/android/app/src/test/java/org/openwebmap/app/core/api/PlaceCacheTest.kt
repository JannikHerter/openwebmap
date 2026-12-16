package org.openwebmap.app.core.api

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

class PlaceCacheTest {
    private val first = "https://a.example"
    private val second = "https://b.example"
    private val http = FakeHttp().apply { serverUrl = first }
    private val charging = ChargingApi(http)
    private val fuel = FuelApi(http)
    private val parking = ParkingApi(http)
    private val places = PlacesApi(http) { "en" }
    private val area = BBox(6.9, 50.9, 7.0, 51.0)
    private val card = BBox(6.94, 50.93, 6.96, 50.95)
    private val cafe = Place("N1", "Café", LngLat(6.95, 50.94), category = "amenity=cafe")

    /** Use the gateway as each station's id so the result says which server answered. */
    private fun feeds(holdFirst: CompletableDeferred<Unit>? = null) {
        for ((path, field) in listOf("charging" to "locations", "fuel" to "stations", "parking" to "sites")) {
            http.on("/api/places/v1/$path") {
                if (it.server == first) holdFirst?.await()
                ok("""{"$field":[{"id":"${it.server}","lngLat":[6.95,50.94]}]}""")
            }
        }
        http.on("/api/places/v1/parking/typical") {
            if (it.server == first) {
                holdFirst?.await()
                HttpResponse(404, "")
            } else ok("""{"id":"rdw:1","week":${List(7) { List(24) { 40 } }}}""")
        }
    }

    private suspend fun checkFeeds(box: BBox) {
        assertEquals(http.serverUrl, charging.inBox(box).locations.single().id)
        assertEquals(http.serverUrl, fuel.inBox(box)!!.stations.single().id)
        assertEquals(http.serverUrl, parking.inBox(box).single().id)
    }

    @Test
    fun `a card reuses only its own gateway's list even under another base path`() = runTest {
        feeds()
        checkFeeds(area)
        checkFeeds(card)
        http.serverUrl = second
        checkFeeds(card)
        http.serverUrl = "$second/maps"
        checkFeeds(card)
        checkFeeds(card)
        assertEquals(listOf(first, second, "$second/maps").flatMap { url -> List(3) { url } }, http.requests.map { it.server })
    }

    @Test
    fun `the hourly parking history and cached 404 both expire on a switch`() = runTest {
        feeds()
        repeat(2) { assertNull(parking.typical("rdw:1")) }
        http.serverUrl = "$first/maps"
        repeat(2) { assertEquals(40, parking.typical("rdw:1")?.week?.first()?.first()) }
        http.serverUrl = first
        assertNull(parking.typical("rdw:1"))
        assertEquals(listOf(first, "$first/maps", first), http.requests.map { it.server })
    }

    @Test
    fun `both ratings and places without reviews are fetched again on a new gateway`() = runTest {
        val list = listOf(cafe, cafe.copy(id = "N2"))
        http.on("/api/places/v1/reviews/summary") {
            if (it.server == first) ok("""{"summaries":[{"count":3},null]}""")
            else ok("""{"summaries":[null,{"count":7}]}""")
        }
        assertEquals(mapOf("N1" to ReviewSummary(3)), places.reviewSummaries(list))
        http.serverUrl = second
        repeat(2) { assertEquals(mapOf("N2" to ReviewSummary(7)), places.reviewSummaries(list)) }
        assertEquals(listOf(first, second), http.requests.map { it.server })
    }

    @Test
    fun `late answers cannot replace results already cached for another gateway`() = runTest {
        val late = CompletableDeferred<Unit>()
        feeds(late)
        val oldFuel = async(start = CoroutineStart.UNDISPATCHED) { fuel.inBox(area) }
        val oldCharge = async(start = CoroutineStart.UNDISPATCHED) { runCatching { charging.inBox(area) } }
        val oldParks = async(start = CoroutineStart.UNDISPATCHED) { parking.inBox(area) }
        val oldTypical = async(start = CoroutineStart.UNDISPATCHED) { parking.typical("rdw:1") }

        http.serverUrl = second
        checkFeeds(card)
        assertEquals(40, parking.typical("rdw:1")?.week?.first()?.first())
        late.complete(Unit)
        assertNull(oldFuel.await())
        assertTrue(oldCharge.await().exceptionOrNull() is ApiException)
        assertTrue(oldParks.await().isEmpty())
        assertNull(oldTypical.await())
        checkFeeds(card)
        assertEquals(40, parking.typical("rdw:1")?.week?.first()?.first())
        assertEquals(8, http.requests.size)
    }

    @Test
    fun `a late summary cannot fill the new cache or send the next batch to another gateway`() = runTest {
        val late = CompletableDeferred<HttpResponse>()
        http.on("/api/places/v1/reviews/summary") {
            if (it.server == first) late.await() else ok("""{"summaries":[{"count":5}]}""")
        }
        val list = (1..51).map { cafe.copy(id = "N$it") }
        val old = async(start = CoroutineStart.UNDISPATCHED) { places.reviewSummaries(list) }
        http.serverUrl = second
        val expected = mapOf("N1" to ReviewSummary(5))
        assertEquals(expected, places.reviewSummaries(listOf(cafe)))
        late.complete(ok("""{"summaries":[{"count":1}]}"""))
        assertTrue(old.await().isEmpty())
        assertEquals(expected, places.reviewSummaries(listOf(cafe)))
        assertEquals(listOf(first, second), http.requests.map { it.server })
    }
}
