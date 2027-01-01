package org.openwebmap.app.core.importer

import kotlinx.coroutines.CancellationException
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.util.zip.ZipInputStream
import kotlin.math.min

/*
 * Reads the files a user picked, a port of the web app's importer/readFiles.ts and zip.ts. A file of
 * another app comes as a stream here, so a ZIP is read from front to back: the photos of a whole
 * Google account in it are passed over, never kept. If an entry can't be unpacked, recoverZip
 * tries to find the later entries in the ZIP's directory.
 */

/** Bigger ones are no list of places: 3,000 (MAX_SAVED) with long notes take a few megabytes. */
const val MAX_FILE_BYTES = 20_000_000

/** All files of one import together, unpacked. */
const val MAX_TOTAL_BYTES = 100_000_000

/** So many places are read: no more than 3,000 can be saved, but a file can have one several times. */
const val MAX_ITEMS = 10_000

/** What a file is shows at its beginning: so much is read of the others in a ZIP. */
private const val HEAD_BYTES = 4096
private const val ZIP_START = "PK\u0003\u0004"

/** A file the user picked. */
class PickedFile(val name: String, val open: () -> InputStream?)

/**
 * What is in the files. `tooBig`: something was left out because it was too big. `damaged`: a file,
 * or one in a ZIP, couldn't be read.
 */
data class Imported(
    val items: List<ImportItem>,
    val shapes: Boolean = false,
    val tooBig: Boolean = false,
    val damaged: Boolean = false,
    /** A single GPX without places can be followed directly from the import. */
    val tracks: List<GpxTrack>? = null,
)

internal enum class Format { GEOJSON, GPX, KML, CSV }

private val FEATURE = Regex("\"Feature(?:Collection)?\"")
private val ROOT = Regex("<(?:\\w+:)?(gpx|kml)\\b", RegexOption.IGNORE_CASE)

/** What a text is, by how it begins: names and types of files say little, or nothing on a phone. */
internal fun formatOf(head: String): Format? {
    val start = head.removePrefix("\uFEFF").trimStart()
    return when {
        start.startsWith("{") -> if (FEATURE.containsMatchIn(start)) Format.GEOJSON else null
        start.startsWith("<") -> when (ROOT.find(start)?.groupValues?.get(1)?.lowercase()) {
            "gpx" -> Format.GPX
            "kml" -> Format.KML
            else -> null
        }
        else -> if (isPlacesCsv(start)) Format.CSV else null
    }
}

private val ENDING = Regex("\\.\\w+$")
private val PART = Regex("\\(\\d+\\)$")

/** A file's name without folders and ending; Takeout splits a long list into "Name(1).csv". */
private fun titleOf(path: String) = path.substringAfterLast('/').replace(ENDING, "").replace(PART, "").trim()

/** The places in the text of a file; none if it is something else, or damaged. */
internal fun readText(text: String, path: String): Contents {
    val content = text.removePrefix("\uFEFF")
    return try {
        when (formatOf(content.take(HEAD_BYTES))) {
            Format.GEOJSON -> readGeoJson(content, isLabelled(content, path))
            Format.GPX -> readGpx(content)
            Format.KML -> readKml(content)
            Format.CSV -> readCsv(content, titleOf(path))
            null -> Contents()
        }
    } catch (_: Exception) {
        // broken JSON, or XML that is none
        Contents(damaged = true)
    } catch (_: StackOverflowError) {
        // (Android's regular expressions, for a megabyte of the same character)
        Contents(damaged = true)
    }
}

private val LABELLED = Regex("label+ed places\\.json$", RegexOption.IGNORE_CASE)
private val IN_TAKEOUT = Regex("(?:^|/)Takeout/")
private val GOOGLE_LINK = Regex("google_maps_url|Google Maps URL")

/**
 * Google's "My labelled places". Its file and folder have a name in the user's language, but
 * nothing else in an export is GeoJSON without links to Google Maps.
 */
private fun isLabelled(json: String, path: String) =
    LABELLED.containsMatchIn(path) || (IN_TAKEOUT.containsMatchIn(path) && !GOOGLE_LINK.containsMatchIn(json))

/** The endings of the files worth a look in a ZIP. */
private val WANTED = Regex("\\.(?:csv|json|geojson|gpx|kml)$", RegexOption.IGNORE_CASE)
private val KMZ = Regex("\\.kmz$", RegexOption.IGNORE_CASE)

/**
 * The places in the files a user picked. Everything happens on this device. Reads the storage: not
 * on the main thread. `proceed` is asked while reading; it throws to stop.
 */
fun readFiles(files: List<PickedFile>, maxFile: Int = MAX_FILE_BYTES, maxTotal: Int = MAX_TOTAL_BYTES, proceed: () -> Unit = {}): Imported =
    FileReader(maxFile, maxTotal, proceed).read(files)

private class FileReader(private val maxFile: Int, maxTotal: Int, private val proceed: () -> Unit) {
    private val items = ArrayList<ImportItem>()
    private var shapes = false
    private var tracks: List<GpxTrack>? = null
    private var tooBig = false
    private var damaged = false
    private var left = maxTotal
    private val buffer = ByteArray(64 * 1024)

    fun read(files: List<PickedFile>): Imported {
        for (file in files) {
            try {
                file.open()?.use { read(file, BufferedInputStream(it), files.size == 1) } ?: run { damaged = true }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // (a damaged file, or whatever the app does that the file is from)
                damaged = true
            } catch (_: OutOfMemoryError) {
                tooBig = true
            }
        }
        return Imported(joinGoogle(items), shapes, tooBig, damaged, tracks)
    }

    private fun read(file: PickedFile, input: BufferedInputStream, standalone: Boolean) {
        // (a table can begin with "PK" too)
        input.mark(ZIP_START.length)
        val zip = ZIP_START.all { input.read() == it.code }
        input.reset()
        if (zip) unzip(input, file.open, inside = false) else add(file.name, input, standalone)
    }

    /** The whole of a file, if it begins like one of ours (`wanted`) and isn't too big. */
    private fun collect(input: InputStream, wanted: (String) -> Boolean): ByteArray? {
        val out = ByteArrayOutputStream()
        var known = false
        while (true) {
            proceed()
            val n = input.read(buffer)
            if (n < 0) break
            out.write(buffer, 0, n)
            if (!known && out.size() >= HEAD_BYTES) {
                if (!wanted(String(out.toByteArray(), 0, HEAD_BYTES, Charsets.UTF_8))) return null
                known = true
            }
            if (out.size() > min(maxFile, left)) {
                tooBig = true
                left -= min(out.size(), left)
                return null
            }
        }
        val all = out.toByteArray()
        if (!known && !wanted(all.toString(Charsets.UTF_8))) return null
        left -= all.size
        return all
    }

    private fun add(name: String, input: InputStream, standalone: Boolean = false) {
        val bytes = collect(input) { formatOf(it) != null } ?: return
        val text = bytes.toString(Charsets.UTF_8)
        val read = readText(text, name)
        if (standalone && read.shapes && read.items.isEmpty() && formatOf(text.take(HEAD_BYTES)) == Format.GPX) {
            if (bytes.size > MAX_TRACK_FILE_BYTES) tooBig = true else tracks = parseTracks(text)
        }
        val room = MAX_ITEMS - items.size
        if (read.items.size > room) tooBig = true
        items += read.items.take(room)
        shapes = shapes || read.shapes
        damaged = damaged || read.damaged
    }

    private fun unzip(input: InputStream, reopen: () -> InputStream?, inside: Boolean) {
        var completed = 0
        try {
            // (Latin 1 takes any bytes, where UTF-8 would give up on an old ZIP with "Orte in Köln.csv")
            ZipInputStream(input, Charsets.ISO_8859_1).use { zip ->
                while (true) {
                    val entry = zip.nextEntry ?: break
                    readEntry(nameOf(entry.name), zip, inside)
                    // (its end is only found by unpacking it: here, where the user can stop it)
                    while (zip.read(buffer) >= 0) proceed()
                    completed++
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            damaged = true
            recoverZip(reopen, completed, proceed) { zip, name -> readEntry(nameOf(name), zip, inside) }
        }
    }

    private fun readEntry(name: String, zip: ZipInputStream, inside: Boolean) {
        if (WANTED.containsMatchIn(name)) {
            add(name, zip)
        } else if (KMZ.containsMatchIn(name) && !inside) {
            // Takeout packs the maps of Google My Maps as KMZ. Other ZIPs in it are files from Drive.
            val bytes = collect(zip) { true } ?: return
            unzip(bytes.inputStream(), { bytes.inputStream() }, inside = true)
        }
    }
}

/** A name read as Latin 1, as the UTF-8 it nearly always is. */
private fun nameOf(latin: String): String = try {
    if (latin.any { it.code > 0xFF }) latin
    else Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(latin.toByteArray(Charsets.ISO_8859_1))).toString()
} catch (_: CharacterCodingException) {
    latin
}

/**
 * Google's starred places come with coordinates, its lists without: a place that is on both
 * has them on the list too.
 */
private fun joinGoogle(items: List<ImportItem>): List<ImportItem> {
    val exact = items.filter { it.cid != null && it.lngLat != null && !it.approximate }.associateBy { it.cid }
    return items.map { item ->
        val same = item.cid?.let(exact::get)
        if (same == null || (item.lngLat != null && !item.approximate)) return@map item
        item.copy(lngLat = same.lngLat, approximate = false, extra = item.extra.copy(address = item.extra.address ?: same.extra.address))
    }
}
