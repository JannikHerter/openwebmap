package org.openwebmap.app.core.place

import org.openwebmap.app.core.api.PlaceContact
import org.openwebmap.app.core.model.Place
import java.util.Locale

/*
 * Which address and phone numbers the place card shows. A port of the web app's
 * apps/web/src/place/address.ts.
 */

/** What the card shows as the place's address; `source` is set when it is Wikidata's, not OSM's. */
data class CardAddress(val text: String, val source: CardSource? = null)

data class CardSource(val name: String, val url: String)

data class CardPhones(val numbers: List<String>, val source: CardSource? = null)

private val POSTCODE = Regex("\\b(\\d{4}\\s?[A-Z]{2}|[A-Z]?-?\\d{4,5})\\b")

/**
 * The address the place card shows. In this order:
 * 1. the geocoder's address with a house number: the object's own `addr:*` (OSM);
 * 2. the address of the place's Wikidata item (P6375): for a museum or station mapped without
 *    `addr:*` the geocoder only knows the nearest named way, often the wrong street;
 * 3. the geocoder's address as it is ("near Paulus Potterstraat, 1071 CZ Amsterdam").
 */
fun cardAddress(place: Place, contact: PlaceContact?, language: String): CardAddress? {
    if (place.addr?.housenumber != null && place.address != null) return CardAddress(place.address)
    val wikidata = contact?.address?.takeIf { it.isNotBlank() }
    if (wikidata != null) {
        val parts = mutableListOf(wikidata)
        val city = place.addr?.city
        fun has(s: String) = wikidata.lowercase(Locale.ROOT).contains(s.lowercase(Locale.ROOT))
        // "Museumstraat 1" + "1071XX Amsterdam"; "Hachmannplatz 16, 20099 Hamburg" as it is. Not
        // the geocoder's postcode: it is the nearest street's (1071 CZ for the Rijksmuseum)
        val hasPostcode = POSTCODE.containsMatchIn(wikidata)
        if (!hasPostcode && !(city != null && has(city))) {
            parts += listOfNotNull(contact.postcode, city).joinToString(" ")
        } else if (!hasPostcode && contact.postcode != null) {
            parts += contact.postcode
        }
        val code = place.country?.takeIf { it.length == 2 }?.uppercase(Locale.ROOT)
        val country = code
            ?.let { Locale.Builder().setRegion(it).build().getDisplayCountry(Locale.forLanguageTag(language)) }
            ?.takeIf { it.isNotEmpty() && it != code }
        if (country != null && !has(country)) parts += country
        return CardAddress(parts.filter { it.isNotEmpty() }.joinToString(", "), CardSource("Wikidata", contact.url))
    }
    return place.address?.let { CardAddress(it) }
}

/**
 * The phone numbers of the place: OSM's (`phone`, `contact:phone`, `contact:mobile`; a tag can
 * hold several, "+49 30 1234; +49 30 5678"), else its Wikidata item's.
 */
fun cardPhones(tags: Map<String, String>, contact: PlaceContact?): CardPhones {
    val osm = listOfNotNull(tags["phone"], tags["contact:phone"], tags["contact:mobile"], tags["mobile"])
        .flatMap { it.split(';') }
        .map { it.trim() }
        .filter { it.isNotEmpty() }
        .distinct()
    if (osm.isNotEmpty()) return CardPhones(osm.take(3))
    val wd = contact?.phone?.takeIf { it.isNotBlank() } ?: return CardPhones(emptyList())
    return CardPhones(listOf(wd), CardSource("Wikidata", contact.url))
}

/** The digits to dial of a number as people write it: "+31-20-674 7352" → "+31206747352", "+49 (0)30 …" without the (0). */
fun dialDigits(phone: String): String = phone.replace("(0)", "").filter { it.isDigit() || it == '+' }
