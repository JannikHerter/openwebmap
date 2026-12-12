package org.openwebmap.app.core.update

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * The app's update check (docs/android.md#updates), in builds made with `-Powm.updater=true`
 * (the APK on GitHub; not F-Droid's or Google Play's). No original in the web app: it has no
 * version to update.
 */

/** The newest release, as the server names it: `GET /api/places/v1/android/release`. */
@Serializable
data class Release(val version: String, val url: String)

private val lenient = Json { ignoreUnknownKeys = true }

/**
 * The server's answer; null for anything else, and for an APK that isn't on https.
 * `loopback`: also plain http to this device (debug builds, to try an update from a local server).
 */
fun parseRelease(body: String, loopback: Boolean = false): Release? {
    val release = runCatching { lenient.decodeFromString<Release>(body) }.getOrNull() ?: return null
    if (!apkUrlOk(release.url, loopback) || versionParts(release.version) == null) return null
    return release
}

/** An APK's address (or where a redirect led): https, or with `loopback` http to this device. */
fun apkUrlOk(url: String, loopback: Boolean = false): Boolean {
    val uri = runCatching { java.net.URI(url) }.getOrNull() ?: return false
    val host = uri.host?.lowercase() ?: return false
    return when (uri.scheme?.lowercase()) {
        "https" -> true
        "http" -> loopback && (host == "localhost" || host == "127.0.0.1")
        else -> false
    }
}

/** "0.4.0" → [0, 4, 0], with a suffix ("0.4.0-debug") left out; null if it isn't one. */
fun versionParts(version: String): List<Int>? {
    val parts = version.substringBefore('-').split('.').map { it.toIntOrNull() ?: return null }
    return parts.takeIf { it.isNotEmpty() && it.all { p -> p >= 0 } }
}

/** Whether `offered` is a later version than `installed` (0.10.0 after 0.9.0; 1.0 = 1.0.0). */
fun isNewer(offered: String, installed: String): Boolean {
    val a = versionParts(offered) ?: return false
    val b = versionParts(installed) ?: return false
    for (i in 0 until maxOf(a.size, b.size)) {
        val x = a.getOrElse(i) { 0 }
        val y = b.getOrElse(i) { 0 }
        if (x != y) return x > y
    }
    return false
}

/**
 * How long after a check the next one is due: about once a day, a little less, so an app
 * opened at the same time every day asks every day.
 */
const val CHECK_EVERY_MS = 20 * 3_600_000L

/** Whether to ask the server again (a clock set back counts as due). */
fun checkDue(lastCheckMs: Long, nowMs: Long): Boolean = nowMs < lastCheckMs || nowMs - lastCheckMs >= CHECK_EVERY_MS
