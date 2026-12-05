package org.openwebmap.app.core.text

import org.openwebmap.app.core.model.SavedPlace
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.zip.Deflater
import java.util.zip.Inflater

/*
 * Moving saved places to another device without a server, a port of the web app's
 * lib/transfer.ts: the places travel compressed (raw deflate, as the browser's
 * CompressionStream("deflate-raw")) in the link's #fragment (`#import=…`), which is never sent
 * to any server. A link made on the phone opens in a browser and the other way round.
 */

const val TRANSFER_PARAM = "import"

/** Far more than 1000 saved places need; a crafted link can't exhaust the memory. */
private const val MAX_UNPACKED = 2_000_000

private val VALUE = Regex("^[A-Za-z0-9_-]{8,2000000}$")

fun transferLink(places: List<SavedPlace>, origin: String): String {
    val deflater = Deflater(Deflater.DEFAULT_COMPRESSION, true)
    deflater.setInput(toGeoJSON(places).toByteArray(Charsets.UTF_8))
    deflater.finish()
    val out = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (!deflater.finished()) out.write(buffer, 0, deflater.deflate(buffer))
    deflater.end()
    return "${origin.trimEnd('/')}/#$TRANSFER_PARAM=${Base64.getUrlEncoder().withoutPadding().encodeToString(out.toByteArray())}"
}

/** The places in a transfer value; empty for anything broken (it's user input). */
fun readTransfer(value: String): List<SavedPlace> {
    if (!VALUE.matches(value)) return emptyList()
    val inflater = Inflater(true)
    return try {
        inflater.setInput(Base64.getUrlDecoder().decode(value))
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (!inflater.finished()) {
            val n = inflater.inflate(buffer)
            if (n == 0 && (inflater.needsInput() || inflater.needsDictionary())) return emptyList()
            out.write(buffer, 0, n)
            if (out.size() > MAX_UNPACKED) return emptyList()
        }
        parsePlaces(out.toByteArray().toString(Charsets.UTF_8))
    } catch (_: Exception) {
        emptyList()
    } finally {
        inflater.end()
    }
}

private val IMPORT_IN_LINK = Regex("\\bhttps?://[^\\s#]*#(?:[^\\s]*&)?$TRANSFER_PARAM=([A-Za-z0-9_-]+)", RegexOption.IGNORE_CASE)

/**
 * The transfer value in a link or a shared text (`…/#import=…`). Any server's link: the places
 * travel in the link itself, nothing is asked of that server, and they are only added when the
 * user says so.
 */
fun transferIn(text: String): String? = IMPORT_IN_LINK.find(text)?.groupValues?.get(1)
