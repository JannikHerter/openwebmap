package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

class SharingTest {
    private val at = LngLat(8.0, 50.0)

    @Test
    fun `only rental cards ask, passing the OSM identity`() {
        val place = Place("42", "Market", at, tags = mapOf("operator" to "A & B", "ref" to "3"))
        assertNull(sharingStation(place))
        val q = sharingStation(place.copy(category = "amenity=car_sharing"))!!.toMap()
        assertEquals("car", q["card"])
        assertEquals("A & B", q["operator"])
        assertEquals("3", q["ref"])
        assertEquals("bike", sharingStation(place.copy(category = "amenity=bicycle_rental"))!!.toMap()["card"])
    }

    @Test
    fun `near views ask for the provider's zones, zero and absent counts stay distinct`() = runTest {
        assertNull(sharingView(at, 13.9, "w"))
        val http = FakeHttp()
        val path = "/api/transit/v1/sharing"
        http.on(path) {
            ok("""{"providers":[{"id":"w","name":"Wheel hire","credit":{"name":"Town","licence":"CC BY 4.0"}}],
                "points":[{"lat":50,"lon":8,"kind":"bike","provider":"w","station":"Market","available":0}],
                "zones":[[8,50,8.001,50.001,"park"]]}""")
        }
        val map = sharingMap(http, sharingView(at, 16.0, "w")!!)
        val q = http.to(path).single().query.toMap()
        assertEquals("1", q["credits"])
        assertEquals("w", q["provider"])
        assertEquals("400", q["radius"])
        assertEquals("CC BY 4.0", map.providers.single().credit.licence)
        assertEquals(0, map.points.single().available)
        assertNull(map.points.single().docks)
        assertEquals("park", map.zones.single().rule)
    }
}
