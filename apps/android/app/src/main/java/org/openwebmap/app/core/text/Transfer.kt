package org.openwebmap.app.core.text

import org.openwebmap.app.core.api.SavedConnection
import org.openwebmap.app.core.api.connectionsIn
import org.openwebmap.app.core.model.SavedPlace
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.Base64
import java.util.zip.Deflater
import java.util.zip.Inflater

/*
 * Moving saved places, pinned trips and saved connections to another device without a server, a port of the web app's
 * lib/transfer.ts: they travel compressed (raw deflate, as the browser's
 * CompressionStream("deflate-raw")) in the link's #fragment (`#import=…`), which is never sent
 * to any server. A link made on the phone opens in a browser and the other way round.
 */

const val TRANSFER_PARAM = "import"

/**
 * The longest transfer link, for some 1000 places: chat apps cut longer texts, and Android can't
 * pass much more to another app (it would crash the share). More places go by file.
 */
const val MAX_TRANSFER_LENGTH = 100_000

/** In bytes, more than such a link holds: a crafted one can't exhaust the memory. */
private const val MAX_UNPACKED = 2_000_000

private val VALUE = Regex("^[A-Za-z0-9_-]{8,2000000}$")

/** Text compressed for a link's fragment: raw deflate, base64url (web: lib/transfer.ts `packText`). */
fun packText(text: String): String {
    val deflater = Deflater(Deflater.DEFAULT_COMPRESSION, true)
    deflater.setInput(text.toByteArray(Charsets.UTF_8))
    deflater.finish()
    val out = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (!deflater.finished()) out.write(buffer, 0, deflater.deflate(buffer))
    deflater.end()
    return Base64.getUrlEncoder().withoutPadding().encodeToString(out.toByteArray())
}

/** The text in a packed value; null for anything broken or cut off (it's user input). */
fun unpackText(value: String): String? {
    if (!VALUE.matches(value)) return null
    val inflater = Inflater(true)
    return try {
        inflater.setInput(Base64.getUrlDecoder().decode(value))
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (!inflater.finished()) {
            val n = inflater.inflate(buffer)
            if (n == 0 && (inflater.needsInput() || inflater.needsDictionary())) return null
            out.write(buffer, 0, n)
            if (out.size() > MAX_UNPACKED) return null
        }
        // (no replacement characters for broken bytes: the web's TextDecoder is fatal too)
        Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(out.toByteArray()))
            .toString()
    } catch (_: Exception) {
        null
    } finally {
        inflater.end()
    }
}

/** Null for more places than a link can carry (MAX_TRANSFER_LENGTH, or `unpackText` refuses it). */
fun transferLink(places: List<SavedPlace>, origin: String, trips: List<String> = emptyList(), connections: List<SavedConnection> = emptyList()): String? {
    val text = toGeoJSON(places, trips, connections)
    if (text.toByteArray().size > MAX_UNPACKED) return null
    return "${origin.trimEnd('/')}/#$TRANSFER_PARAM=${packText(text)}".takeIf { it.length <= MAX_TRANSFER_LENGTH }
}

/** What a transfer link carries: saved places, pinned trips and saved connections. */
data class Transfer(
    val places: List<SavedPlace> = emptyList(),
    val trips: List<String> = emptyList(),
    val connections: List<SavedConnection> = emptyList(),
) {
    val isEmpty get() = places.isEmpty() && trips.isEmpty() && connections.isEmpty()
}

/** What is in a transfer value; none for anything broken (it's user input). */
fun readTransfer(value: String): Transfer = unpackText(value)?.let { Transfer(parsePlaces(it), readPins(it), connectionsIn(it)) } ?: Transfer()

private val IMPORT_IN_LINK = Regex("\\bhttps?://[^\\s#]*#(?:[^\\s]*&)?$TRANSFER_PARAM=([A-Za-z0-9_-]+)", RegexOption.IGNORE_CASE)

/**
 * The transfer value in a link or a shared text (`…/#import=…`). Any server's link: the places
 * travel in the link itself, nothing is asked of that server, and they are only added when the
 * user says so.
 */
fun transferIn(text: String): String? = IMPORT_IN_LINK.find(text)?.groupValues?.get(1)
