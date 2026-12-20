package org.openwebmap.app.core.place

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.menuUrl
import org.openwebmap.app.core.text.servesFood
import org.openwebmap.app.core.text.webUrl

/** Links only. Section names and page numbers are directions into a specific edition of a PDF. */
data class CardMenu(val url: String, val pdfPages: Map<String, Int> = emptyMap(), val chain: Boolean = false)

/** The mapped menu wins, even over a chain's national menu. See docs/research/2026-12-menus.md. */
fun cardMenu(place: Place): CardMenu? {
    menuUrl(place.tags)?.let { return CardMenu(it) }
    if (!servesFood(place.category)) return null

    // Rathausstraße 5, Berlin. Check the name too in case a new tenant takes over the node.
    if (place.osmType == "node" && place.osmId == 437190321L && place.name == "Piazza Rossa") {
        return CardMenu(
            "https://piazzarossa.de/wp-content/uploads/2026/03/Speisekarte-Piazza-Rossa-02.03.26.pdf",
            pdfPages = mapOf("Pasta" to 3, "Pizza" to 4),
        )
    }

    if (place.country != "de") return null
    val website = webUrl(place.tags["website"] ?: place.tags["contact:website"])
    return when (website?.toHttpUrlOrNull()?.host?.removePrefix("www.")) {
        "losteria.net", "losteria.de" -> CardMenu("https://losteria.net/de/speisekarte/", chain = true)
        "dominos.de" -> CardMenu("https://www.dominos.de/speisekarte", chain = true)
        else -> null
    }
}
