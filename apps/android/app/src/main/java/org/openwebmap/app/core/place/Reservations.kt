package org.openwebmap.app.core.place

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.servesFood
import org.openwebmap.app.core.text.webUrl

/** A table reservation page, never a claim about free tables. Only opened on a tap. */
fun reservationUrl(place: Place): HttpUrl? {
    if (!servesFood(place.category)) return null
    // Don't override "no" or a restriction such as members_only with an invitation to book.
    when (place.tags["reservation"]) {
        null, "yes", "recommended", "required" -> Unit
        else -> return null
    }
    for (key in listOf("reservation:website", "website:reservation", "website:booking")) {
        val url = webUrl(place.tags[key])?.toHttpUrlOrNull() ?: continue
        if (url.host.contains('.') && url.username.isEmpty() && url.password.isEmpty()) return url
    }
    return null
}
