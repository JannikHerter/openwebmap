package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.PhotonFeature
import org.openwebmap.app.core.api.PhotonGeometry
import org.openwebmap.app.core.api.PhotonProperties
import org.openwebmap.app.core.api.placeFromPhoton
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.LicensePart
import org.openwebmap.app.core.text.licenseParts

/** Places from Overture Maps (web: place/overture.test.ts). */
class OvertureTest {
    private val at = Place(id = "x", name = "Praxis", lngLat = LngLat(6.9, 50.9))

    @Test
    fun `come from search by their Overture id`() {
        // the geocoder's answer for a place from build-overture.sh (Photon API), trimmed
        val place = placeFromPhoton(
            PhotonFeature(
                PhotonGeometry(listOf(7.0612, 50.8853)),
                PhotonProperties(
                    osm_key = "amenity", osm_value = "dentist", type = "other", name = "Mehring Michael Zahnarztpraxis",
                    street = "Kaiserstraße 11", postcode = "51145", city = "Köln", countrycode = "DE",
                    extra = mapOf("overture:id" to "08f1fa0b4a1c2d3e", "overture:source" to "BrightQuery"),
                ),
            ),
            "de",
        )!!
        assertEquals("overture:08f1fa0b4a1c2d3e", place.id)
        assertNull(place.osmId)
        assertEquals("amenity=dentist", place.category)
        assertEquals("BrightQuery", overtureSource(place))
    }

    @Test
    fun `are the places with an Overture source and no OSM id`() {
        assertEquals("meta", overtureSource(at.copy(tags = mapOf("overture:source" to "meta"))))
        assertNull(overtureSource(at))
        assertNull(overtureSource(at.copy(osmType = "node", osmId = 1, tags = mapOf("overture:source" to "meta"))))
    }

    @Test
    fun `come from a link or a file only with a source whose licence the build checked`() {
        assertEquals(mapOf("overture:source" to "Foursquare", "overture:id" to "a1"), overtureTags("Foursquare", "a1"))
        assertEquals(mapOf("overture:source" to "meta"), overtureTags("meta", "a b"))
        for (source in listOf("constructor", "NewSource", "", null)) assertNull(overtureTags(source, "a1"))
    }

    @Test
    fun `credit the source with its licence, linked`() {
        assertEquals("Overture Maps Foundation · Meta (CDLA-Permissive-2.0)", overtureCredit("meta"))
        assertEquals("Overture Maps Foundation · Foursquare (Apache-2.0)", overtureCredit("Foursquare"))
        assertEquals("Overture Maps Foundation · All the Places (CC0 1.0)", overtureCredit("AllThePlaces"))
        for (source in listOf("meta", "Foursquare", "AllThePlaces", "BrightQuery")) {
            assertTrue(licenseParts(overtureCredit(source)).any { it is LicensePart.Licence })
        }
    }
}
