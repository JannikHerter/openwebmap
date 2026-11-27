package org.openwebmap.app.core.text

import org.openwebmap.app.core.model.Place
import java.net.URLEncoder
import java.util.Locale

private fun enc(s: String) = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

/**
 * A link to a place that the web app opens (its `?place=lon,lat&name=…&osm=n123`, see
 * apps/web/src/lib/url.ts), so a place shared from the phone works for anyone with a browser.
 */
fun placeLink(serverUrl: String, place: Place): String = buildString {
    append(serverUrl.trimEnd('/'))
    append("/?place=%.6f,%.6f".format(Locale.ROOT, place.lngLat.lon, place.lngLat.lat))
    if (!place.isPin) append("&name=").append(enc(place.name))
    if (place.osmType != null && place.osmId != null) append("&osm=").append(place.osmType[0]).append(place.osmId)
}

/** What "Share" hands to other apps: name, address and the link (or a geo: URI without a server). */
fun placeShareText(serverUrl: String, place: Place): String {
    val where = if (serverUrl.isNotEmpty()) placeLink(serverUrl, place)
    else "geo:%.6f,%.6f".format(Locale.ROOT, place.lngLat.lat, place.lngLat.lon)
    return listOfNotNull(place.name.takeUnless { place.isPin }, place.address, where).joinToString("\n")
}
