package org.openwebmap.app.core.offline.search

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.DataFormatException
import java.util.zip.DeflaterOutputStream

class RecordBlocksTest {
    private fun block(from: Int, to: Int): ByteArray {
        val bytes = ByteBuffer.allocate((to - from) * 16).order(ByteOrder.LITTLE_ENDIAN)
        for (i in from until to) {
            bytes.putInt(90_000_000 + i).putInt(480_000_000 - i).putFloat(i / 2f)
            bytes.putShort(i.toShort()).put((i % 9).toByte()).put((i % 16).toByte())
        }
        val out = ByteArrayOutputStream()
        DeflaterOutputStream(out).use { it.write(bytes.array()) }
        return out.toByteArray()
    }

    private class Records(private val blocks: List<ByteArray>, private val documents: List<ByteArray> = emptyList(), private val count: Int = 5000) : IndexDb {
        override fun <T> query(sql: String, args: Array<String>, row: (IndexRow) -> T): List<T> {
            val rows = when (sql) {
                "SELECT k, v FROM meta" -> listOf(
                    listOf("format", "2"), listOf("docs", count.toString()), listOf("kv", """["amenity=drinking_water"]"""), listOf("doc_block", "64"), listOf("word_block", "256"),
                )
                "SELECT z FROM rec ORDER BY i" -> blocks.map { listOf(it) }
                "SELECT z FROM doc WHERE b = ?" -> listOf(listOf(documents[args.single().toInt()]))
                else -> emptyList()
            }
            return rows.map { values ->
                row(object : IndexRow {
                    override fun long(i: Int) = error("no integer columns")
                    override fun text(i: Int) = values[i] as String
                    override fun blob(i: Int) = values[i] as ByteArray
                })
            }
        }
    }

    @Test
    fun `category search skips a restricted facility before limiting the results`() {
        val records = ByteBuffer.allocate(32).order(ByteOrder.LITTLE_ENDIAN)
        // The closer one has a name but is private. The public one has no name.
        for (i in 0..1) {
            records.putInt(90_000_000 + i * 100).putInt(480_000_000).putFloat(0f)
            records.putShort(0).put(0).put(if (i == 0) 16 else 32)
        }
        fun zipped(bytes: ByteArray) = ByteArrayOutputStream().also { out ->
            DeflaterOutputStream(out).use { it.write(bytes) }
        }.toByteArray()
        val docs = "{\"o\":\"N1\",\"n\":{\"default\":\"Private\"}}\n{\"o\":\"N2\"}\n"
        val index = RegionIndex(Records(listOf(zipped(records.array())), listOf(zipped(docs.toByteArray())), 2))
        val region = OfflineSearch(index)
        val hits = region.reverse(ReverseParams(9.0, 48.0, 1.0, 1, listOf(TagFilter.parse("amenity:drinking_water")!!)))
        assertEquals("N2", index.info(hits.single().target.doc)?.osm)
    }

    @Test
    fun `records across the inflate buffer and a new compressed block stay in order`() {
        val index = RegionIndex(Records(listOf(block(0, 4700), block(4700, 5000))))
        for (i in listOf(0, 4095, 4096, 4699, 4700, 4999)) {
            assertEquals((90_000_000 + i) / 1e7, index.lon(i), 0.0)
            assertEquals((480_000_000 - i) / 1e7, index.lat(i), 0.0)
            assertEquals(i / 2.0, index.importance(i), 0.0)
            assertEquals(i, index.kv(i))
            assertEquals(i % 9, index.kind(i))
            assertEquals(i % 16, index.flags(i))
        }
    }

    @Test
    fun `reading another block leaves the remaining documents in the first one intact`() {
        val documents = List(2) { b ->
            val out = ByteArrayOutputStream()
            DeflaterOutputStream(out).bufferedWriter().use { writer ->
                repeat(64) { writer.write("{\"o\":\"N${b * 64 + it}\"}\n") }
            }
            out.toByteArray()
        }
        val index = RegionIndex(Records(listOf(block(0, 5000)), documents))
        assertEquals("N10", index.info(10)?.osm)
        assertEquals("N74", index.info(74)?.osm)
        assertEquals("N11", index.info(11)?.osm)
    }

    @Test
    fun `house numbers use their UTF-8 byte length and leave the next field untouched`() {
        val number = "12½"
        val encoded = number.encodeToByteArray()
        val reader = Varints(byteArrayOf(encoded.size.toByte()) + encoded + byteArrayOf(37))
        assertEquals(number, reader.text(reader.int()))
        assertEquals(37, reader.int())
        assertThrows(DamagedIndexException::class.java) {
            structure("house numbers") { reader.text(1) }
        }
    }

    @Test
    fun `a block needs a valid checksum whether or not it fits in one pass`() {
        for (size in listOf(0, 100, 1024, 1025, 130_000)) {
            val bytes = ByteArray(size) { (it % 11).toByte() }
            val out = ByteArrayOutputStream()
            DeflaterOutputStream(out).use { it.write(bytes) }
            val z = out.toByteArray()
            assertArrayEquals(bytes, inflate(z))
            assertThrows(DataFormatException::class.java) { inflate(z.copyOf(z.size - 1)) }
            z[z.lastIndex] = (z.last().toInt() xor 1).toByte()
            assertThrows(DataFormatException::class.java) { inflate(z) }
        }
    }

    @Test
    fun `skipping a number still rejects truncation and overflow past bit 64`() {
        val more = 0x80.toByte()
        for (width in 1..10) {
            val r = Varints(ByteArray(width - 1) { more } + byteArrayOf(1, 7))
            r.skip()
            assertEquals(7, r.int())
        }
        val prefix = ByteArray(9) { more }
        for (bad in listOf(prefix, prefix + byteArrayOf(2), prefix + byteArrayOf(more, 0))) {
            assertThrows(DamagedIndexException::class.java) {
                structure("house numbers") { Varints(bad).skip() }
            }
        }
    }

    @Test
    fun `a missing checksum still means damage even when all records fit`() {
        val last = block(4700, 5000)
        assertThrows(DamagedIndexException::class.java) {
            RegionIndex(Records(listOf(block(0, 4700), last.copyOf(last.size - 1))))
        }
    }
}
