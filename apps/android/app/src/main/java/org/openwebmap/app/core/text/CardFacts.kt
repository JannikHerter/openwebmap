package org.openwebmap.app.core.text

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.openwebmap.app.core.api.levelsOfPlace
import org.openwebmap.app.core.model.Place
import java.time.YearMonth
import java.time.temporal.ChronoUnit

/*
 * Small facts of a place card from its OSM tags: the floor, when somebody last checked the opening
 * hours, its pages on Instagram and Facebook. A port of the web app's place/cardFacts.ts.
 */

/**
 * The floors to look on ("0 / 1"). Null for the ground floor alone, where people look first (nearly
 * half of all values), and for a place on more than three floors: that is the whole building.
 */
fun floorsToName(place: Place): String? {
    val levels = levelsOfPlace(place)
    if (levels.isEmpty() || levels.size > 3 || levels.all { it.toDouble() == 0.0 }) return null
    return levels.joinToString(" / ")
}

private const val RECENT_MONTHS = 12
private const val OLD_MONTHS = 36
private val CHECK_DATE = Regex("^(\\d{4})-(0[1-9]|1[0-2])(-\\d\\d)?$")

/**
 * The month in which a mapper last compared the opening hours with the door
 * (`check_date:opening_hours`). Only when it says something: lately, so they can be trusted, or
 * years ago, so better call first.
 */
fun hoursChecked(tags: Map<String, String>, now: YearMonth): YearMonth? {
    val (year, month) = CHECK_DATE.find(tags["check_date:opening_hours"].orEmpty())?.destructured ?: return null
    val checked = YearMonth.of(year.toInt(), month.toInt())
    val age = ChronoUnit.MONTHS.between(checked, now)
    return checked.takeIf { age in 0..RECENT_MONTHS || age >= OLD_MONTHS }
}

data class SocialLink(val name: String, val url: String)

private class Network(val name: String, val key: String, val host: String)

private val NETWORKS = listOf(
    Network("Instagram", "contact:instagram", "instagram.com"),
    Network("Facebook", "contact:facebook", "facebook.com"),
)
private val USER_NAME = Regex("^@?[\\p{L}\\p{N}._-]+$")
private val WITH_SCHEME = Regex("^https?:", RegexOption.IGNORE_CASE)

/**
 * A place's pages on Instagram and Facebook, from a link or a user name ("@cafe.krone"). A link
 * to any other site is left out: the card says "Instagram" on it. So is one the website already
 * is, and what a shared link carries along (`?igsh=…`, `?fbclid=…`).
 */
fun socialLinks(tags: Map<String, String>): List<SocialLink> {
    val site = pageOf(webUrl(tags["website"] ?: tags["contact:website"]))
    return NETWORKS.mapNotNull { network ->
        val value = tags[network.key].orEmpty().substringBefore(';').trim()
        // a user name may have dots, like a domain: only one with a slash or the network's name is a link
        val page = when {
            '/' in value || value.lowercase().endsWith(network.host) ->
                pageOf(if (WITH_SCHEME.containsMatchIn(value)) value else "https://$value")
            USER_NAME.matches(value) -> pageOf("https://www.${network.host}/${value.replaceFirst("@", "")}")
            else -> null
        }
        if (page == null || !".${page.host}".endsWith(".${network.host}") || page.path == "/" || page == site) null
        else SocialLink(network.name, "https://${page.host}${page.path}")
    }
}

private data class Page(val host: String, val path: String)

/** The host without "www.", and the path with the one parameter that names a page (`profile.php?id=`). */
private fun pageOf(link: String?): Page? {
    val url = link?.toHttpUrlOrNull() ?: return null
    val path = url.encodedPath
    val id = if (path.endsWith(".php")) url.queryParameter("id") else null
    return Page(url.host.removePrefix("www."), (if (path.length > 1) path.removeSuffix("/") else path) + query(id))
}

private fun query(id: String?): String =
    if (id.isNullOrEmpty()) "" else "?" + HttpUrl.Builder().scheme("https").host("x").addQueryParameter("id", id).build().encodedQuery
