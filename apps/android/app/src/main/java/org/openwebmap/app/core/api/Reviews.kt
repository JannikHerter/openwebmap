package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import java.math.BigInteger
import java.security.interfaces.ECPublicKey
import java.util.Base64
import java.util.Locale
import kotlin.math.roundToInt

/*
 * Open reviews (Mangrove Review Standard, https://open-reviews.net/standard) on place cards: read
 * through the places service, and written without an account. A port of the web app's
 * place/mangrove.ts: the phone has its own P-256 key (in the Android keystore, never leaving
 * it), signs the review with it (an ES256 JWT of the same shape as the browser's) and the places
 * service checks it and passes it on.
 */

@Serializable
data class PlaceReview(
    /** 0–100 */
    val rating: Int? = null,
    val opinion: String? = null,
    val nickname: String? = null,
    val date: String? = null,
    val license: String? = null,
    val url: String? = null,
    val modified: Boolean = false,
)

@Serializable
data class ReviewsResponse(
    val reviews: List<PlaceReview> = emptyList(),
    val count: Int = 0,
    /** 0–100 */
    val average: Double? = null,
    val source: String = "Mangrove Reviews",
    val license: String = "",
)

/** Mangrove ratings: one star is 0, five stars are 100. */
fun starsToRating(stars: Int): Int = (25.0 * (stars - 1)).roundToInt()
fun ratingToStars(rating: Double): Double = rating / 25 + 1

/** JavaScript's encodeURIComponent (what the web app puts in the subject). */
private fun encodeURIComponent(text: String): String = buildString {
    for (b in text.toByteArray(Charsets.UTF_8)) {
        val c = b.toInt() and 0xff
        val ch = c.toChar()
        if (c < 0x80 && (ch.isLetterOrDigit() || ch in "-_.!~*'()")) append(ch)
        else append('%').append("%02X".format(c))
    }
}

/** `geo:` subject as the standard wants it: position, the name as `q`, uncertainty in m. */
fun geoSubject(name: String, at: LngLat): String =
    "geo:%.6f,%.6f?q=%s&u=30".format(Locale.ROOT, at.lat, at.lon, encodeURIComponent(name.trim()))

/** Towns and areas get no reviews: reviews are about places you visit (web: PlaceReviews). */
fun reviewable(place: Place): Boolean =
    !place.isPin && !place.isMyLocation && place.name.isNotBlank() && !Regex("^(place|boundary)[:=]").containsMatchIn(place.category.orEmpty())

/** The name reviews are filed under: the local one ("Kölner Dom"), whatever language the app is in. */
fun reviewName(place: Place): String = place.tags["name"]?.takeIf { it.isNotBlank() } ?: place.name

/** "node/123" for the review's metadata and the query. */
fun osmRef(place: Place): String? = if (place.osmType != null && place.osmId != null) "${place.osmType}/${place.osmId}" else null

data class ReviewDraft(
    val name: String,
    val at: LngLat,
    /** 1–5, or null for an opinion only. */
    val stars: Int? = null,
    val opinion: String? = null,
    val nickname: String? = null,
    /** "node/123" */
    val osm: String? = null,
    /** Rated right after a trip there: a first-hand visit (`is_personal_experience`). */
    val visited: Boolean = false,
)

/** What signs: the keystore's key on the phone, a plain key pair in tests. */
interface ReviewKey {
    val publicKey: ECPublicKey

    /** SHA256withECDSA over `data`, DER-encoded (as Java gives it). */
    fun sign(data: ByteArray): ByteArray
}

private val B64URL = Base64.getUrlEncoder().withoutPadding()

private fun b64url(text: String) = B64URL.encodeToString(text.toByteArray(Charsets.UTF_8))

/** A coordinate of the key as JWK wants it: 32 bytes, base64url. */
private fun coordinate(v: BigInteger): String = B64URL.encodeToString(fixed32(v.toByteArray()))

private fun fixed32(bytes: ByteArray): ByteArray {
    val trimmed = bytes.dropWhile { it == 0.toByte() }.toByteArray()
    require(trimmed.size <= 32) { "not a P-256 number" }
    return ByteArray(32 - trimmed.size) + trimmed
}

/** A DER ECDSA signature (SEQUENCE of two INTEGERs) as JWT's 64 bytes r ‖ s. */
fun derToJose(der: ByteArray): ByteArray {
    var i = 0
    require(der[i++] == 0x30.toByte()) { "not a DER signature" }
    // (the length of a P-256 signature fits in one byte; a long form would start with 0x81)
    if (der[i].toInt() and 0x80 != 0) i += der[i].toInt() and 0x7f
    i++
    fun integer(): ByteArray {
        require(der[i++] == 0x02.toByte()) { "not a DER integer" }
        val length = der[i++].toInt()
        return der.copyOfRange(i, i + length).also { i += length }
    }
    return fixed32(integer()) + fixed32(integer())
}

/** The signed review (JWT) for a draft. `origin`: the server the app talks to (the web app's location.origin). */
fun signReview(draft: ReviewDraft, key: ReviewKey, origin: String, nowMs: Long): String {
    val pub = key.publicKey
    val pem = "-----BEGIN PUBLIC KEY-----${Base64.getEncoder().encodeToString(pub.encoded)}-----END PUBLIC KEY-----"
    val jwk = buildJsonObject {
        put("kty", "EC")
        put("crv", "P-256")
        put("x", coordinate(pub.w.affineX))
        put("y", coordinate(pub.w.affineY))
    }.toString()
    val header = buildJsonObject {
        put("alg", "ES256")
        put("typ", "JWT")
        put("kid", pem)
        put("jwk", jwk)
    }
    val metadata = buildJsonObject {
        put("client_id", origin)
        draft.nickname?.trim()?.take(40)?.takeIf { it.isNotEmpty() }?.let { put("nickname", it) }
        draft.osm?.let { put("osm_id", it) }
        if (draft.visited) put("is_personal_experience", true)
    }
    val payload = buildJsonObject {
        put("sub", geoSubject(draft.name, draft.at))
        put("iat", nowMs / 1000)
        put("metadata", metadata)
        draft.stars?.let { put("rating", starsToRating(it)) }
        draft.opinion?.trim()?.takeIf { it.isNotEmpty() }?.let { put("opinion", JsonPrimitive(it.take(500))) }
    }
    val data = "${b64url(header.toString())}.${b64url(payload.toString())}"
    return "$data.${B64URL.encodeToString(derToJose(key.sign(data.toByteArray(Charsets.UTF_8))))}"
}

/** The body the places service takes: `{"jwt": …}`. */
fun reviewBody(jwt: String): String = JsonObject(mapOf("jwt" to JsonPrimitive(jwt))).toString()

/** A 0–100 rating as stars with one decimal: 75 → 4.0. */
fun starsOf(rating: Double): Double = (ratingToStars(rating) * 10).roundToInt() / 10.0

// ---- this phone's ratings (web: place/ratings.ts) ------------------------------------------

/**
 * Ask after a trip to this place? A reviewable place of OSM, not rated on this phone before.
 * Not a house or a street: trips end at homes too, and a review of one would publish an address.
 */
fun askAfterArrival(place: Place, promptOff: Boolean, rated: Collection<String>): Boolean {
    val osm = osmRef(place) ?: return false
    return !promptOff && reviewable(place) && osm !in rated && !Regex("^(building|highway)[:=]").containsMatchIn(place.category.orEmpty())
}

/** The places rated on this phone with `osm` first, at most 300. */
fun withRated(rated: List<String>, osm: String): List<String> = (listOf(osm) + rated.filter { it != osm }).take(300)

// ---- hotel classification (web: ratings.ts hotelStarsLabel) --------------------------------

/** The official classification of a place to stay: "4S" is 4 stars superior. */
data class HotelClass(val stars: Double, val superior: Boolean)

private val HOTEL_KINDS = Regex("^tourism=(hotel|motel|guest_house|apartment|hostel)$")
private val HOTEL_STARS = Regex("^\\s*([1-5](?:[.,]5)?)\\s*(s|sup|superior)?\\s*$", RegexOption.IGNORE_CASE)

/**
 * OSM `stars` of a hotel ("4", "4S", "3.5"). Not a rating by visitors, and only for places to
 * stay: on a restaurant `stars` may mean anything (Michelin has its own key).
 */
fun hotelClass(category: String?, stars: String?): HotelClass? {
    if (stars == null || category == null || !HOTEL_KINDS.matches(category)) return null
    val m = HOTEL_STARS.matchEntire(stars) ?: return null
    return HotelClass(m.groupValues[1].replace(',', '.').toDouble(), m.groupValues[2].isNotEmpty())
}

// ---- summaries for result lists (web: ratings.ts fetchReviewSummaries) ---------------------

/** Count and average (0–100) of a place's open reviews; null average: opinions only. */
@Serializable
data class ReviewSummary(val count: Int = 0, val average: Double? = null)

@Serializable
data class ReviewSummariesResponse(val summaries: List<ReviewSummary?> = emptyList())

/** What `/v1/reviews/summary` takes for a list: `{"places": [{name, lat, lon, osm?, alt?, wikipedia?, city?}]}`. */
fun summaryBody(places: List<Place>): String = buildJsonObject {
    put(
        "places",
        kotlinx.serialization.json.JsonArray(
            places.map { p ->
                val name = reviewName(p)
                buildJsonObject {
                    put("name", name)
                    put("lat", String.format(Locale.ROOT, "%.6f", p.lngLat.lat).toDouble())
                    put("lon", String.format(Locale.ROOT, "%.6f", p.lngLat.lon).toDouble())
                    osmRef(p)?.let { put("osm", it) }
                    if (name != p.name) put("alt", p.name)
                    p.tags["wikipedia"]?.let { put("wikipedia", it) }
                    p.city?.let { put("city", it) }
                }
            },
        ),
    )
}.toString()
