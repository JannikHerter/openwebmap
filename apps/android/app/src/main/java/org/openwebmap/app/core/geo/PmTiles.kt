package org.openwebmap.app.core.geo

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.time.LocalDate
import java.util.zip.GZIPInputStream

/*
 * Port of the part of the pmtiles library (BSD-3-Clause, © Protomaps LLC) that the web app reads
 * the terrain tiles for its contour lines with (apps/web/src/map/pmtiles.ts, map/contours.ts):
 * a PMTiles v3 archive's header, its directories, and one tile by z/x/y. MapLibre Native reads
 * the same archive for the hillshade itself (`pmtiles://`); the contours need the tiles' bytes.
 */

/** Bytes `offset` to `offset + length` of the archive, or null (not there, no connection). */
fun interface RangeReader {
    suspend fun read(offset: Long, length: Int): ByteArray?
}

class PmTilesException(message: String) : Exception(message)

/**
 * What an archive has in place of a tile left out on purpose (packages/shared/src/coarser-tile.ts).
 * MapLibre Native can't read it and enlarges the coarser tile by itself.
 */
internal val COARSER_TILE = "owm:coarser".toByteArray()

data class PmTilesHeader(
    val rootDirectoryOffset: Long,
    val rootDirectoryLength: Long,
    val metadataOffset: Long,
    val metadataLength: Long,
    val leafDirectoryOffset: Long,
    val tileDataOffset: Long,
    val internalCompression: Int,
    val tileCompression: Int,
    val tileType: Int,
    val minZoom: Int,
    val maxZoom: Int,
)

/** One entry of a directory: a run of tiles, or (run length 0) a leaf directory. */
data class PmEntry(val tileId: Long, val offset: Long, val length: Int, val runLength: Int)

const val PM_HEADER_BYTES = 127
private const val COMPRESSION_NONE = 1
private const val COMPRESSION_GZIP = 2

fun parsePmHeader(bytes: ByteArray): PmTilesHeader {
    if (bytes.size < PM_HEADER_BYTES || String(bytes, 0, 7, Charsets.US_ASCII) != "PMTiles") throw PmTilesException("not a PMTiles archive")
    if (bytes[7].toInt() != 3) throw PmTilesException("PMTiles version ${bytes[7]} (only 3 is read)")
    val b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    return PmTilesHeader(
        rootDirectoryOffset = b.getLong(8),
        rootDirectoryLength = b.getLong(16),
        metadataOffset = b.getLong(24),
        metadataLength = b.getLong(32),
        leafDirectoryOffset = b.getLong(40),
        tileDataOffset = b.getLong(56),
        internalCompression = bytes[97].toInt(),
        tileCompression = bytes[98].toInt(),
        tileType = bytes[99].toInt(),
        minZoom = bytes[100].toInt() and 0xff,
        maxZoom = bytes[101].toInt() and 0xff,
    )
}

/** The tile's position on the archive's Hilbert curve (pmtiles: `zxyToTileId`). */
fun zxyToTileId(z: Int, x: Int, y: Int): Long {
    require(z in 0..26) { "zoom $z out of range" }
    val n = 1L shl z
    require(x in 0 until n && y in 0 until n) { "tile $z/$x/$y out of range" }
    // the tiles of all lower zooms come first: (4^z - 1) / 3
    val acc = ((1L shl (2 * z)) - 1) / 3
    var px = x.toLong()
    var py = y.toLong()
    var d = 0L
    var s = n / 2
    while (s > 0) {
        val rx = if (px and s > 0) 1L else 0L
        val ry = if (py and s > 0) 1L else 0L
        d += s * s * ((3 * rx) xor ry)
        // rotate the quadrant
        if (ry == 0L) {
            if (rx == 1L) {
                px = s - 1 - px
                py = s - 1 - py
            }
            val t = px
            px = py
            py = t
        }
        s /= 2
    }
    return acc + d
}

private class VarintReader(private val bytes: ByteArray) {
    var pos = 0

    fun next(): Long {
        var result = 0L
        var shift = 0
        while (true) {
            if (pos >= bytes.size) throw PmTilesException("directory cut off")
            val b = bytes[pos++].toInt() and 0xff
            result = result or ((b and 0x7f).toLong() shl shift)
            if (b and 0x80 == 0) return result
            shift += 7
            if (shift > 63) throw PmTilesException("bad varint")
        }
    }
}

/** A directory as stored (already decompressed): ids as deltas, run lengths, lengths, offsets. */
fun parsePmDirectory(bytes: ByteArray): List<PmEntry> {
    val r = VarintReader(bytes)
    val n = r.next().toInt()
    if (n < 0 || n > bytes.size) throw PmTilesException("bad directory")
    val ids = LongArray(n)
    var last = 0L
    for (i in 0 until n) {
        last += r.next()
        ids[i] = last
    }
    val runs = IntArray(n) { r.next().toInt() }
    val lengths = IntArray(n) { r.next().toInt() }
    val offsets = LongArray(n)
    for (i in 0 until n) {
        val v = r.next()
        // 0: right after the previous entry's bytes
        offsets[i] = if (v == 0L && i > 0) offsets[i - 1] + lengths[i - 1] else v - 1
    }
    return List(n) { PmEntry(ids[it], offsets[it], lengths[it], runs[it]) }
}

/** The entry holding `tileId`: its run, or the leaf directory it is in (pmtiles: `findTile`). */
fun findPmEntry(entries: List<PmEntry>, tileId: Long): PmEntry? {
    var m = 0
    var n = entries.size - 1
    while (m <= n) {
        val k = (n + m) ushr 1
        val cmp = tileId.compareTo(entries[k].tileId)
        when {
            cmp > 0 -> m = k + 1
            cmp < 0 -> n = k - 1
            else -> return entries[k]
        }
    }
    if (n >= 0) {
        val e = entries[n]
        if (e.runLength == 0 || tileId - e.tileId < e.runLength) return e
    }
    return null
}

private fun decompress(bytes: ByteArray, compression: Int): ByteArray = when (compression) {
    COMPRESSION_NONE, 0 -> bytes
    COMPRESSION_GZIP -> GZIPInputStream(bytes.inputStream()).use { input ->
        ByteArrayOutputStream(bytes.size * 4).also { input.copyTo(it) }.toByteArray()
    }
    else -> throw PmTilesException("compression $compression not supported")
}

/** Several coordinates can name the same bytes in a PMTiles archive. */
internal data class PmTile(val offset: Long, val length: Int, private val compression: Int) {
    fun decode(bytes: ByteArray) = decompress(bytes, compression)
}

/**
 * Tiles of one archive by z/x/y. Keeps the header and the directories it read (a few dozen kB
 * for the terrain); safe to use from several threads.
 */
class PmTilesReader(maxDirectories: Int = 64, private val reader: RangeReader) {
    @Volatile private var header: PmTilesHeader? = null
    private val headerLock = Mutex()
    private val directories = TileCache<Long, List<PmEntry>>(maxDirectories)

    suspend fun header(): PmTilesHeader = header ?: headerLock.withLock {
        header ?: parsePmHeader(reader.read(0, PM_HEADER_BYTES) ?: throw PmTilesException("no header")).also { header = it }
    }

    /**
     * The day of the OpenStreetMap data its tiles are made from, as Protomaps' builds note it; null
     * for other archives. A region cut out of a build has the build's.
     */
    suspend fun dataDate(): LocalDate? = runCatching {
        val h = header()
        val bytes = reader.read(h.metadataOffset, h.metadataLength.toInt()) ?: return null
        val metadata = Json.parseToJsonElement(decompress(bytes, h.internalCompression).decodeToString()).jsonObject
        LocalDate.parse(metadata["planetiler:osm:osmosisreplicationtime"]!!.jsonPrimitive.content.take(10))
    }.getOrNull()

    private suspend fun directory(h: PmTilesHeader, offset: Long, length: Long): List<PmEntry> =
        directories.get(offset) {
            val bytes = reader.read(offset, length.toInt()) ?: throw PmTilesException("no directory at $offset")
            parsePmDirectory(decompress(bytes, h.internalCompression))
        }

    /** The tile's bytes (decompressed), or null where the archive has none. */
    suspend fun tile(z: Int, x: Int, y: Int): ByteArray? {
        val tile = locate(z, x, y) ?: return null
        val bytes = reader.read(tile.offset, tile.length) ?: throw PmTilesException("no tile $z/$x/$y")
        return tile.decode(bytes).takeUnless { it.contentEquals(COARSER_TILE) }
    }

    internal suspend fun locate(z: Int, x: Int, y: Int): PmTile? {
        val h = header()
        if (z < h.minZoom || z > h.maxZoom) return null
        val id = zxyToTileId(z, x, y)
        var offset = h.rootDirectoryOffset
        var length = h.rootDirectoryLength
        // the root and at most three levels of leaves
        repeat(4) {
            val entry = findPmEntry(directory(h, offset, length), id) ?: return null
            if (entry.runLength > 0) return PmTile(h.tileDataOffset + entry.offset, entry.length, h.tileCompression)
            offset = h.leafDirectoryOffset + entry.offset
            length = entry.length.toLong()
        }
        throw PmTilesException("directories nested too deep")
    }
}
