package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceAddr

/** The web app's streetNumber.test.ts. */
class StreetNumberTest {
    private val street = Place(
        id = "W95928372",
        name = "Hauptstraße",
        lngLat = LngLat(13.35, 52.49),
        kind = "street",
        addr = PlaceAddr(postcode = "10827", city = "Berlin"),
    )

    @Test
    fun `leaves the cursor between the street and its town`() {
        val (text, caret) = withoutNumber(street, "haupts")!!
        assertEquals("Hauptstraße 5, 10827 Berlin", text.substring(0, caret) + "5" + text.substring(caret))
    }

    @Test
    fun `is offered until a number is typed`() {
        val juni = street.copy(name = "Straße des 17. Juni")
        assertNotNull(withoutNumber(juni, "Straße des 17"))
        assertNull(withoutNumber(juni, "Straße des 17. Juni 135"))
        for (typed in listOf("Hauptstraße", "hauptstraße Berlin", "Hauptstraße 10827"))
            assertNotNull(typed, withoutNumber(street, typed))
        for (typed in listOf("Hauptstr. 5", "5 hauptstrasse", "Hauptstraße 12a, 10827 Berlin", "Hauptstraße , 10827 Berlin"))
            assertNull(typed, withoutNumber(street, typed))
    }

    @Test
    fun `is only for streets in a known town`() {
        assertNull(withoutNumber(street.copy(kind = "house"), "haupts"))
        assertNull(withoutNumber(street.copy(addr = PlaceAddr(postcode = "10827")), "haupts"))
    }
}
