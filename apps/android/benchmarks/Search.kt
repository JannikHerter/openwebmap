package org.openwebmap.app.benchmarks

import kotlinx.coroutines.runBlocking
import org.openwebmap.app.core.api.Geocoder
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.PhotonResponse
import org.openwebmap.app.core.api.lenientJson
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.filterOptions
import org.openwebmap.app.core.model.parseQuery
import org.openwebmap.app.core.model.rowMediaWanted
import org.openwebmap.app.core.offline.search.RerankQuery
import org.openwebmap.app.core.offline.search.View
import org.openwebmap.app.core.offline.search.normPhrase
import org.openwebmap.app.core.offline.search.rerank
import org.openwebmap.app.core.text.findPlusCode
import org.openwebmap.app.core.text.parseCoordinates
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok

/** Replay the gateway's JSON without network or file reads during timing. */
private class SearchReplies : Http {
    private fun reply(name: String) = ok(fixture("search/$name.json"))

    private val local = reply("koelner-dom-local-en")
    private val global = reply("koelner-dom-global-en")
    val native = reply("koelner-dom-native")
    private val airport = reply("koelner-dom-airport-en")
    private val noChain = HttpResponse(200, """{"features":[]}""")
    private val pin = reply("reverse-koelner-dom-en")
    private val nearby = reply("nearby-pharmacies-en")

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse = when (path) {
        "/api/search/brand" -> noChain
        "/api/search/reverse" -> if (query.any { it.first == "osm_tag" }) nearby else pin
        "/api/search/api" -> when {
            query.any { it.first == "osm_tag" } -> airport
            ("lang" to "default") in query -> native
            query.any { it.first == "lon" } -> local
            else -> global
        }
        else -> error(path)
    }

    override suspend fun postJson(path: String, body: String): HttpResponse = error(path)
}

fun searchScenarios(): Map<String, () -> Any> {
    val replies = SearchReplies()
    val prefixes = listOf("Kölner Dom", "Alexanderplatz 1, Berlin", "café met terras in Utrecht", "vegan pizza near me")
        .flatMap { text -> (1..text.length).map { text.take(it) } } + listOf("52.5163, 13.3777", "9V5P+X3 Amsterdam")
    val amsterdam = LngLat(4.9, 52.37)
    val cathedral = LngLat(6.958138, 50.941304)
    val tags = listOf("amenity:pharmacy", "shop:chemist")
    val candidates = lenientJson.decodeFromString<PhotonResponse>(replies.native.body).features.map { it.properties }
    val queries = listOf("Kölner D", "Kölner Dom", "Domkloster 4, Köln")
    return linkedMapOf(
        // Work done on each key by the search field and the category row, before any network call.
        "search.typing" to {
            var digest = 0
            for (text in prefixes) {
                val query = parseQuery(text)
                digest = 31 * digest + query.searchText.hashCode()
                digest = 31 * digest + (query.intent?.categories?.firstOrNull()?.osmTags?.hashCode() ?: -1)
                digest = 31 * digest + (parseCoordinates(text)?.hashCode() ?: findPlusCode(text).hashCode())
            }
            digest
        },
        "search.suggestions" to {
            runBlocking {
                val geocoder = Geocoder(replies) { "en" }
                val places = geocoder.find("Kölner Dom", amsterdam, zoom = 12.0, brands = true).places
                check(places.first().id == "W4532022" && places[1].name == "Kölner Dom - Zentralkasse")
                places.fold(0) { hash, p -> 31 * hash + p.id.hashCode() }
            }
        },
        "search.nearby" to {
            runBlocking {
                val geocoder = Geocoder(replies) { "en" }
                val place = checkNotNull(geocoder.reverse(cathedral))
                val places = geocoder.nearby(place.lngLat, tags, radiusKm = 1.0, limit = 6)
                check(places.size == 6 && places.first().name == "Dom Apotheke")
                val chips = filterOptions(places, emptySet())
                val media = rowMediaWanted(places) { it.tags }
                places.fold(chips.size * 31 + media.size) { hash, p -> 31 * hash + p.id.hashCode() }
            }
        },
        // The text and reranking stage of offline search on real candidate fields.
        // SQLite reads and the preceding candidate selection are outside this workload.
        "search.offlineRank" to {
            var total = 0.0
            for (raw in queries) {
                val q = RerankQuery(raw)
                for (p in candidates) {
                    val view = View(
                        name = p.name?.let(::normPhrase),
                        housenumber = p.housenumber?.let(::normPhrase),
                        street = p.street?.let(::normPhrase),
                        terms = listOfNotNull(p.locality, p.district, p.city, p.postcode, p.state, p.country)
                            .mapTo(ArrayList(), ::normPhrase),
                        countryCode = p.countrycode.orEmpty().lowercase(),
                    )
                    total += rerank(q, view)
                }
            }
            check(total > 2.0)
            total
        },
    )
}
