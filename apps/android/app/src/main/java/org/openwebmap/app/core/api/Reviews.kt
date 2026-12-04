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
