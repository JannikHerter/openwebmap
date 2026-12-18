package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

class PlaceIconTest {
    private fun place(tag: String?) = Place("test", "Test", LngLat(7.0, 51.0), category = tag)

    @Test
    fun `bus and tram stops keep their own icons among transit stops`() {
        assertEquals(R.drawable.ic_bus, placeIcon(place("highway=bus_stop")))
        assertEquals(R.drawable.ic_bus, placeIcon(place("amenity=bus_station")))
        assertEquals(R.drawable.ic_tram, placeIcon(place("railway=tram_stop")))
        assertEquals(R.drawable.ic_train, placeIcon(place("public_transport=platform")))
        assertEquals(R.drawable.ic_train, placeIcon(place("building=train_station")))
    }

    @Test
    fun `each place uses its own icon before the category fallback`() {
        val fallback = R.drawable.ic_pharmacy
        assertEquals(R.drawable.ic_drugstore, placeIcon(place("shop=chemist"), fallback))
        assertEquals(R.drawable.ic_cafe, placeIcon(place("shop=bakery"), fallback))
        assertEquals(R.drawable.ic_pharmacy, placeIcon(place("amenity=pharmacy")))
        assertEquals(fallback, placeIcon(place("shop=other"), fallback))
        assertEquals(fallback, placeIcon(place(null), fallback))
        assertEquals(R.drawable.ic_pin, placeIcon(place("unknown")))
    }
}
