package org.openwebmap.app.core.offline.search

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SightTest {
    @Test
    fun `a town after a title that itself contains of`() {
        val church = Sight.read(normPhrase("Church of Our Lady of Bruges"))!!
        assertEquals("bruges", church.town)
        assertTrue(church.called("amenity", "place_of_worship", mapOf("en" to "Church of Our Lady")))
        assertFalse(church.called("amenity", "place_of_worship", mapOf("old" to "Church of Our Lady")))
        assertNull(Sight.read(normPhrase("Belfry of Br")))
    }

    @Test
    fun `a translated noun must belong to a whole name`() {
        val castle = Sight.read(normPhrase("Laarne Castle"))!!
        assertTrue(castle.called("historic", "castle", mapOf("default" to "Kasteel van Laarne")))
        val tower = Sight.read(normPhrase("TV Tower Berlin"))!!
        assertTrue(tower.called("tourism", "attraction", mapOf("en" to "Fernsehturm Berlin")))
        assertFalse(tower.called("tourism", "attraction", mapOf("en" to "Fernsehturm Stuttgart")))
        assertNull(Sight.read(normPhrase("Berlin Tower")))
        assertNull(Sight.read(normPhrase("Newcastle")))
    }
}
