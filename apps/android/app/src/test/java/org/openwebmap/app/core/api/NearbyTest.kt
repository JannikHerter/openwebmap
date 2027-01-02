package org.openwebmap.app.core.api

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.Cuisine
import org.openwebmap.app.core.model.isOpenAt
import org.openwebmap.app.core.offline.SearchHttp
import org.openwebmap.app.core.offline.search.GeocoderAnswer
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import java.time.Instant

@OptIn(ExperimentalCoroutinesApi::class)
class NearbyTest {
    private val http = FakeHttp()
    private val geocoder = Geocoder(http) { "fr" }
    private val center = LngLat(7.0, 51.0)
    private val reverse = "/api/search/reverse"
    private val api = "/api/search/api"

    private fun place(id: Int, name: String = "Place $id", lat: Double = 51.0) =
        """{"geometry":{"coordinates":[7,$lat]},"properties":{"name":"$name","osm_id":$id,"osm_type":"N"}}"""

    private fun collection(vararg features: String, km: Double? = null) =
        """{"type":"FeatureCollection","features":[${features.joinToString(",")}],"radius_km":$km}"""

    @Test
    fun `name queries share three slots with the tag search and merge in vocabulary order inside its radius`() = runTest {
        val tags = CompletableDeferred<Unit>()
        val first = CompletableDeferred<Unit>()
        val others = CompletableDeferred<Unit>()
        http.on(reverse) {
            tags.await()
            ok(collection(place(1, "Trattoria Uno"), place(2, "Osteria Due"), place(3, "Pizzeria Tre"), place(4, "Pub"), km = 5.0))
        }
        http.on(api) { request ->
            val word = request.param("q")
            if (word == "pizzeria") first.await() else others.await()
            when (word) {
                "pizzeria" -> ok(collection(place(5, "Pizzeria Roma", 51.02), place(1, "Pizzeria Uno")))
                "trattoria" -> ok(collection(place(5, "Trattoria Roma", 51.02), place(6, "Trattoria Far", 51.05)))
                "osteria" -> HttpResponse(503, "")
                else -> ok(collection(place(7, "Ristorante", 51.01)))
            }
        }
        val list = async {
            geocoder.nearbyPlaces(listOf(Category.RESTAURANT), center, 1.0, Cuisine.ITALIAN, emptyList(), hasIndex = false, open = null)
        }
        runCurrent()
        assertEquals(1, http.to(reverse).size)
        assertEquals(2, http.to(api).size)
        tags.complete(Unit)
        runCurrent()
        assertEquals(3, http.to(api).size)
        others.complete(Unit)
        runCurrent()
        first.complete(Unit)
        val (found, feed) = list.await()
        assertNull(feed)
        assertEquals(listOf("Trattoria Uno", "Osteria Due", "Pizzeria Tre", "Ristorante", "Pizzeria Roma"), found.places.map { it.name })
        assertEquals(Cuisine.ITALIAN.names, http.to(api).map { it.param("q") })
        assertTrue(http.requests.all { it.param("lang") == "fr" })
    }

    @Test
    fun `after counting unique open places resume beyond the reported step and give feeds the final radius`() = runTest {
        http.on(reverse) { request ->
            if (request.param("radius") == "1.0") {
                assertEquals("5.0,25.0", request.param("radius_steps"))
                assertEquals("3", request.param("min_results"))
                ok(collection(place(1), place(2), place(2), place(3), km = 5.0))
            } else ok(collection(place(1), place(2), place(3), place(4)))
        }
        val (found, feed) = geocoder.nearbyPlaces(listOf(Category.PARKING), center, 1.0, null, emptyList(), hasIndex = false) { it.id != "N1" }
        assertEquals(listOf("1.0", "25.0"), http.requests.map { it.param("radius") })
        assertEquals(4, found.places.size)
        assertEquals(25.0, feed)
    }

    @Test
    fun `a full list of closed pharmacies also checks the next fifty at the reported radius`() = runTest {
        val sunday = Instant.parse("2026-12-13T11:00:00Z").toEpochMilli()
        val pharmacies = (1..101).map { id ->
            val hours = if (id == 51 || id == 101) "24/7" else "Mo-Sa 08:00-20:00"
            """{"geometry":{"coordinates":[7,${51.0 + id / 10000.0}]},"properties":{"name":"Pharmacy $id","osm_id":$id,"osm_type":"N","osm_key":"amenity","osm_value":"pharmacy","extra":{"opening_hours":"$hours"}}}"""
        }
        http.on(reverse) { request ->
            val limit = request.param("limit")!!.toInt()
            val places = if ("amenity:pharmacy" in request.params("osm_tag")) pharmacies.take(limit) else emptyList()
            ok(collection(*places.toTypedArray(), km = 5.0))
        }
        val (found, _) = geocoder.nearbyPlaces(listOf(Category.PHARMACY), center, 1.0, null, emptyList(), hasIndex = false) { it.isOpenAt(sunday) }
        assertEquals(listOf("Pharmacy 51"), found.places.filter { it.isOpenAt(sunday) }.map { it.name })
        assertEquals(listOf("1.0", "5.0", "5.0"), http.requests.map { it.param("radius") })
        assertEquals(listOf("50", "100", "50"), http.requests.map { it.param("limit") })
        assertTrue(http.requests.drop(1).all { it.param("radius_steps") == null })
    }

    @Test
    fun `a failed extra lookup keeps the open match and stops`() = runTest {
        http.on(reverse) { request ->
            if (request.param("limit") == "50") ok(collection(*(1..50).map { place(it) }.toTypedArray()))
            else HttpResponse(503, "")
        }
        val (found, _) = geocoder.nearbyPlaces(listOf(Category.PARKING), center, 1.0, null, emptyList(), hasIndex = false) { it.id == "N1" }
        assertTrue(found.places.any { it.id == "N1" })
        assertEquals(listOf("50", "100"), http.requests.map { it.param("limit") })
    }

    @Test
    fun `offline the phone only expands a full list with too few open places`() = runTest {
        val limits = mutableListOf<Int>()
        val phone = SearchHttp(
            http, engine = { _, query ->
                val limit = query.toMap().getValue("limit").toInt()
                limits += limit
                GeocoderAnswer(200, collection(*(1..limit).map { place(it) }.toTypedArray()))
            },
            hasIndex = { true }, offlineFirst = { true }, phoneContext = Dispatchers.Unconfined,
        )
        val client = Geocoder(phone, phone::answersOnPhone, http) { "de" }
        suspend fun parking(open: (String) -> Boolean) =
            client.nearbyPlaces(listOf(Category.PARKING), center, 1.0, null, emptyList(), hasIndex = true) { open(it.id) }
        parking { it in listOf("N1", "N2", "N3") }
        assertEquals(listOf(50), limits)
        val (found, feed) = parking { it == "N51" }
        assertEquals(listOf(50, 50, 100), limits)
        assertTrue(found.places.any { it.id == "N51" })
        assertTrue(found.fromPhone)
        assertNull(feed)
        assertTrue(http.requests.isEmpty())
    }

    @Test
    fun `an older server answers just the requested radius and split tag searches always step together`() = runTest {
        http.on(reverse) { ok("""{"features":[]}""") }
        geocoder.nearbyPlaces(listOf(Category.PHARMACY), center, 3.0, null, emptyList(), hasIndex = false, open = null)
        assertEquals(listOf("3.0", "15.0", "25.0"), http.requests.map { it.param("radius") })
        assertEquals(listOf("15.0,25.0", null, null), http.requests.map { it.param("radius_steps") })

        http.requests.clear()
        val categories = listOf(Category.SIGHTS, Category.HOTEL, Category.RESTAURANT)
        http.on(reverse) { ok(collection(place(1), place(2), km = 25.0)) }
        geocoder.nearbyPlaces(categories, center, 1.0, null, emptyList(), hasIndex = false, open = null)
        assertEquals(listOf("1.0", "1.0", "5.0", "5.0", "25.0", "25.0"), http.requests.map { it.param("radius") })
        assertTrue(http.requests.all { it.param("radius_steps") == null && it.param("min_results") == null })
    }

    private val local = mutableListOf<String>()
    private val search = SearchHttp(
        http, engine = { path, _ ->
            local += path
            GeocoderAnswer(200, collection(place(1, "Pizzeria Roma")))
        },
        hasIndex = { true }, offlineFirst = { false }, phoneContext = Dispatchers.Unconfined,
    )
    private val indexed = Geocoder(search, search::answersOnPhone, http) { "de" }

    @Test
    fun `a Photon refusal retries the same radius once without starting the offline minute`() = runTest {
        http.on(reverse) { request ->
            if (request.param("radius_steps") != null) HttpResponse(400, "unknown parameter") else ok(collection())
        }
        val (found, feed) = indexed.nearbyPlaces(listOf(Category.CHARGING), center, 1.0, null, emptyList(), hasIndex = true, open = null)
        assertEquals(listOf("1.0", "1.0", "5.0", "25.0"), http.requests.map { it.param("radius") })
        assertEquals(http.requests.first().query.filterNot { it.first in setOf("radius_steps", "min_results") }, http.requests[1].query)
        assertFalse(found.fromPhone)
        assertEquals(25.0, feed)
        assertTrue(local.isEmpty())
        assertFalse(search.answersOnPhone())
    }

    @Test
    fun `when a wider search falls back the phone still answers every name`() = runTest {
        val wider = CompletableDeferred<HttpResponse>()
        http.on(reverse) { request ->
            if (request.param("radius") == "1.0") ok(collection()) else wider.await()
        }
        val list = async {
            indexed.nearbyPlaces(listOf(Category.RESTAURANT), center, 1.0, Cuisine.ITALIAN, emptyList(), hasIndex = true, open = null)
        }
        runCurrent()
        assertEquals(listOf("1.0", "5.0"), http.requests.map { it.param("radius") })
        wider.complete(HttpResponse(503, ""))
        val (found, _) = list.await()
        assertEquals(listOf("/reverse", "/reverse", "/api", "/api", "/api", "/api"), local)
        assertTrue(search.answersOnPhone())
        assertTrue(found.fromPhone)
        assertEquals("Pizzeria Roma", found.places.single().name)
    }
}
