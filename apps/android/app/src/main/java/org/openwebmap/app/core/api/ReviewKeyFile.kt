package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import java.util.Base64

/*
 * The keys that sign open reviews, as a file (web: place/reviewKeys.ts, which reads and writes the
 * same): a JWK, for several keys a JWK Set (RFC 7517).
 */

/** A private P-256 key as JWK: 32 bytes each, base64url. */
@Serializable
data class StoredReviewKey(val kty: String = "", val crv: String = "", val x: String = "", val y: String = "", val d: String = "") {
    /** Ready to sign; null when its halves don't belong together or it is no P-256 key. */
    fun open(): ReviewKey? = try {
        if (kty != "EC" || crv != "P-256" || listOf(x, y, d).any { !NUMBER.matches(it) }) null
        else {
            val factory = KeyFactory.getInstance("EC")
            val public = factory.generatePublic(ECPublicKeySpec(ECPoint(number(x), number(y)), P256)) as ECPublicKey
            val private = factory.generatePrivate(ECPrivateKeySpec(number(d), P256))
            val key = signingKey(public, private)
            // Mangrove would refuse what a key of two halves signs
            val signature = key.sign(PROBE)
            key.takeIf {
                Signature.getInstance(ES256).run {
                    initVerify(public)
                    update(PROBE)
                    verify(signature)
                }
            }
        }
    } catch (_: GeneralSecurityException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
}

private const val ES256 = "SHA256withECDSA"
private val PROBE = byteArrayOf(0)
private val NUMBER = Regex("[A-Za-z0-9_-]{43}")
private val P256: ECParameterSpec by lazy {
    AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }.getParameterSpec(ECParameterSpec::class.java)
}

private fun number(b64url: String) = BigInteger(1, Base64.getUrlDecoder().decode(b64url))

fun signingKey(public: ECPublicKey, private: PrivateKey): ReviewKey = object : ReviewKey {
    override val publicKey = public
    override fun sign(data: ByteArray): ByteArray = Signature.getInstance(ES256).run {
        initSign(private)
        update(data)
        sign()
    }
}

fun newReviewKey(): StoredReviewKey {
    val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val at = (pair.public as ECPublicKey).w
    return StoredReviewKey("EC", "P-256", coordinate(at.affineX), coordinate(at.affineY), coordinate((pair.private as ECPrivateKey).s))
}

/** Marks a private key in files of mangrove.reviews, which takes ours too when it is one key. */
private const val MARK = "Mangrove private key"
private val pretty = Json { prettyPrint = true }

fun reviewKeyBackup(keys: List<StoredReviewKey>): String? {
    if (keys.isEmpty()) return null
    val marked = keys.map { JsonObject((Json.encodeToJsonElement(StoredReviewKey.serializer(), it) as JsonObject) + ("metadata" to JsonPrimitive(MARK))) }
    return pretty.encodeToString<JsonElement>(marked.singleOrNull() ?: JsonObject(mapOf("keys" to JsonArray(marked))))
}

/** Far more devices than anyone moves between. */
const val MAX_REVIEW_KEYS = 20

/** The usable keys in a backup; none for any other file. */
fun parseReviewKeys(text: String): List<StoredReviewKey> {
    val json = runCatching { Json.parseToJsonElement(text) }.getOrNull() as? JsonObject ?: return emptyList()
    val found = json["keys"] as? JsonArray ?: listOf(json)
    return found.take(MAX_REVIEW_KEYS).mapNotNull { k ->
        runCatching { lenientJson.decodeFromJsonElement(StoredReviewKey.serializer(), k) }.getOrNull()?.takeIf { it.open() != null }
    }
}
