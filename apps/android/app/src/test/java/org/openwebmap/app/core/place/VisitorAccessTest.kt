package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

class VisitorAccessTest {
    private val castle = Place("R1252853", "Schloss Vaduz", LngLat(9.5245157, 47.1395686), category = "historic=castle")

    @Test
    fun `Vaduz Castle is private by its own OpenStreetMap tags, unknown without the access tag`() {
        // openstreetmap.org/relation/1252853: the tags import-geocoder.sh keeps
        val tags = mapOf(
            "image" to "https://photos.app.goo.gl/hZ2CaeWS6WeJoHq77",
            "wikidata" to "Q694782",
            "wikipedia" to "de:Schloss Vaduz",
        )
        assertEquals(VisitorAccess.PRIVATE, visitorAccess(castle.copy(tags = tags + ("access" to "private"))))
        assertNull(visitorAccess(castle.copy(tags = tags)))
    }

    @Test
    fun `only explicit restrictions on the selected sight and applicable to walkers`() {
        val privateSite = castle.copy(tags = mapOf("access" to "private"))
        assertEquals(VisitorAccess.PRIVATE, visitorAccess(privateSite))
        assertEquals(VisitorAccess.NO_PUBLIC_ACCESS, visitorAccess(castle.copy(category = "leisure=garden", tags = mapOf("access" to "no"))))
        assertNull(visitorAccess(privateSite.copy(category = "highway=service")))
        assertNull(visitorAccess(privateSite.copy(isPin = true)))
        for (exception in listOf("foot" to "yes", "access:conditional" to "yes @ (Su)", "foot:conditional" to "yes @ (Sa)")) {
            assertNull(visitorAccess(privateSite.copy(tags = privateSite.tags + exception)))
        }
    }

    @Test
    fun `who may park or charge - the cars' access, customers included`() {
        fun access(value: String, vararg more: Pair<String, String>, category: String = "amenity=parking") =
            visitorAccess(castle.copy(category = category, tags = mapOf("access" to value, *more)))
        assertEquals(VisitorAccess.PRIVATE, access("private"))
        assertEquals(VisitorAccess.PRIVATE, access("permit"))
        assertEquals(VisitorAccess.NO_PUBLIC_ACCESS, access("no"))
        assertEquals(VisitorAccess.CUSTOMERS, access("customers"))
        assertNull(access("yes"))
        // people may walk through; cars may use a place closed to others
        assertEquals(VisitorAccess.PRIVATE, access("private", "foot" to "yes"))
        assertNull(access("no", "motorcar" to "yes"))
        assertNull(access("customers", "access:conditional" to "yes @ (18:00-06:00)"))
        assertEquals(VisitorAccess.CUSTOMERS, access("customers", category = "amenity=charging_station"))
        assertNull(access("customers", category = "historic=castle"))
    }
}
