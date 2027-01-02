package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

class PlaceLinksTest {
    @Test
    fun `links to the object on OpenStreetMap, or a note where there is none`() {
        val dom = Place("w1", "Kölner Dom", LngLat(6.9583, 50.9413), osmType = "way", osmId = 4532022)
        assertEquals("https://www.openstreetmap.org/edit?way=4532022", editUrl(dom))
        assertEquals("https://www.openstreetmap.org/way/4532022", osmUrl(dom))
        val pin = Place("pin", "", LngLat(6.95, 50.94), isPin = true)
        assertEquals("https://www.openstreetmap.org/note/new#map=19/50.94/6.95", editUrl(pin))
        assertEquals("https://www.openstreetmap.org/?mlat=50.94&mlon=6.95#map=19/50.94/6.95", osmUrl(pin))
    }

    @Test
    fun `adds a photo in the MapComplete theme that opens the object, else not at all`() {
        val pharmacy = Place(
            "n1", "Apotheke am Neumarkt", LngLat(6.9487454, 50.9369933),
            category = "amenity=pharmacy", osmType = "node", osmId = 2563467648,
        )
        assertEquals(
            "https://mapcomplete.org/healthcare?z=19&lat=50.936993&lon=6.948745#node/2563467648",
            addPhotoUrl(pharmacy),
        )
        assertEquals(true, addPhotoUrl(pharmacy.copy(category = "shop=bakery"))?.startsWith("https://mapcomplete.org/shops?"))
        assertEquals(true, addPhotoUrl(pharmacy.copy(category = "amenity=pub"))?.startsWith("https://mapcomplete.org/cafes_and_pubs?"))
        assertEquals(null, addPhotoUrl(pharmacy.copy(category = "tourism=museum")))
        assertEquals(null, addPhotoUrl(pharmacy.copy(category = "shop=mall")))
        assertEquals(null, addPhotoUrl(pharmacy.copy(osmType = null, osmId = null)))
    }
}
