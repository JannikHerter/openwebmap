package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

class CarChargersTest {
    private val start = LngLat(7.0, 50.0)
    private val line = listOf(start, LngLat(7.0, 50.01))
    private val tags = Category.CHARGING.osmTags
    private val http = FakeHttp()
    private val geocoder = Geocoder(http) { "de" }

    init {
        val stations = listOf(
            "Cycle rack" to """"bicycle":"yes"""",
            "Lockers" to """"motorcar":"no"""",
            "Shared" to """"bicycle":"yes","motorcar":"yes"""",
            "Mixed plugs" to """"bicycle":"yes","socket:type2":"2"""",
            "Public" to """"capacity":"4"""",
        ).mapIndexed { i, (name, extra) ->
            """{"geometry":{"coordinates":[7.0,50.00${i + 1}]},"properties":{"name":"$name","osm_key":"amenity","osm_value":"charging_station","extra":{$extra}}}"""
        }
        http.on("/api/search/reverse") { request ->
            val rows = stations.take(request.param("limit")!!.toInt())
            ok("""{"features":[${rows.joinToString()}]}""")
        }
    }

    @Test
    fun `bike chargers do not fill the car host's two rows, mixed stations stay`() = runTest {
        val places = geocoder.nearby(start, tags, limit = 2, carChargersOnly = true)
        assertEquals(listOf("Shared", "Mixed plugs"), places.map { it.name })
    }

    @Test
    fun `the car skips bike chargers along the route, the phone keeps them`() = runTest {
        val car = searchAlongRoute(geocoder, line, AlongQuery(tags), aheadOfM = 0.0, carChargersOnly = true).places
        assertEquals(listOf("Shared", "Mixed plugs", "Public"), car.map { it.place.name })
        assertEquals(5, searchAlongRoute(geocoder, line, AlongQuery(tags)).places.size)
    }
}
