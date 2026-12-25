package org.openwebmap.app.core.geo

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.time.LocalDate
import java.util.zip.GZIPOutputStream

/** The PMTiles reader (the pmtiles library's reading path, as the web app's contours use it). */
class PmTilesTest {
    @Test
    fun `tile ids follow the Hilbert curve as the pmtiles library numbers them`() {
        // computed with the web app's pmtiles package (zxyToTileId)
        val expected = mapOf(
            Triple(0, 0, 0) to 0L, Triple(1, 0, 0) to 1L, Triple(1, 0, 1) to 2L, Triple(1, 1, 1) to 3L,
            Triple(1, 1, 0) to 4L, Triple(2, 0, 0) to 5L, Triple(2, 3, 1) to 17L, Triple(3, 5, 6) to 60L,
            Triple(12, 2132, 1371) to 19848650L, Triple(12, 2140, 1380) to 19849909L,
            Triple(20, 543210, 350123) to 1300852108768L,
        )
        for ((zxy, id) in expected) assertEquals("$zxy", id, zxyToTileId(zxy.first, zxy.second, zxy.third))
        assertThrows(IllegalArgumentException::class.java) { zxyToTileId(1, 2, 0) }
    }

    @Test
    fun `an entry is found by its id, inside its run, or as the leaf it is in`() {
        val entries = listOf(PmEntry(1, 0, 10, 1), PmEntry(5, 10, 10, 3), PmEntry(20, 0, 99, 0))
        assertEquals(entries[0], findPmEntry(entries, 1))
        assertEquals(entries[1], findPmEntry(entries, 7))
        assertNull(findPmEntry(entries, 8))
        assertNull(findPmEntry(entries, 0))
        // a leaf directory (run length 0) holds everything after its first id
        assertEquals(entries[2], findPmEntry(entries, 1000))
    }

    @Test
    fun `reads tiles through the root and a leaf directory, by ranges`() = runTest {
        val archive = Archive()
        val reads = mutableListOf<Pair<Long, Int>>()
        val reader = PmTilesReader { offset, length ->
            reads += offset to length
            archive.bytes.copyOfRange(offset.toInt(), (offset + length).toInt())
        }
        val h = reader.header()
        assertEquals(4, h.tileType)
        assertEquals(12, h.maxZoom)
        assertArrayEquals("zero".toByteArray(), reader.tile(0, 0, 0))
        // a run: three tiles with the same bytes
        assertArrayEquals("z1".toByteArray(), reader.tile(1, 0, 0))
        assertArrayEquals("z1".toByteArray(), reader.tile(1, 1, 1))
        assertNull(reader.tile(1, 1, 0))
        // in the leaf directory
        assertArrayEquals("deep".toByteArray(), reader.tile(12, 2132, 1371))
        assertNull(reader.tile(12, 2140, 1380))
        // past the archive's zooms: nothing asked
        val before = reads.size
        assertNull(reader.tile(13, 0, 0))
        assertEquals(before, reads.size)
        // the header and each directory were read once
        assertEquals(1, reads.count { it.first == 0L })
        assertEquals(1, reads.count { it.first == archive.rootOffset })
        assertEquals(1, reads.count { it.first == archive.leafOffset })
    }

    @Test
    fun `concurrent tile requests share the header and both directory reads`() = runTest {
        val archive = Archive()
        val offsets = mutableListOf<Long>()
        val reader = PmTilesReader { offset, length ->
            offsets += offset
            delay(10)
            archive.bytes.copyOfRange(offset.toInt(), (offset + length).toInt())
        }
        val results = List(8) { async { reader.tile(12, 2132, 1371) } }.awaitAll()
        for (result in results) assertArrayEquals("deep".toByteArray(), result)
        for (offset in listOf(0L, archive.rootOffset, archive.leafOffset)) assertEquals(1, offsets.count { it == offset })
    }

    @Test
    fun `a tile left out on purpose is none`() = runTest {
        val archive = Archive(deepTile = "owm:coarser")
        val reader = PmTilesReader { offset, length ->
            archive.bytes.copyOfRange(offset.toInt(), (offset + length).toInt())
        }
        assertNull(reader.tile(12, 2132, 1371))
        assertEquals("zero", reader.tile(0, 0, 0)!!.decodeToString())
    }

    @Test
    fun `the day of the OpenStreetMap data, where the archive tells it`() = runTest {
        suspend fun day(metadata: String) = Archive(metadata = metadata).bytes.let { bytes ->
            PmTilesReader { offset, length -> bytes.copyOfRange(offset.toInt(), offset.toInt() + length) }.dataDate()
        }
        assertEquals(LocalDate.of(2026, 12, 23), day("""{"name":"Basemap","planetiler:osm:osmosisreplicationtime":"2026-12-23T04:00:00Z"}"""))
        assertNull(day("""{"name":"Terrain"}"""))
        assertNull(day(""))
    }

    @Test
    fun `not an archive is said so`() = runTest {
        val reader = PmTilesReader { _, length -> ByteArray(length) }
        assertThrows(PmTilesException::class.java) { kotlinx.coroutines.runBlocking { reader.header() } }
    }

    /** A small archive as the PMTiles v3 spec lays it out: header, root, leaves, tile data. */
    private class Archive(deepTile: String = "deep", metadata: String = "") {
        val rootOffset = 127L
        var leafOffset = 0L
        val bytes: ByteArray

        init {
            val data = ByteArrayOutputStream()
            fun put(b: String): Pair<Long, Int> = (data.size().toLong() to b.length).also { data.write(b.toByteArray()) }
            val zero = put("zero")
            val z1 = put("z1")
            val deep = put(deepTile)
            val leaf = directory(listOf(PmEntry(zxyToTileId(12, 2132, 1371), deep.first, deep.second, 1)))
            val root = directory(
                listOf(
                    PmEntry(0, zero.first, zero.second, 1),
                    // ids 1, 2, 3 (1/0/0, 1/0/1, 1/1/1) share one tile
                    PmEntry(1, z1.first, z1.second, 3),
                    PmEntry(zxyToTileId(12, 0, 0), 0, leaf.size, 0),
                ),
            )
            leafOffset = rootOffset + root.size
            val dataOffset = leafOffset + leaf.size
            val header = ByteBuffer.allocate(127).order(ByteOrder.LITTLE_ENDIAN)
            header.put("PMTiles".toByteArray()).put(3)
            header.putLong(rootOffset).putLong(root.size.toLong())
            val about = gzip(metadata.toByteArray())
            header.putLong(dataOffset + data.size()).putLong(about.size.toLong())
            header.putLong(leafOffset).putLong(leaf.size.toLong())
            header.putLong(dataOffset).putLong(data.size().toLong())
            header.putLong(3).putLong(3).putLong(3) // addressed, entries, contents
            header.put(1).put(2).put(1).put(4).put(0).put(12) // clustered, gzip dirs, raw tiles, webp, zooms
            bytes = header.array() + root + leaf + data.toByteArray() + about
        }

        private fun gzip(bytes: ByteArray) =
            ByteArrayOutputStream().also { b -> GZIPOutputStream(b).use { it.write(bytes) } }.toByteArray()

        private fun directory(entries: List<PmEntry>): ByteArray {
            val out = ByteArrayOutputStream()
            fun varint(v: Long) {
                var x = v
                while (x >= 0x80) {
                    out.write(((x and 0x7f) or 0x80).toInt())
                    x = x ushr 7
                }
                out.write(x.toInt())
            }
            varint(entries.size.toLong())
            var last = 0L
            for (e in entries) {
                varint(e.tileId - last)
                last = e.tileId
            }
            for (e in entries) varint(e.runLength.toLong())
            for (e in entries) varint(e.length.toLong())
            for ((i, e) in entries.withIndex()) {
                val prev = entries.getOrNull(i - 1)
                varint(if (prev != null && e.offset == prev.offset + prev.length) 0 else e.offset + 1)
            }
            return gzip(out.toByteArray())
        }
    }
}
