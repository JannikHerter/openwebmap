package org.openwebmap.app.core.live

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.math.abs

/*
 * End-to-end encryption for live location sharing: AES-GCM with a random key that only exists
 * in the share link's #fragment (never sent to any server). A port of the web app's
 * live/crypto.ts: the same key text, blob and position JSON, so a share started on the phone
 * is watched in a browser and the other way round (ADR 0009).
 */

data class LivePosition(val lat: Double, val lon: Double, /** metres */ val accuracy: Double? = null, /** epoch ms of the fix */ val t: Long)

/** What the relay stores: the IV and the sealed position (ciphertext and tag), base64url. */
@Serializable
data class LiveBlob(val iv: String, val data: String)

private val B64 = Base64.getUrlEncoder().withoutPadding()
private val UNB64 = Base64.getUrlDecoder()
private val random = SecureRandom()

/** A new 256-bit key and its text form for the link. */
fun newLiveKey(): Pair<SecretKey, String> {
    val key = KeyGenerator.getInstance("AES").apply { init(256, random) }.generateKey()
    return key to B64.encodeToString(key.encoded)
}

/** The key of a link's `#k=`; null for anything that isn't 32 bytes of base64url. */
fun importLiveKey(text: String): SecretKey? {
    val raw = runCatching { UNB64.decode(text.trimEnd('=')) }.getOrNull() ?: return null
    if (raw.size != 32) return null
    return SecretKeySpec(raw, "AES")
}

private fun number(d: Double): String = if (d % 1.0 == 0.0 && abs(d) < 1e15) d.toLong().toString() else d.toString()

fun encryptPosition(key: SecretKey, position: LivePosition): LiveBlob {
    val iv = ByteArray(12).also(random::nextBytes)
    val json = buildString {
        append("{\"lat\":").append(number(position.lat)).append(",\"lon\":").append(number(position.lon))
        position.accuracy?.let { append(",\"accuracy\":").append(number(it)) }
        append(",\"t\":").append(position.t).append('}')
    }
    val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv)) }
    // (Java appends the 16-byte tag to the ciphertext, as WebCrypto does)
    return LiveBlob(B64.encodeToString(iv), B64.encodeToString(cipher.doFinal(json.toByteArray(Charsets.UTF_8))))
}

/** Null for a wrong key, tampered data or a malformed position. */
fun decryptPosition(key: SecretKey, blob: LiveBlob): LivePosition? = runCatching {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, UNB64.decode(blob.iv))) }
    val plain = cipher.doFinal(UNB64.decode(blob.data)).toString(Charsets.UTF_8)
    val o: JsonObject = Json.parseToJsonElement(plain).jsonObject
    fun num(name: String) = o[name]?.jsonPrimitive?.takeIf { !it.isString }?.doubleOrNull
    val lat = num("lat") ?: return@runCatching null
    val lon = num("lon") ?: return@runCatching null
    val t = o["t"]?.jsonPrimitive?.takeIf { !it.isString }?.let { it.longOrNull ?: it.doubleOrNull?.toLong() } ?: return@runCatching null
    if (abs(lat) > 90 || abs(lon) > 180) return@runCatching null
    // (an accuracy that isn't a number is left out, as the web app does)
    LivePosition(lat, lon, num("accuracy"), t)
}.getOrNull()
