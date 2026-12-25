package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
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
 * place/mangrove.ts: the phone has its own P-256 key (data/ReviewKeys.kt), signs the review with
 * it (an ES256 JWT of the same shape as the browser's) and the places service checks it and passes
 * it on. An edit and a deletion are signed the same way, with the key that signed the review.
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
    /** Its first version's signature: what an edit or a deletion names. */
    val id: String? = null,
    /** The key that signed it: who has this key wrote it. */
    val kid: String? = null,
    val photos: List<ReviewPhoto> = emptyList(),
)

/** A photo the reviewer added, through the image proxy. */
@Serializable
data class ReviewPhoto(val url: String, val label: String? = null)

/** The latest version of a review as it was signed (the service's `ReviewOriginal`). */
@Serializable
data class ReviewOriginal(
    val iat: Long,
    val rating: Double? = null,
    val opinion: String? = null,
    /** Repeated in an edit as they are. */
    val images: JsonArray? = null,
    val metadata: Map<String, JsonPrimitive> = emptyMap(),
) {
    val nickname: String get() = metadata["nickname"]?.content.orEmpty()
}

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

/** How many of five stars are filled: 0 is one star, 100 is five. */
fun filledStars(rating: Double): Int = ratingToStars(rating).roundToInt().coerceIn(1, 5)

const val MAX_OPINION = 500
const val MAX_NICKNAME = 40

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

/** Whether its opening hours can be reported: not a street's or a forest's (web: ratings.ts). */
fun hasHours(place: Place): Boolean = !place.tags["opening_hours"].isNullOrEmpty() ||
    (reviewable(place) && !Regex("^(highway|natural|waterway|landuse)[:=]").containsMatchIn(place.category.orEmpty()))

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

/** What signs: a key of data/ReviewKeys.kt, a plain key pair in tests. */
interface ReviewKey {
    val publicKey: ECPublicKey

    /** The public key as reviews name it: PEM on one line. */
    val kid: String
        get() = "-----BEGIN PUBLIC KEY-----${Base64.getEncoder().encodeToString(publicKey.encoded)}-----END PUBLIC KEY-----"

    /** SHA256withECDSA over `data`, DER-encoded (as Java gives it). */
    fun sign(data: ByteArray): ByteArray
}

private val B64URL = Base64.getUrlEncoder().withoutPadding()

private fun b64url(text: String) = B64URL.encodeToString(text.toByteArray(Charsets.UTF_8))

/** A coordinate of the key as JWK wants it: 32 bytes, base64url. */
internal fun coordinate(v: BigInteger): String = B64URL.encodeToString(fixed32(v.toByteArray()))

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

/** A payload as Mangrove takes it (JWT). */
private fun signPayload(payload: JsonObject, key: ReviewKey): String {
    val pub = key.publicKey
    val jwk = buildJsonObject {
        put("kty", "EC")
        put("crv", "P-256")
        put("x", coordinate(pub.w.affineX))
        put("y", coordinate(pub.w.affineY))
    }.toString()
    val header = buildJsonObject {
        put("alg", "ES256")
        put("typ", "JWT")
        put("kid", key.kid)
        put("jwk", jwk)
    }
    val data = "${b64url(header.toString())}.${b64url(payload.toString())}"
    return "$data.${B64URL.encodeToString(derToJose(key.sign(data.toByteArray(Charsets.UTF_8))))}"
}

/** The signed review (JWT) for a draft. `origin`: the server the app talks to (the web app's location.origin). */
fun signReview(draft: ReviewDraft, key: ReviewKey, origin: String, nowMs: Long): String {
    val metadata = buildJsonObject {
        put("client_id", origin)
        draft.nickname?.trim()?.take(MAX_NICKNAME)?.takeIf { it.isNotEmpty() }?.let { put("nickname", it) }
        draft.osm?.let { put("osm_id", it) }
        if (draft.visited) put("is_personal_experience", true)
    }
    val payload = buildJsonObject {
        put("sub", geoSubject(draft.name, draft.at))
        put("iat", nowMs / 1000)
        put("metadata", metadata)
        draft.stars?.let { put("rating", starsToRating(it)) }
        draft.opinion?.trim()?.takeIf { it.isNotEmpty() }?.let { put("opinion", JsonPrimitive(it.take(MAX_OPINION))) }
    }
    return signPayload(payload, key)
}

/** A review on the place card that a key of this phone signed. */
@Serializable
data class OwnReview(val id: String, val kid: String)

/** What the form changes of a review. */
data class ReviewChange(val stars: Int?, val opinion: String, val nickname: String)

/**
 * The signed edit of a review. It replaces the whole review, so it repeats what the form doesn't
 * show: photos, the place's OSM id, that it was a visit. Null when nothing is changed, which
 * Mangrove refuses. (web: mangrove.ts `editPayload`)
 */
fun signEdit(id: String, original: ReviewOriginal, change: ReviewChange, key: ReviewKey, origin: String, nowMs: Long): String? {
    // other apps rate finer than in stars: only another star changes the rating
    val rating = if (change.stars == original.rating?.let(::filledStars)) original.rating else change.stars?.let { starsToRating(it).toDouble() }
    val opinion = change.opinion.trim()
    val nickname = change.nickname.trim()
    if (rating == original.rating && opinion == original.opinion.orEmpty().trim() && nickname == original.nickname.trim()) return null
    val payload = buildJsonObject {
        put("sub", "urn:maresi:$id")
        put("action", "edit")
        // the newest edit counts, also when the clock went back
        put("iat", maxOf(nowMs / 1000, original.iat + 1))
        rating?.let { put("rating", it.roundToInt()) }
        if (opinion.isNotEmpty()) put("opinion", opinion)
        original.images?.let { put("images", it) }
        put(
            "metadata",
            buildJsonObject {
                for ((k, v) in original.metadata) if (k != "nickname") put(k, v)
                put("client_id", origin)
                if (nickname.isNotEmpty()) put("nickname", nickname)
            },
        )
    }
    return signPayload(payload, key)
}

fun signDeletion(id: String, key: ReviewKey, origin: String, nowMs: Long): String = signPayload(
    buildJsonObject {
        put("sub", "urn:maresi:$id")
        put("action", "delete")
        put("iat", nowMs / 1000)
        put("metadata", buildJsonObject { put("client_id", origin) })
    },
    key,
)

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
