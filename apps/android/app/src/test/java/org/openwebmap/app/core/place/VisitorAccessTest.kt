package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

class VisitorAccessTest {
    private val castle = Place("R1252853", "Schloss Vaduz", LngLat(9.5245157, 47.1395686), category = "historic=castle")

    @Test
    fun `visitor guidance belongs to the castle even before the next import`() {
        val vaduz = castle.copy(tags = mapOf("wikidata" to "Q694782"))
        assertEquals(VisitorAccess.VADUZ_CASTLE, visitorAccess(vaduz))
        assertEquals(VisitorAccess.VADUZ_CASTLE, visitorAccess(vaduz.copy(tags = vaduz.tags + ("access" to "private"))))
        assertNull(visitorAccess(vaduz.copy(category = "tourism=viewpoint")))
        assertNull(visitorAccess(castle.copy(tags = mapOf("description" to "Private residence"))))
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
}
