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
    fun `pronunciation uses the local name and actual address without reading the nearest street or source`() {
        assertEquals(Pronunciation(java.util.Locale.forLanguageTag("nl-NL"), "Rijksmuseum", null), pronunciation(rijksmuseum, null))
        assertEquals(
            "Museumstraat 1",
            pronunciation(rijksmuseum, contact("Museumstraat 1", "1071XX"))?.address,
        )
        val translated = curry36.copy(name = "Translated title", localName = "Curry 36")
        assertEquals(
            Pronunciation(java.util.Locale.GERMANY, "Curry 36", "Mehringdamm 36"),
            pronunciation(translated, contact("Mehringdamm 37")),
        )
        val cathedral = translated.copy(addr = PlaceAddr("Domkloster", "4", "50667", "Cologne"))
        assertEquals("Domkloster 4", pronunciation(cathedral, null)?.address)
    }

    @Test
    fun `pronunciation skips pins and countries without a clear supported language`() {
        assertNull(pronunciation(rijksmuseum.copy(isPin = true), null))
        for (country in listOf(null, "be", "ch", "lu", "xx")) {
            assertNull(pronunciation(rijksmuseum.copy(country = country), null))
        }
    }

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
    fun `finds the city after the street, not in it`() {
        val hof = rijksmuseum.copy(addr = PlaceAddr(city = "Hof"), country = "de")
        assertEquals("Bahnhofstraße 1, 95028 Hof, Germany", cardAddress(hof, contact("Bahnhofstraße 1", "95028"), "en")?.text)
    }

    @Test
    fun `doesn't mistake a house number for a postcode`() {
        assertEquals(
            "Chaussée de Waterloo 1151, 1180 Amsterdam, Netherlands",
            cardAddress(rijksmuseum, contact("Chaussée de Waterloo 1151", "1180"), "en")?.text,
        )
    }

    @Test
    fun `keeps Wikidata away from towns, pins and places saved without the address's parts`() {
        val wd = contact("Marktplatz 1", phone = "+49 1")
        val town = placeFromPhoton(
            PhotonFeature(PhotonGeometry(listOf(8.4, 49.0)), PhotonProperties(type = "city", name = "Karlsruhe", state = "BW", countrycode = "DE")),
            "en",
        )!!
        assertEquals(town.address, cardAddress(town, wd, "en")?.text)
        assertEquals(CardPhones(emptyList()), cardPhones(town, wd))
        val pin = Place("p", "p", LngLat(0.0, 0.0), address = "Hof 2", isPin = true)
        assertEquals("Hof 2", cardAddress(pin, wd, "en")?.text)
        assertEquals(curry36.address, cardAddress(curry36.copy(addr = null), wd, "en")?.text)
    }

    @Test
    fun `falls back to the geocoder's near address, or nothing`() {
        assertEquals(rijksmuseum.address, cardAddress(rijksmuseum, contact(phone = "+31 20 1"), "en")?.text)
        assertNull(cardAddress(Place("x", "x", LngLat(0.0, 0.0)), null, "en"))
    }

    @Test
    fun `phones - splits OSM's lists, Wikidata's only when OSM has none`() {
        fun withTags(vararg tags: Pair<String, String>) = rijksmuseum.copy(tags = mapOf(*tags))
        assertEquals(
            CardPhones(listOf("+49 30 1234", "+49 30 5678")),
            cardPhones(withTags("phone" to "+49 30 1234; +49 30 5678", "contact:phone" to "+49 30 1234"), null),
        )
        val wd = contact(phone = "+31-20-674-7352")
        assertEquals(listOf("+31 20 674 7000"), cardPhones(withTags("phone" to "+31 20 674 7000"), wd).numbers)
        assertEquals(CardPhones(listOf("+31-20-674-7352"), wikidata), cardPhones(withTags(), wd))
        assertEquals(CardPhones(emptyList()), cardPhones(withTags(), null))
        // not for a place with an address of its own (its wikidata tag may name the brand)
        assertEquals(CardPhones(emptyList()), cardPhones(curry36, wd))
        assertEquals("+31206747352", dialDigits("+31-20-674 7352"))
        assertEquals("+49302580088336", dialDigits("+49 (0)30 2580088336"))
    }
}
