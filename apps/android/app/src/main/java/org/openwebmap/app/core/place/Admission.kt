package org.openwebmap.app.core.place

import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.webUrl

enum class AdmissionFee { FREE, PAID, VARIABLE }

/** Where to buy [tickets], or else only look up the prices: the venue's own website. */
data class AdmissionLink(val url: String, val site: String, val tickets: Boolean)

data class Admission(val fee: AdmissionFee?, val charge: String? = null, val link: AdmissionLink? = null)

// Mirrors apps/web/src/place/admission.ts. Elsewhere a fee can be for parking, a bed, a toilet, etc.
private val attractions = setOf(
    "tourism=zoo", "tourism=aquarium", "tourism=museum", "tourism=gallery", "tourism=theme_park", "tourism=attraction",
)

// Only an unambiguous single price. Never strip a unit, time limit, range or concession.
private val price = Regex("""[1-9][0-9]{0,3}(?:[.][0-9]{1,2})? (?:EUR|CHF)""")
private val scheme = Regex("^https?://(www\\.)?", RegexOption.IGNORE_CASE)

fun admission(place: Place): Admission? {
    if (place.osmId == null || place.category !in attractions) return null
    val tags = place.tags
    val fee = when {
        "fee:conditional" in tags || "charge:conditional" in tags -> AdmissionFee.VARIABLE
        tags["fee"] == "yes" -> AdmissionFee.PAID
        tags["fee"] == "no" && "charge" !in tags -> AdmissionFee.FREE
        else -> null
    }
    val link = link(tags, fee)
    if (fee == null && link == null) return null
    val charge = if (fee == AdmissionFee.PAID) tags["charge"]?.takeIf(price::matches) else null
    return Admission(fee, charge, link)
}

// Mapped tickets, else the venue's own website, where its prices are. Mappers add both, so the
// text names the site and never calls it official.
private fun link(tags: Map<String, String>, fee: AdmissionFee?): AdmissionLink? {
    val tickets = webUrl(tags["website:booking"]) ?: webUrl(tags["reservation:website"])
    val website = if (fee == null || fee == AdmissionFee.FREE) null else webUrl(tags["website"]) ?: webUrl(tags["contact:website"])
    val url = tickets ?: website ?: return null
    return AdmissionLink(url, url.replace(scheme, "").substringBefore('/').substringBefore('?').substringBefore('#'), tickets != null)
}
