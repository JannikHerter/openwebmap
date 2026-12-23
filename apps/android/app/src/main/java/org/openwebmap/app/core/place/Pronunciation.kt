package org.openwebmap.app.core.place

import org.openwebmap.app.core.api.PlaceContact
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.streetLine
import java.util.Locale

data class Pronunciation(val locale: Locale, val name: String, val address: String?)

/** Search gives us a country, not a language. Don't guess in Belgium, Switzerland or Luxembourg. */
fun pronunciation(place: Place, contact: PlaceContact?): Pronunciation? {
    if (place.isPin || place.isMyLocation) return null
    val locale = when (place.country) {
        "nl" -> Locale.forLanguageTag("nl-NL")
        "de" -> Locale.GERMANY
        "at" -> Locale.forLanguageTag("de-AT")
        "li" -> Locale.forLanguageTag("de-LI")
        else -> return null
    }
    val name = place.localName ?: place.tags["name"] ?: place.name
    if (name.isBlank() || name == "?") return null

    // Keep the address itself. The card adds context in the UI language (e.g. Cologne
    // instead of Köln), and a "near …" street is only a guess.
    val addr = place.addr
    val address = when {
        addr?.street != null && !addr.housenumber.isNullOrBlank() -> streetLine(place.country, addr.street, addr.housenumber)
        addressIsGuess(place) -> contact?.address?.takeIf { it.isNotBlank() }
        else -> null
    }
    return Pronunciation(locale, name, address?.takeUnless { it == name })
}
