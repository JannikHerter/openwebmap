package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.api.PhotonFeature
import org.openwebmap.app.core.api.PhotonGeometry
import org.openwebmap.app.core.api.PhotonProperties
import org.openwebmap.app.core.api.PlaceContact
import org.openwebmap.app.core.api.placeFromPhoton
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceAddr

/** A port of apps/web/src/place/address.test.ts. */
class CardAddressTest {
    private val rijksmuseum = placeFromPhoton(
        PhotonFeature(
            PhotonGeometry(listOf(4.8850395, 52.3598431)),
            PhotonProperties(
                osm_type = "W", osm_id = 29989787, osm_key = "tourism", osm_value = "museum", type = "house",
                name = "Rijksmuseum", street = "Paulus Potterstraat", postcode = "1071 CZ", city = "Amsterdam", countrycode = "NL",
            ),
        ),
        "en",
    )!!
    private val curry36 = placeFromPhoton(
        PhotonFeature(
            PhotonGeometry(listOf(13.3878, 52.4934)),
            PhotonProperties(
                osm_type = "N", osm_id = 1, osm_key = "amenity", osm_value = "fast_food", type = "house",
                name = "Curry 36", street = "Mehringdamm", housenumber = "36", postcode = "10961", city = "Berlin", countrycode = "DE",
            ),
        ),
        "en",
    )!!

    private fun contact(address: String? = null, postcode: String? = null, phone: String? = null) =
        PlaceContact(address, postcode, phone, "Wikidata", "https://www.wikidata.org/wiki/Q1")

    private val wikidata = CardSource("Wikidata", "https://www.wikidata.org/wiki/Q1")

    @Test
    fun `says near the street when the place has no house number`() {
        assertEquals("near Paulus Potterstraat, 1071 CZ Amsterdam, Netherlands", rijksmuseum.address)
        assertEquals("Mehringdamm 36, 10961 Berlin, Germany", curry36.address)
        assertEquals(PlaceAddr("Paulus Potterstraat", null, "1071 CZ", "Amsterdam"), rijksmuseum.addr)
        // in the UI language
        val de = placeFromPhoton(
            PhotonFeature(PhotonGeometry(listOf(4.88, 52.36)), PhotonProperties(type = "house", name = "R", street = "Paulus Potterstraat", city = "Amsterdam")),
            "de",
        ) { "Nähe $it" }!!
        assertEquals("Nähe Paulus Potterstraat, Amsterdam", de.address)
        // a street is no place near itself
        val street = placeFromPhoton(
            PhotonFeature(PhotonGeometry(listOf(4.88, 52.36)), PhotonProperties(type = "street", name = "Museumstraat", city = "Amsterdam", countrycode = "NL")),
            "en",
        )!!
        assertEquals("Amsterdam, Netherlands", street.address)
    }

    @Test
    fun `prefers the place's own address to Wikidata's`() {
        assertEquals(CardAddress("Mehringdamm 36, 10961 Berlin, Germany"), cardAddress(curry36, contact("Mehringdamm 37"), "en"))
    }

    @Test
    fun `takes Wikidata's address over the nearest street, with its postcode, not the street's`() {
        assertEquals(
            CardAddress("Museumstraat 1, 1071XX Amsterdam, Netherlands", wikidata),
            cardAddress(rijksmuseum, contact("Museumstraat 1", "1071XX", "+31-20-674-7352"), "en"),
        )
        assertEquals("Museumstraat 1, Amsterdam, Netherlands", cardAddress(rijksmuseum, contact("Museumstraat 1"), "en")?.text)
        assertEquals("Hachmannplatz 16, 20099 Hamburg, Netherlands", cardAddress(rijksmuseum, contact("Hachmannplatz 16, 20099 Hamburg"), "en")?.text)
        assertEquals("Jaarbeursplein, Centrum, Amsterdam, Netherlands", cardAddress(rijksmuseum, contact("Jaarbeursplein, Centrum, Amsterdam"), "en")?.text)
    }

    @Test
    fun `falls back to the geocoder's near address, or nothing`() {
        assertEquals(rijksmuseum.address, cardAddress(rijksmuseum, contact(phone = "+31 20 1"), "en")?.text)
        assertNull(cardAddress(Place("x", "x", LngLat(0.0, 0.0)), null, "en"))
    }

    @Test
    fun `phones - splits OSM's lists, Wikidata's only when OSM has none`() {
        assertEquals(
            CardPhones(listOf("+49 30 1234", "+49 30 5678")),
            cardPhones(mapOf("phone" to "+49 30 1234; +49 30 5678", "contact:phone" to "+49 30 1234"), null),
        )
        val wd = contact(phone = "+31-20-674-7352")
        assertEquals(listOf("+31 20 674 7000"), cardPhones(mapOf("phone" to "+31 20 674 7000"), wd).numbers)
        assertEquals(CardPhones(listOf("+31-20-674-7352"), wikidata), cardPhones(emptyMap(), wd))
        assertEquals(CardPhones(emptyList()), cardPhones(emptyMap(), null))
        assertEquals("+31206747352", dialDigits("+31-20-674 7352"))
        assertEquals("+49302580088336", dialDigits("+49 (0)30 2580088336"))
    }
}
