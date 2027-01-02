package org.openwebmap.app.core.place

import org.openwebmap.app.core.api.PlaceContact
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.townLine
import java.util.Locale

/*
 * Which address and phone numbers the place card shows. A port of the web app's
 * apps/web/src/place/address.ts.
 */

// Older saves and shared lists put the warning in the address, in the sender's language.
private val roughLabels = setOf(
    "Approximate position", "Ungefähre Position", "Positie bij benadering",
    "Position approximative", "Yaklaşık konum", "موقع تقريبي",
)
private fun hasRoughLabel(place: Place) = place.id.startsWith("pin:") && place.address in roughLabels

fun isApproximate(place: Place): Boolean = place.approximate || hasRoughLabel(place)

/** What the card shows as the place's address; `source` is set when it is Wikidata's, not OSM's. */
data class CardAddress(val text: String, val source: CardSource? = null)

data class CardSource(val name: String, val url: String)

data class CardPhones(val numbers: List<String>, val source: CardSource? = null)

// at the start of a part: "…, 1071 XX Amsterdam", "…, L-1724 Luxembourg", not a house number
// ("Chaussée de Waterloo 1151")
private val POSTCODE = Regex("(^|,\\s*)([A-Z]{1,2}-)?\\d{4,5}(\\s?[A-Z]{2})?(?=[\\s,]|$)")

/**
 * A place (a museum, a station; not a town, whose item can carry its town hall's address and
 * phone) that the geocoder gave an address without a house number. A place saved before the
 * card kept the address's parts has none: its stored address stands.
 */
internal fun addressIsGuess(place: Place) = place.kind == "house" && place.addr != null && place.addr.housenumber == null

/**
 * The address the place card shows. In this order:
 * 1. the geocoder's address with a house number: the object's own `addr:*` (OSM);
 * 2. the address of the place's Wikidata item (P6375): for a museum or station mapped without
 *    `addr:*` the geocoder only knows the nearest named way, often the wrong street;
 * 3. the geocoder's address as it is ("near Paulus Potterstraat, 1071 CZ Amsterdam").
 */
fun cardAddress(place: Place, contact: PlaceContact?, language: String): CardAddress? {
    val wikidata = contact?.address?.takeIf { it.isNotBlank() && addressIsGuess(place) }
    if (wikidata != null) {
        val parts = mutableListOf(wikidata)
        val city = place.addr?.city
        // the city or country after the street, not in it ("Bahnhofstraße 1" in Hof)
        val rest = wikidata.split(',').drop(1).joinToString(",").lowercase(Locale.ROOT)
        fun has(s: String) = rest.contains(s.lowercase(Locale.ROOT))
        // "Museumstraat 1" + "1071XX Amsterdam"; "Hachmannplatz 16, 20099 Hamburg" as it is. Not
        // the geocoder's postcode: it is the nearest street's (1071 CZ for the Rijksmuseum)
        val hasPostcode = POSTCODE.containsMatchIn(wikidata)
        val full = hasPostcode || contact.postcode?.let(::has) == true || city?.let(::has) == true
        if (!full) parts += townLine(place.country, contact.postcode, city)
        val code = place.country?.takeIf { it.length == 2 && it.all { c -> c in 'a'..'z' || c in 'A'..'Z' } }?.uppercase(Locale.ROOT)
        val country = code
            ?.let { Locale.Builder().setRegion(it).build().getDisplayCountry(Locale.forLanguageTag(language)) }
            ?.takeIf { it.isNotEmpty() && it != code }
        if (country != null && !has(country)) parts += country
        return CardAddress(parts.filter { it.isNotEmpty() }.joinToString(", "), CardSource("Wikidata", contact.url))
    }
    return place.address?.takeUnless { hasRoughLabel(place) }?.let { CardAddress(it) }
}

/**
 * The phone numbers of the place: OSM's (`phone`, `contact:phone`, `contact:mobile`; a tag can
 * hold several, "+49 30 1234; +49 30 5678"), else its Wikidata item's, for the same places as
 * its address: not a town's (its town hall's), not a place OSM gave an address of its own (a
 * shop whose wikidata tag names its brand would get the head office's number).
 */
fun cardPhones(place: Place, contact: PlaceContact?): CardPhones {
    val tags = place.tags
    val osm = listOfNotNull(tags["phone"], tags["contact:phone"], tags["contact:mobile"], tags["mobile"])
        .flatMap { it.split(';') }
        .map { it.trim() }
        .filter { it.isNotEmpty() }
        .distinct()
    if (osm.isNotEmpty()) return CardPhones(osm.take(3))
    val wd = contact?.phone?.takeIf { it.isNotBlank() && addressIsGuess(place) } ?: return CardPhones(emptyList())
    return CardPhones(listOf(wd), CardSource("Wikidata", contact.url))
}

/** The digits to dial of a number as people write it: "+31-20-674 7352" → "+31206747352", "+49 (0)30 …" without the (0). */
fun dialDigits(phone: String): String = phone.replace("(0)", "").filter { it.isDigit() || it == '+' }
